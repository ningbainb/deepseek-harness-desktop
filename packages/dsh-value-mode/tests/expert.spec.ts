import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createConsultExpertTool, parseExpertResponse } from '../src/core/expert.ts'
import { valueModeState } from '../src/core/state.ts'
import type { ValueModeConfig } from '../src/core/config.ts'

describe('consult_expert Tool', () => {
  let ctx: Context
  let config: ValueModeConfig

  beforeEach(() => {
    ctx = new Context()
    valueModeState.resetAll()
    config = {
      enabled: true,
      executor: { provider: 'prov1', model: 'exec-model' },
      expert: { provider: 'prov2', model: 'expert-model' },
      maxOutputTokens: 2048,
      maxContextChars: 1000,
      maxDepth: 1,
    }
  })

  it('returns fallback when Value Mode is disabled', async () => {
    config.enabled = false
    const tool = createConsultExpertTool(ctx, () => config)
    const result = await tool.execute(
      {
        purpose: 'debug',
        question: 'Why is it failing?',
        context: 'Error 500',
      },
      { signal: new AbortController().signal } as never,
    )

    expect(result.success).toBe(false)
    expect(result.fallbackNote).toContain('not active')
  })

  it('returns fallback when expert model is not configured', async () => {
    config.expert = undefined
    const tool = createConsultExpertTool(ctx, () => config)
    const result = await tool.execute(
      {
        purpose: 'architecture',
        question: 'How to design?',
        context: 'Design context',
      },
      { signal: new AbortController().signal } as never,
    )

    expect(result.success).toBe(false)
  })

  it('executes expert consultation successfully via ctx.llm.stream', async () => {
    const mockChunks = [
      { type: 'text-delta', text: '### Root Cause\nMemory leak in event emitter.\n\n' },
      { type: 'text-delta', text: '### Recommendations\nUnregister listener on dispose.' },
      { type: 'usage', usage: { inputTokens: 100, outputTokens: 50 } },
    ]

    ctx.llm = {
      stream: vi.fn().mockImplementation(async function* () {
        for (const chunk of mockChunks) {
          yield chunk
        }
      }),
    } as never

    const tool = createConsultExpertTool(ctx, () => config)
    const result = await tool.execute(
      {
        purpose: 'debug',
        question: 'Why is memory growing?',
        context: 'Heap snapshot shows listeners retaining objects.',
      },
      { signal: new AbortController().signal } as never,
    )

    expect(result.success).toBe(true)
    expect(result.purpose).toBe('debug')
    expect(result.model).toBe('prov2/expert-model')
    expect(result.rootCause).toContain('Memory leak')
    expect(result.recommendation).toContain('Unregister listener')

    const stats = valueModeState.getGlobalMetrics()
    expect(stats.expertCalls).toBe(1)
  })

  it('truncates context exceeding maxContextChars', async () => {
    let capturedOptions: unknown
    ctx.llm = {
      stream: vi.fn().mockImplementation(async function* (options: unknown) {
        capturedOptions = options
        yield { type: 'text-delta', text: 'Analysis complete.' }
      }),
    } as never

    const tool = createConsultExpertTool(ctx, () => config)
    const longContext = 'A'.repeat(2500)
    await tool.execute(
      {
        purpose: 'plan',
        question: 'Refactor plan',
        context: longContext,
      },
      { signal: new AbortController().signal } as never,
    )

    const promptText = (capturedOptions as { messages: [{ content: [{ text: string }] }] }).messages[0].content[0].text
    expect(promptText).toContain('Context truncated: exceeded maxContextChars limit of 1000')
  })

  it('enforces recursion depth guardrail', async () => {
    const tool = createConsultExpertTool(ctx, () => config)
    valueModeState.enterExpertCall('test-session') // simulate depth 1

    const result = await tool.execute(
      {
        purpose: 'architecture',
        question: 'Nested call?',
        context: 'ctx',
      },
      { signal: new AbortController().signal, sessionId: 'test-session' } as never,
    )

    expect(result.success).toBe(false)
    expect(result.fallbackNote).toContain('Maximum consultation depth')
  })

  it('uses the SDK agent session for routing, depth and usage across concurrent consultations', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const models: string[] = []
    ctx.llm = {
      stream: vi.fn(async function* ({ model }: { model: string }) {
        models.push(model)
        if (models.length === 1) {
          started.resolve()
          await release.promise
        }
        yield { type: 'text-delta', text: 'Qualified result.' }
        yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 3 } }
      }),
    } as never
    valueModeState.setSessionOverride('session-a', { expert: { provider: 'prov2', model: 'session-expert' } })
    const tool = createConsultExpertTool(ctx, () => config)
    const args = { purpose: 'review', question: 'Review the result', context: '' }
    const execute = (id: string) => tool.execute(args, {
      signal: new AbortController().signal, agent: { session: { id } },
    } as never)

    const first = execute('session-a')
    try {
      await started.promise
      expect((await execute('session-a')).fallbackNote).toContain('Maximum consultation depth')
      expect((await execute('session-b')).success).toBe(true)
    } finally {
      release.resolve()
      await first
    }
    expect((await first).success).toBe(true)
    expect(models).toEqual(['session-expert', 'expert-model'])
    for (const id of ['session-a', 'session-b']) {
      expect(valueModeState.getSessionMetrics(id)).toMatchObject({
        expertCalls: 1, consultationsCount: 1, expertTokens: { inputTokens: 7, outputTokens: 3 },
      })
      expect(valueModeState.getDepth(id)).toBe(0)
    }
    expect(valueModeState.getSessionMetrics('default').expertCalls).toBe(0)
  })

  it('counts a failed provider attempt against the live turn and admits consultation in a new turn', async () => {
    let turn = 1
    config.maxExpertCallsPerTurn = 1
    const stream = vi.fn()
      .mockImplementationOnce(() => { throw new Error('Fixture provider rejected the first call') })
      .mockImplementation(async function* () { yield { type: 'text-delta', text: 'A later turn can consult.' } })
    ctx.llm = { stream } as never
    const tool = createConsultExpertTool(ctx, () => config, () => turn)
    const args = { purpose: 'debug', question: 'Check expert call budget', context: '' }
    const runtime = { signal: new AbortController().signal, agent: { session: { id: 'turn-budget' } } } as never

    expect((await tool.execute(args, runtime)).fallbackNote).toContain('Fixture provider rejected')
    expect((await tool.execute(args, runtime)).fallbackNote).toContain('Expert call limit (1) for this turn')
    expect(stream).toHaveBeenCalledOnce()
    expect(valueModeState.getTurnExpertCalls('turn-budget', turn)).toBe(1)
    turn = 2
    expect((await tool.execute(args, runtime)).success).toBe(true)
    expect(stream).toHaveBeenCalledTimes(2)
    expect(valueModeState.getTurnExpertCalls('turn-budget', turn)).toBe(1)
  })

  it('reserves the remaining turn allowance while an expert stream is still pending', async () => {
    config.maxDepth = 2
    config.maxExpertCallsPerTurn = 1
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const stream = vi.fn(async function* () {
      started.resolve()
      await release.promise
      yield { type: 'text-delta', text: 'Only one expert stream started.' }
    })
    ctx.llm = { stream } as never
    const tool = createConsultExpertTool(ctx, () => config, () => 1)
    const args = { purpose: 'debug', question: 'Check a concurrent attempt', context: '' }
    const runtime = { signal: new AbortController().signal, agent: { session: { id: 'concurrent-budget' } } } as never
    const first = tool.execute(args, runtime)
    await started.promise
    // Capture admission while the first provider is pending, then drain both calls even on failure.
    const second = tool.execute(args, runtime)
    const startedCount = stream.mock.calls.length
    release.resolve()
    expect((await first).success).toBe(true)
    expect((await second).fallbackNote).toContain('Expert call limit (1) for this turn')
    expect(startedCount).toBe(1)
  })

  it('does not spend an expert slot or dispatch a request when already cancelled', async () => {
    config.maxExpertCallsPerTurn = 1
    const stream = vi.fn(async function* () { yield { type: 'text-delta', text: 'Valid answer' } })
    ctx.llm = { stream } as never
    const tool = createConsultExpertTool(ctx, () => config, () => 1)
    const args = { purpose: 'debug', question: 'Review this', context: '' }
    const agent = { session: { id: 'already-aborted' } }
    const cancelled = await tool.execute(args, { agent, signal: AbortSignal.abort() } as never)
    expect(cancelled).toMatchObject({ success: false, fallbackNote: 'Expert call cancelled.' })
    expect(stream).not.toHaveBeenCalled()
    expect(valueModeState.getTurnExpertCalls(agent.session.id, 1)).toBe(0)
    expect((await tool.execute(args, { agent, signal: new AbortController().signal } as never)).success).toBe(true)
    expect(stream).toHaveBeenCalledOnce()
  })

  it('releases an aborted consultation even when the provider does not close its stream', async () => {
    const controller = new AbortController()
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    const usage = { inputTokens: 6, outputTokens: 2 }
    const stream = vi.fn(async function* () {
      try {
        yield { type: 'usage', usage }
        waiting.resolve()
        await release.promise
        yield { type: 'text-delta', text: 'Late result' }
      } finally {
        closed.resolve()
      }
    })
    ctx.llm = { stream } as never
    const id = 'midstream-cancel'
    const pending = createConsultExpertTool(ctx, () => config, () => 1).execute(
      { purpose: 'debug', question: 'Review this', context: '' },
      { agent: { session: { id } }, signal: controller.signal } as never,
    )
    try {
      await waiting.promise
      controller.abort()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(valueModeState.getDepth(id)).toBe(0)
      expect(valueModeState.getTurnExpertCalls(id, 1)).toBe(1)
      expect(valueModeState.getSessionMetrics(id)).toMatchObject({ expertCalls: 1, expertTokens: usage })
    } finally {
      release.resolve()
      await closed.promise
    }
    expect(await pending).toMatchObject({ success: false, fallbackNote: 'Expert call cancelled.' })
    expect(valueModeState.getSessionMetrics(id)).toMatchObject({ expertCalls: 1, consultationsCount: 0 })
    expect(stream).toHaveBeenCalledOnce()
  })

  it.each(['live', 'released', 'replaced', 'already-counted', 'zero'] as const)(
    'settles a late expert receipt only for its original live session (%s)', async scenario => {
      const session = { id: 'late-expert' }
      let current: typeof session | undefined = session
      const disposeSessions = ctx.provide('sessions', { get: (id: string) => id === session.id ? current : undefined } as never)
      const controller = new AbortController()
      const exec = { agent: { session }, signal: controller.signal }
      const waiting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const closed = Promise.withResolvers<void>()
      const zero = { inputTokens: 0, outputTokens: 0 }
      const usage = { inputTokens: 11, outputTokens: 4 }
      const more = vi.fn()
      const stream = vi.fn(async function* () {
        try {
          yield { type: 'usage', usage: scenario === 'already-counted' ? usage : zero }
          waiting.resolve()
          await release.promise
          yield { type: 'usage', usage: scenario === 'zero' ? zero : usage }
          more()
          yield { type: 'text-delta', text: 'Late result' }
        } finally { closed.resolve() }
      })
      ctx.llm = { stream } as never
      const pending = createConsultExpertTool(ctx, () => config, () => 1).execute(
        { purpose: 'debug', question: 'Inspect this', context: '' }, exec as never)
      try {
        await waiting.promise
        controller.abort()
        await expect(pending).resolves.toMatchObject({ success: false, fallbackNote: 'Expert call cancelled.' })
        expect(valueModeState.getDepth(session.id)).toBe(0)
        expect(valueModeState.getSessionMetrics(session.id)).toMatchObject({
          expertCalls: 1, expertTokens: scenario === 'already-counted' ? usage : zero,
        })
        // The SDK restores the outer wrapper signal once execute has returned.
        exec.signal = new AbortController().signal
        if (scenario === 'released' || scenario === 'replaced') {
          valueModeState.releaseSession(session.id)
          current = scenario === 'released' ? undefined : { id: session.id }
        }
        release.resolve()
        await closed.promise
        expect(more).not.toHaveBeenCalled()
        expect(stream).toHaveBeenCalledOnce()
        expect(valueModeState.getGlobalMetrics()).toMatchObject({
          expertCalls: 1, activeSessions: current === session ? 1 : 0,
        })
        if (current === session) {
          expect(valueModeState.getSessionMetrics(session.id)).toMatchObject({
            expertCalls: 1, consultationsCount: 0, expertTokens: scenario === 'zero' ? zero : usage,
          })
        }
      } finally {
        release.resolve()
        await disposeSessions()
      }
    })

  it('gracefully handles LLM stream error without throwing', async () => {
    ctx.llm = {
      stream: vi.fn().mockImplementation(() => {
        throw new Error('Rate limit exceeded (429)')
      }),
    } as never

    const tool = createConsultExpertTool(ctx, () => config)
    const result = await tool.execute(
      {
        purpose: 'review',
        question: 'Review PR',
        context: 'Diff here',
      },
      { signal: new AbortController().signal } as never,
    )

    expect(result.success).toBe(false)
    expect(result.summary).toContain('专家模型咨询失败')
    expect(result.fallbackNote).toContain('Rate limit exceeded (429)')
  })

  it.each(['error', 'aborted'] as const)('rejects a terminal %s from the SDK and accounts for reported usage', async kind => {
    const usage = { inputTokens: 23, outputTokens: 8 }
    ctx.llm = {
      stream: vi.fn().mockImplementation(async function* () {
        yield { type: 'text-delta', text: 'Partial output that is not an expert result' }
        yield { type: 'usage', usage }
        yield { type: 'finish', reason: { kind, failure: { code: 'HTTP_429', message: 'Loopback failure' } } }
      }),
    } as never
    const result = await createConsultExpertTool(ctx, () => config).execute(
      { purpose: 'review', question: 'Review the fixture', context: '' },
      { signal: new AbortController().signal, sessionId: 'terminal-fixture' } as never,
    )
    expect(result.success).toBe(false)
    expect(result.summary).not.toContain('Partial output')
    if (kind === 'error') expect(result.fallbackNote).toContain('HTTP_429')
    else expect(result.recommendation).toBe('')
    expect(valueModeState.getSessionMetrics('terminal-fixture')).toMatchObject({
      expertCalls: 1, expertTokens: usage, consultationsCount: 0,
    })
    expect(valueModeState.getDepth('terminal-fixture')).toBe(0)
  })

  it('accounts for observed usage if an adapter iterator throws after emitting it', async () => {
    const usage = { inputTokens: 3, outputTokens: 2 }
    ctx.llm = {
      stream: vi.fn().mockImplementation(async function* () {
        yield { type: 'usage', usage }
        throw new Error('Iterator failed after usage')
      }),
    } as never
    const result = await createConsultExpertTool(ctx, () => config).execute(
      { purpose: 'review', question: 'Review the fixture', context: '' },
      { signal: new AbortController().signal, sessionId: 'failed-iterator' } as never,
    )
    expect(result.success).toBe(false)
    expect(valueModeState.getSessionMetrics('failed-iterator')).toMatchObject({
      expertCalls: 1, expertTokens: usage, consultationsCount: 0,
    })
  })

  it('does not report an empty expert response as a successful consultation', async () => {
    ctx.llm = {
      stream: vi.fn().mockImplementation(async function* () {
        yield { type: 'finish', reason: { kind: 'stop' } }
      }),
    } as never
    const result = await createConsultExpertTool(ctx, () => config).execute(
      { purpose: 'debug', question: 'Investigate the fixture', context: '' },
      { signal: new AbortController().signal, sessionId: 'empty-expert' } as never,
    )
    expect(result.success).toBe(false)
    expect(valueModeState.getConsultationHistory('empty-expert')).toEqual([])
  })

  it('parses expert structured response sections correctly', () => {
    const raw = `
### Root Cause
Missing index on query column.

### Recommendations
Add B-Tree index on created_at.

### Risks
Index creation may lock large tables temporarily.

### Verification
Run EXPLAIN ANALYZE on query.
`
    const parsed = parseExpertResponse(raw, 'debug')
    expect(parsed.rootCause).toContain('Missing index')
    expect(parsed.recommendation).toContain('Add B-Tree index')
    expect(parsed.risks).toContain('lock large tables')
    expect(parsed.verification).toContain('EXPLAIN ANALYZE')
  })

  it('keeps inline hashes and fenced Markdown examples inside the actual expert section', () => {
    const recommendation = [
      '### Recommendations',
      'Use `##` for a second-level heading.',
      '```markdown',
      '## Risks',
      'This text belongs to the example.',
      '```',
      '#### Follow-through',
      'Keep this final instruction.',
    ].join('\r\n')
    const parsed = parseExpertResponse([
      '~~~markdown', '### Root Cause', 'A sample heading.', '~~~',
      '### Root Cause', 'The output was cut short.', recommendation,
      '### Risks', 'Review the rendered result.',
    ].join('\r\n'), 'debug')
    expect(parsed.rootCause).toBe('### Root Cause\r\nThe output was cut short.')
    expect(parsed.recommendation).toBe(recommendation)
    expect(parsed.risks).toBe('### Risks\r\nReview the rendered result.')
  })
})
