import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import {
  AssistantStreamAccumulator, createAssistantMessage, createMessage, createSystemMessage,
  createToolResultMessage, createUserMessage, ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import {
  FixtureSessionData, SessionId, SessionLogOffset, SessionStore, buildSessionHeader, enterFixtureSession,
} from '../../../shared/tests/session-fixture.ts'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { apply, inject, resolveEstimatorConfig } from '../src/index.ts'
import { createLiveTokenUsageProjectionDefinition } from '../src/projection.ts'
import type { LiveTokenUsageProjection } from '../src/projection.ts'
import {
  estimateAssistantBlockTokens,
  estimateContentTokens,
  estimateMessageTokens,
  estimateTextBlockTokens,
  estimateToolCallBlockTokens,
} from '../src/estimator.ts'

afterEach(() => { vi.useRealTimers() })

async function harness(config: { charsPerToken?: number; enabled?: boolean } = {}): Promise<{ ctx: Context; session: Session; ledgerFilePath: string }> {
  const ctx = new Context()
  await ctx.plugin(FixtureSessionData)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  // Keep the bridge's ledger writes out of the real user state directory.
  const ledgerFilePath = join(tmpdir(), `test-projection-ledger-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  await ctx.plugin({ inject, apply: (context: Context) => apply(context, config, { ledgerFilePath }) })
  return { ctx, session: enterFixtureSession(ctx), ledgerFilePath }
}

function projected(ctx: Context, session: Session): LiveTokenUsageProjection {
  const value = ctx.sessionProjections.snapshot(session).values.liveTokenUsage
  if (value === undefined) throw new Error('liveTokenUsage projection is absent')
  return value
}

type Projection = ReturnType<typeof createLiveTokenUsageProjectionDefinition>
type State = ReturnType<Projection['init']>
type Position = { turn: number; step: number }
type ArchivedSurfaceOp = 'append' | { op: 'replace'; startSeq: number; endSeq: number }
type ArchivedRecord = { seq: number; time: number } & (
  | { type: 'assistant/chunk'; data: Position & { chunk: StreamChunk } }
  | { type: 'step/start'; data: Position }
  | { type: 'user/message'; data: ReturnType<typeof createUserMessage>; surfaceOp: ArchivedSurfaceOp }
  | { type: 'compaction/summary'; data: { shadowedRange: { start: number; end: number }; shadowedTokenCount: number } }
)

// The plugin still reads old journal rows. Keep those rows at its replay
// boundary. Only current SDK events go through Session.append.
interface ArchiveReader extends Omit<Projection, 'apply'> {
  apply(state: State, record: SessionEvent | ArchivedRecord): State
}

function initialState(definition: Projection) {
  return definition.init(buildSessionHeader(SessionId('live-stats-fixture')), SessionLogOffset(0))
}

const firstStep = { turn: 1, step: 1 }

function commitResponse(session: Session, position: Position, stream: AssistantStreamAccumulator, text: string, usage?: TokenUsage) {
  const route = session.requestContext() ?? session.requestHeader()?.config ?? { provider: 'mock', model: 'mock' }
  return session.append('assistant/message', {
    ...position,
    message: createAssistantMessage({
      source: { provider: route.provider, model: route.model },
      content: text ? [{ type: 'text', text }] : [],
    }),
    stream: [...stream.snapshot()],
    ...(usage === undefined ? {} : { usage }),
  }, { surfaceOp: 'append' })
}

function commitUsage(session: Session, position: Position, usage: TokenUsage) {
  const stream = new AssistantStreamAccumulator()
  stream.push({ time: Date.now(), chunk: { type: 'usage', usage } })
  commitResponse(session, position, stream, '', usage)
}

function commitAttempt(session: Session, position: Position, text: string) {
  const stream = new AssistantStreamAccumulator()
  stream.push({ time: Date.now(), chunk: { type: 'text-delta', index: 0, text } })
  session.append('assistant/attempt', { ...position, stream: [...stream.snapshot()] })
}

// Replay each historical delta for the intermediate assertions and independently
// compact the same timed chunks with the SDK for a single durable settlement.
async function replayStream(session: Session) {
  const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(resolveEstimatorConfig({}))
  const events = await session.readEvents()
  let state = definition.init(session.header, session.inheritedEventCount)
  for (const event of events) state = definition.apply(state, event)
  let seq = events.length
  const stream = new AssistantStreamAccumulator()
  return {
    stream,
    push(chunk: StreamChunk) {
      const time = Date.now()
      stream.push({ time, chunk })
      state = definition.apply(state, { type: 'assistant/chunk', seq: seq++, time, data: { ...firstStep, chunk } })
    },
    view: () => definition.wire.view(state),
  }
}

describe('liveTokenUsage projection', () => {
  it('resolves configurable estimation parameters and rejects invalid values', () => {
    expect(resolveEstimatorConfig({
      charsPerToken: 2,
      blockOverhead: 1,
      roleOverhead: 3,
    })).toEqual({
      charsPerToken: 2,
      blockOverhead: 1,
      roleOverhead: 3,
    })
    expect(() => resolveEstimatorConfig({ charsPerToken: 0 })).toThrow('charsPerToken')
    expect(() => resolveEstimatorConfig({ blockOverhead: 0.5 })).toThrow('blockOverhead')
    const unexpected = { roleOverhead: 4, unknown: 1 }
    expect(() => resolveEstimatorConfig(unexpected)).toThrow('unknown config key')
  })

  it('agrees on archived JSON lines and one compact SDK message, including a zero usage trailer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(999)
    const rows = [
      '{"seq":1,"time":1000,"type":"assistant/chunk","data":{"turn":1,"step":1,"chunk":{"type":"text-delta","index":0,"text":"abcd"}}}',
      '{"seq":2,"time":1500,"type":"assistant/chunk","data":{"turn":1,"step":1,"chunk":{"type":"text-delta","index":0,"text":"efgh"}}}',
      '{"seq":3,"time":1600,"type":"assistant/chunk","data":{"turn":1,"step":1,"chunk":{"type":"usage","usage":{"inputTokens":19,"outputTokens":7}}}}',
      '{"seq":4,"time":1700,"type":"assistant/chunk","data":{"turn":1,"step":1,"chunk":{"type":"usage","usage":{"inputTokens":0,"outputTokens":0}}}}',
    ]
    const count = z.number().int().nonnegative()
    const archived = z.strictObject({
      seq: count, time: count, type: z.literal('assistant/chunk'),
      data: z.strictObject({
        turn: count, step: count,
        chunk: z.discriminatedUnion('type', [
          z.strictObject({ type: z.literal('text-delta'), index: count, text: z.string() }),
          z.strictObject({ type: z.literal('usage'), usage: z.strictObject({ inputTokens: count, outputTokens: count }) }),
        ]),
      }),
    })
    const { ctx, session, ledgerFilePath } = await harness()
    try {
      const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(resolveEstimatorConfig({}))
      const start = session.append('step/start', firstStep)
      let state = definition.apply(definition.init(session.header, session.inheritedEventCount), start)
      const stream = new AssistantStreamAccumulator()
      for (const line of rows) {
        const raw: unknown = JSON.parse(line)
        const row = archived.parse(raw)
        state = definition.apply(state, row)
        stream.push({ time: row.time, chunk: row.data.chunk })
      }
      stream.push({ time: 1701, chunk: { type: 'finish', reason: { kind: 'stop' } } })
      vi.setSystemTime(1702)
      const message = commitResponse(session, firstStep, stream, 'abcdefgh', { inputTokens: 0, outputTokens: 0 })
      expect(message.data.stream[0]).toEqual({
        type: 'text-chunks', index: 0, time0: 1000, dt: [500], texts: ['abcd', 'efgh'],
      })
      expect(projected(ctx, session)).toEqual(definition.wire.view(state))
      expect(projected(ctx, session)).toMatchObject({
        uncachedInputTokens: 19, outputTokens: 7, estimated: false, tokensPerSecond: 10,
      })
      session.append('step/end', firstStep)
      const { LedgerStore } = await import('../src/ledger-store.ts')
      expect(new LedgerStore({ filePath: ledgerFilePath }).getSummary()).toMatchObject({
        totalTokens: 26, totalTurns: 1, usageCoverage: { providerTokens: 26, estimatedTokens: 0 },
      })
    } finally { await ctx.fiber.dispose() }
  })

  it('updates input, output, and TPS per chunk, then accepts provider correction', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { ctx, session } = await harness()
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'abcd' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', {
      turn: 1,
      step: 1,
      message: createSystemMessage('abcd'),
    }, { surfaceOp: 'append' })
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 14,
      outputTokens: 0,
      estimated: true,
    })

    vi.setSystemTime(2_000)
    const replay = await replayStream(session)
    replay.push({ type: 'text-delta', index: 0, text: 'abcd' })
    vi.setSystemTime(3_000)
    replay.push({ type: 'text-delta', index: 0, text: 'efgh' })
    expect(replay.view()).toMatchObject({
      outputTokens: 10,
      estimated: true,
      tokensPerSecond: 10,
    })

    vi.setSystemTime(4_000)
    const usage = { inputTokens: 20, outputTokens: 30, cacheReadTokens: 80 }
    replay.push({ type: 'usage', usage })
    commitResponse(session, firstStep, replay.stream, 'abcdefgh', usage)
    expect(projected(ctx, session)).toEqual(replay.view())
    expect(projected(ctx, session)).toEqual({
      uncachedInputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 80,
      cacheWriteTokens: 0,
      estimated: false,
      tokensPerSecond: 10,
      peakTokensPerSecond: 10,
      estimatedCost: expect.any(Number),
      costCurrency: 'CNY',
      pricePeriod: 'offpeak',
    })
    expect(projected(ctx, session).estimatedCost).toBeCloseTo(0.000169, 10)

    // Settling with a positive elapsed window keeps the rate on the last row.
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session).tokensPerSecond).toBe(10)
  })

  it('coalesces same-millisecond deltas and excludes samples outside the one-second window', () => {
    const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(resolveEstimatorConfig({}))
    let state = initialState(definition)
    let seq = 0
    const applyChunk = (time: number, chunk: StreamChunk): void => {
      state = definition.apply(state, {
        type: 'assistant/chunk',
        seq: ++seq,
        time,
        data: { turn: 1, step: 1, chunk },
      })
    }

    state = definition.apply(state, {
      type: 'step/start',
      seq: ++seq,
      time: 1_000,
      data: { turn: 1, step: 1 },
    })
    applyChunk(1_000, { type: 'text-delta', index: 0, text: 'abcd' })
    applyChunk(1_000, { type: 'text-delta', index: 0, text: 'efgh' })

    const sameMillisecond = state.active
    if (sameMillisecond === null) throw new Error('active step is absent')
    expect(sameMillisecond.outputSamples).toHaveLength(1)
    expect(sameMillisecond.outputSamples[0].time).toBe(1_000)
    expect(sameMillisecond.rollingTokensPerSecond).toBe(sameMillisecond.outputSamples[0].tokens)
    expect(sameMillisecond.peakTokensPerSecond).toBe(sameMillisecond.outputSamples[0].tokens)

    // At t=2001 the t=1000 sample is outside [t-1000ms, t].
    applyChunk(2_001, { type: 'text-delta', index: 1, text: 'ijkl' })
    const afterWindow = state.active
    if (afterWindow === null) throw new Error('active step is absent')
    expect(afterWindow.outputSamples).toHaveLength(1)
    expect(afterWindow.outputSamples[0].time).toBe(2_001)
    expect(afterWindow.rollingTokensPerSecond).toBe(afterWindow.outputSamples[0].tokens)
    expect(afterWindow.peakTokensPerSecond).toBeGreaterThanOrEqual(afterWindow.rollingTokensPerSecond ?? 0)
  })

  it('keeps usage corrections out of the streaming rate and leaves usage-only steps without TPS', () => {
    const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(resolveEstimatorConfig({}))
    let state = initialState(definition)
    let seq = 0
    const event = (time: number, chunk: StreamChunk): ArchivedRecord => ({
      type: 'assistant/chunk',
      seq: ++seq,
      time,
      data: { turn: 1, step: 1, chunk },
    })

    state = definition.apply(state, {
      type: 'step/start',
      seq: ++seq,
      time: 1,
      data: { turn: 1, step: 1 },
    })
    state = definition.apply(state, event(100, { type: 'text-delta', index: 0, text: 'abcd' }))
    const streamed = definition.wire.view(state)
    expect(streamed.tokensPerSecond).toBeGreaterThan(0)
    expect(streamed.peakTokensPerSecond).toBe(streamed.tokensPerSecond)

    state = definition.apply(state, event(101, {
      type: 'usage',
      usage: { inputTokens: 20, outputTokens: 12_625 },
    }))
    const corrected = definition.wire.view(state)
    expect(corrected.outputTokens).toBe(12_625)
    expect(corrected.tokensPerSecond).toBe(streamed.tokensPerSecond)
    expect(corrected.peakTokensPerSecond).toBe(streamed.peakTokensPerSecond)

    let usageOnly = initialState(definition)
    usageOnly = definition.apply(usageOnly, {
      type: 'step/start',
      seq: ++seq,
      time: 1,
      data: { turn: 1, step: 1 },
    })
    usageOnly = definition.apply(usageOnly, {
      type: 'assistant/chunk',
      seq: ++seq,
      time: 101,
      data: {
        turn: 1,
        step: 1,
        chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 12_625 } },
      },
    })
    const usageOnlyView = definition.wire.view(usageOnly)
    expect(usageOnlyView.tokensPerSecond).toBeUndefined()
    expect(usageOnlyView.peakTokensPerSecond).toBeUndefined()
  })

  it('omits cost fields when cost display is disabled', () => {
    const definition = createLiveTokenUsageProjectionDefinition(
      resolveEstimatorConfig({}),
      undefined,
      false,
    )
    const view = definition.wire.view(initialState(definition))
    expect(view.estimatedCost).toBeUndefined()
    expect(view.costCurrency).toBeUndefined()
    expect(view.pricePeriod).toBeUndefined()
  })

  it('keeps a usage-exact output exact against later output deltas', async () => {
    const { ctx, session } = await harness()
    session.append('step/start', { turn: 1, step: 1 })
    const replay = await replayStream(session)
    replay.push({ type: 'text-delta', index: 0, text: 'abcd' })
    expect(replay.view()).toMatchObject({ estimated: true })

    const usage = { inputTokens: 5, outputTokens: 30 }
    replay.push({ type: 'usage', usage })
    expect(replay.view()).toMatchObject({ outputTokens: 30, estimated: false })

    // A trailing output delta after the exact usage must not re-estimate it.
    replay.push({ type: 'text-delta', index: 0, text: 'extra' })
    commitResponse(session, firstStep, replay.stream, 'abcdextra')
    expect(projected(ctx, session)).toEqual(replay.view())
    expect(projected(ctx, session)).toMatchObject({ outputTokens: 30, estimated: false })
  })

  it('keeps the last measured rate resident across rate-less steps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { ctx, session } = await harness()
    session.append('step/start', { turn: 1, step: 1 })
    vi.setSystemTime(2_000)
    const stream = new AssistantStreamAccumulator()
    stream.push({ time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'abcd' } })
    vi.setSystemTime(3_000)
    stream.push({ time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'efgh' } })
    commitResponse(session, firstStep, stream, 'abcdefgh')
    // 10 estimated tokens over the 1s window.
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session).tokensPerSecond).toBe(10)

    // A new step before its first output keeps the last rate on the row.
    session.append('step/start', { turn: 2, step: 1 })
    expect(projected(ctx, session).tokensPerSecond).toBe(10)

    // A step that settles without output does not erase it either.
    session.append('step/end', { turn: 2, step: 1 })
    expect(projected(ctx, session).tokensPerSecond).toBe(10)
  })

  it('replaces same-step retry estimates and drops aborted estimates', async () => {
    const { ctx, session, ledgerFilePath } = await harness()
    const { LedgerStore } = await import('../src/ledger-store.ts')
    session.append('step/start', { turn: 1, step: 1 })
    commitAttempt(session, firstStep, 'discarded')
    session.append('step/end', { turn: 1, step: 1 })

    session.append('step/start', { turn: 1, step: 1 })
    const usage = { inputTokens: 20, outputTokens: 5, cacheReadTokens: 80 }
    const stream = new AssistantStreamAccumulator()
    stream.push({ time: Date.now(), chunk: { type: 'usage', usage } })
    commitResponse(session, firstStep, stream, 'done', usage)
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 20,
      outputTokens: 5,
      cacheReadTokens: 80,
      estimated: false,
    })

    session.append('step/start', { turn: 2, step: 1 })
    commitAttempt(session, { turn: 2, step: 1 }, 'partial')
    session.append('step/end', { turn: 2, step: 1 })
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 20,
      outputTokens: 5,
      cacheReadTokens: 80,
      estimated: false,
    })
    expect(new LedgerStore({ filePath: ledgerFilePath }).getSummary()).toMatchObject({
      totalTokens: 105, totalTurns: 1, cacheSavedTokens: 80,
      usageCoverage: { providerTokens: 105, estimatedTokens: 0 },
      models: [{ model: 'mock', tokens: 105, turns: 1 }],
    })
  })

  it('prices every streaming chunk kind, including no-op deltas', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { ctx, session } = await harness()
    // A header arriving before any step only refreshes the stored header.
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', {
      turn: 1,
      step: 1,
      message: createSystemMessage('abcd'),
    }, { surfaceOp: 'append' })
    // A header arriving mid-step refreshes the input estimate.
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'change',
    })
    const replay = await replayStream(session)
    replay.push({ type: 'reasoning-delta', index: 0, text: 'th' })
    replay.push({ type: 'reasoning-delta', index: 0, text: 'ink' })
    // Empty deltas never create or extend blocks.
    replay.push({ type: 'text-delta', index: 0, text: '' })
    replay.push({ type: 'reasoning-delta', index: 0, text: '' })
    replay.push({ type: 'tool-call-delta', index: 1, id: ToolCallId('call_1'), argumentsDelta: '' })
    replay.push({ type: 'tool-call-delta', index: 1, id: ToolCallId('call_1'), name: 'bash', argumentsDelta: '{}' })
    // A nameless continuation extends the existing tool-call block.
    replay.push({ type: 'tool-call-delta', index: 1, id: ToolCallId('call_1'), argumentsDelta: ' more' })
    // A nameless delta on a fresh index prices with zero name characters.
    replay.push({ type: 'tool-call-delta', index: 4, id: ToolCallId('call_2'), argumentsDelta: 'x' })
    // Block-start chunks are inert for estimation.
    replay.push({ type: 'block-start', index: 0, blockType: 'text' })
    // A settled block pins its exact estimate.
    replay.push({ type: 'block-end', index: 0, block: { type: 'text', text: 'fixed' } })
    // A chunk landing past a gap leaves the gap blocks unpriced.
    replay.push({ type: 'text-delta', index: 3, text: 'tail' })
    expect(replay.view()).toMatchObject({
      uncachedInputTokens: 5,
      estimated: true,
    })
    const outputTokens = replay.view().outputTokens
    expect(outputTokens).toBeGreaterThan(0)

    // Provider usage without cache-read reporting fills the buckets from scratch.
    replay.push({ type: 'usage', usage: { inputTokens: 7, outputTokens: 2 } })
    expect(replay.view()).toMatchObject({
      uncachedInputTokens: 7,
      outputTokens: 2,
      cacheReadTokens: 0,
      estimated: false,
    })

    // An assistant message without usage keeps the output-timing window open.
    vi.setSystemTime(2_000)
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'settled' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
      stream: [...replay.stream.snapshot()],
    }, { surfaceOp: 'append' })
    expect(projected(ctx, session)).toEqual(replay.view())
    expect(projected(ctx, session).tokensPerSecond).toBeGreaterThan(0)
  })

  it('settles zero-output steps without a rate and accepts zero-output usage', async () => {
    const { ctx, session } = await harness()
    session.append('step/start', { turn: 1, step: 1 })
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 0,
      outputTokens: 0,
      estimated: true,
    })
    expect(projected(ctx, session).tokensPerSecond).toBeUndefined()

    session.append('step/start', { turn: 2, step: 1 })
    commitUsage(session, { turn: 2, step: 1 }, { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0 })
    session.append('step/end', { turn: 2, step: 1 })
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 5,
      outputTokens: 0,
      estimated: true,
    })
  })

  it('views during an active step, replacing same-step and keeping other-step estimates', async () => {
    const { ctx, session } = await harness()
    session.append('step/start', { turn: 1, step: 1 })
    commitAttempt(session, firstStep, 'first')
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session).estimated).toBe(true)

    // A retry of the same step: the view replaces the settled estimate.
    session.append('step/start', { turn: 1, step: 1 })
    expect(projected(ctx, session)).toMatchObject({ estimated: true })
    commitAttempt(session, firstStep, 'retry')
    expect(projected(ctx, session)).toMatchObject({
      uncachedInputTokens: 0,
      estimated: true,
    })

    // A different-turn step keeps the settled totals visible underneath.
    session.append('step/start', { turn: 2, step: 1 })
    const during = projected(ctx, session)
    expect(during.estimated).toBe(true)
    expect(during.outputTokens).toBeGreaterThan(0)
  })

  it('settles an output-less assistant message without opening the timing window', async () => {
    const { ctx, session } = await harness()
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'none' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    expect(projected(ctx, session).tokensPerSecond).toBeUndefined()
    expect(projected(ctx, session)).toMatchObject({ outputTokens: 0, estimated: true })
  })

  it('prices tool results and user messages on the surface', async () => {
    const { ctx, session } = await harness()
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('call_1'),
        content: [{ type: 'text', text: 'abcd' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'efgh' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    // Current SDK uses a first-class tool message: both tool and user
    // contribute 5 text tokens and 4 role tokens.
    expect(projected(ctx, session).uncachedInputTokens).toBe(18)
  })

  it('replaces current surface ranges and degrades invalid historical ranges without blocking replay', async () => {
    const { ctx, session } = await harness()
    const first = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'one' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const second = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'two' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'three' }],
      source: { kind: 'user' },
    }), {
      surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: second.seq },
      sourceEventSeqs: [first.seq, second.seq],
    })
    session.append('step/start', { turn: 1, step: 1 })
    // One message (5 chars → 2 + 4 + 4): the replaced pair is gone.
    expect(projected(ctx, session).uncachedInputTokens).toBe(10)

    const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(resolveEstimatorConfig({}))
    let state = initialState(definition)
    const append = (text: string, surfaceOp: ArchivedSurfaceOp): void => {
      state = definition.apply(state, {
        type: 'user/message',
        seq: 1,
        time: 1,
        data: createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        }),
        surfaceOp,
      })
    }
    append('one', 'append')
    expect(() => { append('bad', { op: 'replace', startSeq: 5, endSeq: 2 }) }).not.toThrow()
    expect(definition.wire.view(state).estimated).toBe(true)
    expect(definition.stateVersion).toBe(6)
  })

  it('incremental output pricing matches a straight rescan on a large sparse block index space', async () => {
    const { ctx, session } = await harness()
    // The defaults the harness fold resolves from resolveEstimatorConfig({}).
    const spec = { charsPerToken: 4, blockOverhead: 4, roleOverhead: 4 }
    session.append('step/start', { turn: 1, step: 1 })
    const replay = await replayStream(session)

    // Reference reimplementation of the previous algorithm: a sparse array of
    // blocks rescaned at every checkpoint with the same estimator formulas.
    type RefBlock =
      | { kind: 'text'; characters: number }
      | { kind: 'reasoning'; characters: number }
      | { kind: 'tool-call'; nameCharacters: number; argumentCharacters: number }
      | { kind: 'fixed'; tokens: number }
    const refBlocks: Array<RefBlock | undefined> = []
    const refEstimate = (block: RefBlock): number => {
      switch (block.kind) {
        case 'text':
        case 'reasoning':
          return estimateTextBlockTokens(block.characters, spec)
        case 'tool-call':
          return estimateToolCallBlockTokens(block.nameCharacters, block.argumentCharacters, spec)
        case 'fixed':
          return block.tokens
      }
    }
    const refOutputTokens = (): number => {
      const tokens: number[] = []
      for (const block of refBlocks) {
        if (block === undefined) continue
        tokens.push(refEstimate(block))
      }
      return estimateAssistantBlockTokens(tokens, spec)
    }
    const refApply = (chunk: StreamChunk): void => {
      switch (chunk.type) {
        case 'text-delta': {
          if (chunk.text === '') return
          const previous = refBlocks[chunk.index]
          refBlocks[chunk.index] = {
            kind: 'text',
            characters: (previous?.kind === 'text' ? previous.characters : 0) + chunk.text.length,
          }
          return
        }
        case 'reasoning-delta': {
          if (chunk.text === '') return
          const previous = refBlocks[chunk.index]
          refBlocks[chunk.index] = {
            kind: 'reasoning',
            characters: (previous?.kind === 'reasoning' ? previous.characters : 0) + chunk.text.length,
          }
          return
        }
        case 'tool-call-delta': {
          if (chunk.name === undefined && chunk.argumentsDelta === '') return
          const previous = refBlocks[chunk.index]
          refBlocks[chunk.index] = {
            kind: 'tool-call',
            nameCharacters: chunk.name?.length ?? (previous?.kind === 'tool-call' ? previous.nameCharacters : 0),
            argumentCharacters: (previous?.kind === 'tool-call' ? previous.argumentCharacters : 0)
              + chunk.argumentsDelta.length,
          }
          return
        }
        case 'block-end':
          refBlocks[chunk.index] = { kind: 'fixed', tokens: estimateContentTokens([chunk.block], spec) }
          return
        default:
          return
      }
    }

    // Deterministic scripted mix: sparse indices up to ~2000, heavy index
    // reuse, kind switches on the same index, and every no-op delta shape.
    let seed = 0x2f6e2b1
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
    const textOf = (length: number): string => {
      let text = ''
      for (let i = 0; i < length; i++) text += CHARS[Math.floor(random() * CHARS.length)]
      return text
    }
    const NAMES = ['bash', 'read', 'write', 'search', 'code', 'tool']
    let lastIndex = 0
    let callId = 0
    for (let eventIndex = 0; eventIndex < 3000; eventIndex++) {
      if (random() < 0.3) lastIndex = Math.floor(random() * 2000)
      const index = lastIndex
      const roll = random()
      let chunk: StreamChunk
      if (roll < 0.3) {
        chunk = { type: 'text-delta', index, text: random() < 0.1 ? '' : textOf(1 + Math.floor(random() * 40)) }
      } else if (roll < 0.45) {
        chunk = { type: 'reasoning-delta', index, text: random() < 0.1 ? '' : textOf(1 + Math.floor(random() * 40)) }
      } else if (roll < 0.7) {
        const kind = random()
        chunk = {
          type: 'tool-call-delta',
          index,
          id: ToolCallId(`call_${callId++}`),
          ...(kind < 0.4 ? { name: NAMES[Math.floor(random() * NAMES.length)] } : {}),
          argumentsDelta: kind >= 0.2 && kind < 0.9 ? textOf(Math.floor(random() * 50)) : '',
        }
      } else if (roll < 0.75) {
        chunk = { type: 'block-start', index, blockType: 'text' }
      } else if (roll < 0.85) {
        chunk = { type: 'block-end', index, block: { type: 'text', text: textOf(Math.floor(random() * 20)) } }
      } else {
        chunk = { type: 'finish', reason: { kind: 'stop' } }
      }
      refApply(chunk)
      replay.push(chunk)
      if ((eventIndex + 1) % 500 === 0) {
        expect(replay.view().outputTokens).toBe(refOutputTokens())
      }
    }
    session.append('assistant/attempt', { ...firstStep, stream: [...replay.stream.snapshot()] })
    expect(projected(ctx, session)).toEqual(replay.view())
    expect(projected(ctx, session).outputTokens).toBe(refOutputTokens())
    expect(projected(ctx, session).outputTokens).toBeGreaterThan(0)
  })

  it('keeps a stable blocks reference across in-place deltas and drops replaced surface seqs', () => {
    const spec = resolveEstimatorConfig({})
    const definition: ArchiveReader = createLiveTokenUsageProjectionDefinition(spec)
    const chunkEvent = (chunk: StreamChunk, time: number): ArchivedRecord => ({
      seq: time,
      type: 'assistant/chunk',
      time,
      data: { turn: 1, step: 1, chunk },
    })

    let state = initialState(definition)
    state = definition.apply(state, {
      type: 'step/start',
      seq: 1,
      time: 1,
      data: { turn: 1, step: 1 },
    })
    const active = state.active
    if (active === null) throw new Error('active step is absent')
    expect(active.pricedTokens).toBe(0)
    expect(active.pricedBlocks).toBe(0)

    // A no-op delta leaves the state reference untouched.
    const beforeNoop = state
    state = definition.apply(state, chunkEvent({ type: 'text-delta', index: 0, text: '' }, 2))
    expect(state).toBe(beforeNoop)


    // Every mutating delta rewrites its slot in place: the blocks table is
    // allocated once at step/start and never reallocated within the step, and
    // the active step object is reused rather than rebuilt per chunk. This is
    // the coalescing guard: streaming deltas stop allocating a fresh active
    // object (and copying buckets) on every event.
    const blocks = active.blocks
    state = definition.apply(state, chunkEvent({ type: 'text-delta', index: 0, text: 'first' }, 3))
    expect(state.active?.blocks).toBe(blocks)
    expect(state.active).toBe(active)
    state = definition.apply(state, chunkEvent({ type: 'text-delta', index: 0, text: 'second' }, 4))
    expect(state.active?.blocks).toBe(blocks)
    expect(state.active).toBe(active)
    state = definition.apply(state, chunkEvent({ type: 'reasoning-delta', index: 7, text: 'think' }, 5))
    expect(state.active?.blocks).toBe(blocks)
    state = definition.apply(state, chunkEvent({
      type: 'tool-call-delta', index: 7, id: ToolCallId('call_1'), name: 'bash', argumentsDelta: '{}',
    }, 6))
    expect(state.active?.blocks).toBe(blocks)
    state = definition.apply(state, chunkEvent({
      type: 'block-end', index: 7, block: { type: 'text', text: 'fixed' },
    }, 7))
    expect(state.active?.blocks).toBe(blocks)
    // A kind switch on an occupied slot re-prices without recounting blocks.
    state = definition.apply(state, chunkEvent({
      type: 'tool-call-delta', index: 7, id: ToolCallId('call_2'), argumentsDelta: 'x',
    }, 8))
    expect(state.active?.blocks).toBe(blocks)
    expect(state.active?.pricedBlocks).toBe(2)

    // The incremental sums still equal a full rescan with the same formulas.
    const final = state.active
    if (final === null) throw new Error('active step is absent')
    const rescan = (): number => {
      const tokens: number[] = []
      for (const block of Object.values(final.blocks)) {
        tokens.push(block.kind === 'text' || block.kind === 'reasoning'
          ? estimateTextBlockTokens(block.characters, spec)
          : block.kind === 'tool-call'
            ? estimateToolCallBlockTokens(block.nameCharacters, block.argumentCharacters, spec)
            : block.tokens)
      }
      return estimateAssistantBlockTokens(tokens, spec)
    }
    expect(final.buckets.outputTokens).toBe(rescan())
    expect(final.pricedTokens + spec.roleOverhead).toBe(rescan())

    // Surface replaces drop the replaced seqs and keep only the new entry.
    const surfaceEvent = (seq: number, text: string, surfaceOp: ArchivedSurfaceOp): ArchivedRecord => ({
      type: 'user/message',
      seq,
      time: 1,
      data: createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }),
      surfaceOp,
    })
    state = initialState(definition)
    state = definition.apply(state, surfaceEvent(1, 'one', 'append'))
    state = definition.apply(state, surfaceEvent(2, 'two', 'append'))
    state = definition.apply(state, surfaceEvent(3, 'three', { op: 'replace', startSeq: 1, endSeq: 2 }))
    expect(Object.hasOwn(state.surface, 1)).toBe(false)
    expect(Object.hasOwn(state.surface, 2)).toBe(false)
    expect(Object.hasOwn(state.surface, 3)).toBe(true)
    expect(state.surfaceTokens).toBe(estimateMessageTokens(
      createUserMessage({ content: [{ type: 'text', text: 'three' }], source: { kind: 'user' } }),
      spec,
    ))
    const beforeHistoricalReplace = state.surfaceTokens
    state = definition.apply(state, surfaceEvent(5731, 'bad', { op: 'replace', startSeq: 905, endSeq: 905 }))
    expect(state.surfaceTokens).toBe(beforeHistoricalReplace)
    expect(state.surfaceEstimateDegraded).toBe(true)
    expect(definition.wire.view(state).estimated).toBe(true)

    state = definition.apply(state, {
      type: 'compaction/summary',
      seq: 5732,
      time: 2,
      data: { shadowedRange: { start: 906, end: 910 }, shadowedTokenCount: 3 },
    })
    const beforePricedReplace = state.surfaceTokens
    state = definition.apply(state, surfaceEvent(5733, 'summary', { op: 'replace', startSeq: 906, endSeq: 910 }))
    expect(state.surfaceTokens).toBeGreaterThanOrEqual(0)
    expect(state.surfaceTokens).not.toBe(beforePricedReplace)
    expect(state.surfaceClaim).toBeNull()
    expect(JSON.parse(JSON.stringify(state))).toEqual(state)
    expect(() => definition.stateSchema.parse(state)).not.toThrow()
  })
})

describe('ledger bridge', () => {
  it('keeps each retry on its reporting day and resolved route despite trailing zero counters', async () => {
    vi.useFakeTimers()
    const midnight = Date.UTC(2026, 0, 2)
    vi.setSystemTime(midnight - 1_000)
    const { ctx, session, ledgerFilePath } = await harness()
    const { LedgerStore } = await import('../src/ledger-store.ts')
    ctx.provide('configuredModelRequestTariff', (provider: string, model: string) => ({
      provider, model, currency: provider === 'first' ? 'USD' : 'CNY',
      uncachedInputPerMillion: provider === 'first' ? '1' : '2', cacheReadPerMillion: '0.1', cacheWritePerMillion: '3', outputPerMillion: '4',
    }))
    const position = { turn: 1, step: 1 }
    const empty = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const counter = (usage: TokenUsage) => ({ type: 'chunk' as const, time: Date.now(), chunk: { type: 'usage' as const, usage } })
    try {
      session.append('step/start', position)
      session.append('request/header', { header: { config: { provider: 'alias', model: 'default' } }, reason: 'initial' })
      session.append('request/context', { provider: 'first', model: 'one' })
      session.append('assistant/attempt', { ...position, stream: [
        counter({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 1, totalTokens: 4 }), counter(empty),
      ] })
      vi.setSystemTime(midnight + 1_000)
      session.append('request/context', { provider: 'second', model: 'two' })
      session.append('assistant/message', {
        ...position, usage: empty, stream: [counter({ inputTokens: 3, outputTokens: 1, cacheWriteTokens: 1, totalTokens: 5 })],
        message: createMessage({
          role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider: 'second', model: 'two' },
        }),
      }, { surfaceOp: 'append' })
      vi.setSystemTime(midnight + 86_400_000)
      session.append('step/end', position)
      const summary = new LedgerStore({ filePath: ledgerFilePath }).getSummary()
      expect(summary.recentDays.slice(-3)).toMatchObject([
        { totalTokens: 4, turns: 0, byModel: { one: { tokens: 4 } } },
        { totalTokens: 5, turns: 1, byModel: { two: { tokens: 5 } } },
        { totalTokens: 0, turns: 0 },
      ])
      expect(summary.tariffTotals).toEqual([
        { currency: 'USD', pricedTokens: 4, amount: '0.0000061', cacheDelta: '0.0000009' },
        { currency: 'CNY', pricedTokens: 5, amount: '0.000013', cacheDelta: '-0.000001' },
      ])
    } finally { await ctx.fiber.dispose() }
  })

  it('keeps billed failed attempts alongside the final response without counting extra turns', async () => {
    const { ctx, session, ledgerFilePath } = await harness()
    const { LedgerStore } = await import('../src/ledger-store.ts')
    let inputRate = '1'
    ctx.provide('configuredModelRequestTariff', (provider: string, model: string) => ({
      provider, model, currency: provider === 'a' ? 'USD' : 'CNY',
      uncachedInputPerMillion: inputRate, cacheReadPerMillion: '0.1', cacheWritePerMillion: '3', outputPerMillion: '4',
    }))
    try {
      const position = { turn: 1, step: 1 }
      session.append('step/start', position)
      session.append('request/header', { header: { config: { provider: 'a', model: 'vision' } }, reason: 'initial' })
      inputRate = '2'
      session.append('assistant/attempt', {
        ...position, stream: [{ type: 'chunk', time: 1, chunk: {
          type: 'usage', usage: { inputTokens: 2, outputTokens: 1, cacheReadTokens: 1, totalTokens: 4 },
        } }],
      })
      session.append('request/header', { header: { config: { provider: 'b', model: 'vision' } }, reason: 'change' })
      session.append('assistant/message', {
        ...position, stream: [],
        message: createMessage({
          role: 'assistant', content: [{ type: 'text', text: 'ok' }],
          source: { kind: 'model', provider: 'b', model: 'vision' },
        }),
        usage: { inputTokens: 3, outputTokens: 1, cacheWriteTokens: 1, totalTokens: 5 },
      }, { surfaceOp: 'append' })
      session.append('step/end', position)
      session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
      expect(projected(ctx, session)).toMatchObject({
        uncachedInputTokens: 5, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 1, estimated: false,
      })
      expect(new LedgerStore({ filePath: ledgerFilePath }).getSummary()).toMatchObject({
        totalTokens: 9, totalTurns: 1, usageCoverage: { providerTokens: 9, estimatedTokens: 0 },
        tariffTotals: [
          { currency: 'USD', pricedTokens: 4, amount: '0.0000061', cacheDelta: '0.0000009' },
          { currency: 'CNY', pricedTokens: 5, amount: '0.000013', cacheDelta: '-0.000001' },
        ],
      })
    } finally { await ctx.fiber.dispose() }
  })

  it('prices only matched provider usage at admission, separating currencies and cache write premiums', async () => {
    const { ctx, session, ledgerFilePath } = await harness()
    const { LedgerStore } = await import('../src/ledger-store.ts')
    let currency = 'USD'
    const tariff = () => ({
      provider: 'custom', model: 'vision', currency,
      uncachedInputPerMillion: '1', cacheReadPerMillion: '0.000001', cacheWritePerMillion: '2', outputPerMillion: '3',
    })
    ctx.provide('configuredModelRequestTariff', tariff)
    try {
      for (let step = 1; step <= 4; step++) {
        session.append('step/start', { turn: 1, step })
        if (step === 1) session.append('request/header', {
          header: { config: { provider: 'custom', model: 'vision' } }, reason: 'initial',
        })
        currency = 'CNY'
        session.append('assistant/message', {
          turn: 1, step,
          message: createMessage({
            role: 'assistant', content: [{ type: 'text', text: 'hello' }],
            source: { kind: 'model', provider: step === 4 ? 'unrelated' : 'custom', model: 'vision' },
          }),
          stream: [],
          usage: {
            inputTokens: 1, outputTokens: 1, cacheReadTokens: step === 1 ? 2 : 0, cacheWriteTokens: 1,
            ...(step === 3 ? { totalTokens: 42 } : {}),
          },
        }, { surfaceOp: 'append' })
        session.append('step/end', { turn: 1, step })
      }
      const summary = new LedgerStore({ filePath: ledgerFilePath }).getSummary()
      expect(summary.totalTokens).toBe(14)
      expect(summary.tariffTotals).toEqual([
        { currency: 'USD', amount: '0.000006000002', cacheDelta: '0.000000999998', pricedTokens: 5 },
        { currency: 'CNY', amount: '0.000006', cacheDelta: '-0.000001', pricedTokens: 3 },
      ])
    } finally { await ctx.fiber.dispose() }
  })

  it('persists SDK usage and estimates separately and keeps reasoning within output', async () => {
    const { ctx, session, ledgerFilePath } = await harness()
    const { LedgerStore } = await import('../src/ledger-store.ts')
    try {
      session.append('step/start', { turn: 1, step: 1 })
      commitUsage(session, firstStep, { inputTokens: 12, outputTokens: 8, cacheReadTokens: 5, cacheWriteTokens: 2, reasoningTokens: 3 })
      session.append('step/end', { turn: 1, step: 1 })
      const recorded = () => new LedgerStore({ filePath: ledgerFilePath }).getSummary()
      expect(recorded()).toMatchObject({
        totalTokens: 27,
        usageCoverage: { providerTokens: 27, estimatedTokens: 0, unclassifiedTokens: 0, reasoningTokens: 3 },
      })
      session.append('step/start', { turn: 1, step: 2 })
      const stream = new AssistantStreamAccumulator()
      const text = 'estimated without usage'
      const empty = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
      stream.push({ time: Date.now(), chunk: { type: 'text-delta', index: 0, text } })
      stream.push({ time: Date.now(), chunk: { type: 'usage', usage: empty } })
      commitResponse(session, { turn: 1, step: 2 }, stream, text, empty)
      session.append('step/end', { turn: 1, step: 2 })
      const summary = recorded()
      expect(summary.totalTokens).toBeGreaterThan(27)
      expect(summary.usageCoverage).toEqual({
        providerTokens: 27, estimatedTokens: summary.totalTokens - 27, unclassifiedTokens: 0, reasoningTokens: 3,
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps disabled settlements out of the ledger across disable and re-enable handoffs', async () => {
    const config = { enabled: true }
    const { ctx, session, ledgerFilePath } = await harness(config)
    const settle = (step: number) => {
      session.append('step/start', { turn: 1, step })
      commitUsage(session, { turn: 1, step }, { inputTokens: 3, outputTokens: 5 })
      session.append('step/end', { turn: 1, step })
    }
    try {
      config.enabled = false
      ctx.emit('loader/volatile-update', [['enabled']])
      await Promise.resolve()
      settle(1)
      await new Promise(resolve => setImmediate(resolve))
      settle(2)
      expect(existsSync(ledgerFilePath)).toBe(false)
      expect(ctx.sessionProjections.snapshot(session).values.liveTokenUsage).toBeUndefined()
      config.enabled = true
      ctx.emit('loader/volatile-update', [['enabled']])
      await new Promise(resolve => setImmediate(resolve))
      session.append('step/start', { turn: 1, step: 3 })
      expect(existsSync(ledgerFilePath)).toBe(false)
      commitUsage(session, { turn: 1, step: 3 }, { inputTokens: 3, outputTokens: 5 })
      session.append('step/end', { turn: 1, step: 3 })
      const persisted = readFileSync(ledgerFilePath, 'utf8')
      expect(persisted).not.toContain(`${session.id}:1:1`)
      expect(persisted).not.toContain(`${session.id}:1:2`)
      expect(persisted).toContain(`${session.id}:1:3`)
      const { LedgerStore } = await import('../src/ledger-store.ts')
      expect(new LedgerStore({ filePath: ledgerFilePath }).getSummary()).toMatchObject({ todayTurns: 1, totalTokens: 8 })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each([false, true])('records both settlements across a volatile update (changed config: %s)', async changed => {
    const config = { charsPerToken: 4 }
    const { ctx, session, ledgerFilePath } = await harness(config)
    const register = vi.spyOn(ctx.sessionProjections, 'register')
    try {
      if (changed) config.charsPerToken = 2
      ctx.emit('loader/volatile-update', changed ? [['charsPerToken']] : [])
      await Promise.resolve()
      session.append('request/header', {
        header: { config: { provider: 'deepseek', model: 'handoff-model' } }, reason: 'initial',
      })
      for (const step of [1, 2]) {
        session.append('step/start', { turn: 1, step })
        commitUsage(session, { turn: 1, step }, { inputTokens: 3, outputTokens: 5 })
        session.append('step/end', { turn: 1, step })
      }
      const persisted = readFileSync(ledgerFilePath, 'utf8')
      expect(persisted).toContain(`${session.id}:1:1`)
      expect(persisted).toContain(`${session.id}:1:2`)
      await new Promise(resolve => setImmediate(resolve))
      expect(register).toHaveBeenCalledTimes(changed ? 1 : 0)
      const { LedgerStore } = await import('../src/ledger-store.ts')
      const summary = new LedgerStore({ filePath: ledgerFilePath }).getSummary()
      expect(summary.todayTurns).toBe(2)
      expect(summary.totalTokens).toBe(16)
      // The replacement fold also catches up without recording either step twice.
      expect(projected(ctx, session)).toMatchObject({ uncachedInputTokens: 6, outputTokens: 10 })
      session.append('step/start', { turn: 1, step: 3 })
      commitAttempt(session, { turn: 1, step: 3 }, 'abcdefgh')
      expect(projected(ctx, session).outputTokens).toBe(changed ? 22 : 20)
      expect(new LedgerStore({ filePath: ledgerFilePath }).getSummary().todayTurns).toBe(2)
    } finally {
      register.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('records every step settled synchronously immediately after plugin readiness', async () => {
    const { ctx, session, ledgerFilePath } = await harness()
    try {
      session.append('request/header', {
        header: { config: { provider: 'deepseek', model: 'startup-model' } },
        reason: 'initial',
      })
      for (const step of [1, 2]) {
        session.append('step/start', { turn: 1, step })
        commitUsage(session, { turn: 1, step }, { inputTokens: 3, outputTokens: 5 })
        session.append('step/end', { turn: 1, step })
      }
      // No yield between plugin readiness and settlement; both must already
      // have reached durable storage rather than waiting on a later event.
      const persisted = readFileSync(ledgerFilePath, 'utf8')
      expect(persisted).toContain(`${session.id}:1:1`)
      expect(persisted).toContain(`${session.id}:1:2`)
      const { LedgerStore } = await import('../src/ledger-store.ts')
      const summary = new LedgerStore({ filePath: ledgerFilePath }).getSummary()
      expect(summary.todayTurns).toBe(2)
      expect(summary.totalTokens).toBe(16)
      expect(summary.models[0]).toMatchObject({ model: 'startup-model', turns: 2, tokens: 16 })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('records each settled step once with the session model', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { ctx, session, ledgerFilePath } = await harness()
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'abcd' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', {
      turn: 1,
      step: 1,
      message: createSystemMessage('abcd'),
    }, { surfaceOp: 'append' })
    session.append('request/header', {
      header: { config: { provider: 'deepseek', model: 'deepseek-chat' } },
      reason: 'initial',
    })
    vi.setSystemTime(2_000)
    const stream = new AssistantStreamAccumulator()
    const usage = { inputTokens: 20, outputTokens: 30, cacheReadTokens: 80 }
    stream.push({ time: Date.now(), chunk: { type: 'text-delta', index: 0, text: 'abcd' } })
    stream.push({ time: Date.now(), chunk: { type: 'usage', usage } })
    commitResponse(session, firstStep, stream, 'abcd', usage)
    vi.setSystemTime(3_000)
    session.append('step/end', { turn: 1, step: 1 })
    // Streaming noise for the next step must not re-record the settled one.
    session.append('step/start', { turn: 1, step: 2 })
    commitAttempt(session, { turn: 1, step: 2 }, 'xy')

    const { LedgerStore } = await import('../src/ledger-store.ts')
    const summary = new LedgerStore({ filePath: ledgerFilePath }).getSummary()
    expect(summary.todayTurns).toBe(1)
    expect(summary.totalTokens).toBe(130)
    expect(summary.models[0]).toMatchObject({ model: 'deepseek-chat', tokens: 130, turns: 1 })
    expect(summary.cacheSavedTokens).toBe(80)
    expect(summary.cacheSavedCost).toBeGreaterThan(0)

    // A replayed fold (fresh bridge, same ledger file) must not double-count.
    const replay = new LedgerStore({ filePath: ledgerFilePath })
    expect(replay.recordUsage({
      model: 'deepseek-chat',
      inputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 80,
      dedupeKey: `${session.id}:1:1`,
    })).toBe(false)
    expect(replay.getSummary().todayTurns).toBe(1)
  })
})
