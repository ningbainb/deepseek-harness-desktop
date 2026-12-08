import { describe, expect, it, vi } from 'vitest'
import type { GrowthCaptureReference, GrowthObservationGrant } from '../src/core/growth-observations.ts'
import type { MemoryRequestContext } from '../src/core/service.ts'
import { createGrowthTurnObserver } from '../src/host/turn-growth-observer.ts'
import type { MemorySessionLifecycle } from '../src/index.ts'

type Session = MemorySessionLifecycle['session']
type SessionEvent = MemorySessionLifecycle['event']
type SessionSeq = SessionEvent['seq']
type SessionEventWindow = Awaited<ReturnType<MemorySessionLifecycle['readEvent']>>

const owner = { principalId: 'principal-observer', source: 'desktop' } as MemoryRequestContext['scope']
const target = { scope: owner, sessionId: 'session-observer', workspaceId: 'workspace-observer' } as MemoryRequestContext
const start = { type: 'turn/start', seq: 100_000, time: 10, data: { turn: 92 } } as Extract<SessionEvent, { type: 'turn/start' }>
const finish = {
  type: 'turn/end', seq: 100_060, time: 42, data: { turn: 92, reason: { kind: 'completed' } },
} as Extract<SessionEvent, { type: 'turn/end' }>
type UserInput = Extract<SessionEvent, { type: 'user/message' }>
const explicitCorrection = '纠正一下：项目使用 pnpm。'
const explicitMemory = '请记住：这个项目使用 pnpm。'

function userInput(text: string, source: object = { kind: 'user', rpcId: 'native-prompt-rpc' }): UserInput {
  return {
    type: 'user/message', seq: 100_001, time: 12,
    data: { id: 'direct-user-message', role: 'user', source, content: [{ type: 'text', text }] },
  } as UserInput
}

const withoutWork = () => new Promise<void>(resolve => setImmediate(resolve))

function fixture(input = userInput(explicitCorrection), header?: Partial<Session['header']>, durable?: {
  admit(context: MemoryRequestContext, reference: GrowthCaptureReference, revision: number, isCurrent: () => boolean): Promise<boolean>
  wake(): void
}) {
  const session = {
    id: target.sessionId, header: { id: target.sessionId, isSeeded: false, ...header },
  } as Session
  const state: { context?: MemoryRequestContext; grant: GrowthObservationGrant } = {
    context: target, grant: { mode: 'active', revision: 4 },
  }
  let persisted = false
  const contextFor = vi.fn(() => state.context)
  const verifyGrant = vi.fn(async () => true)
  const flush = vi.fn(async () => {
    persisted = true
    return true
  })
  const readEvent = vi.fn(async ({ seq }: { seq: SessionSeq }): Promise<SessionEventWindow> => {
    expect(persisted).toBe(true)
    const matched = seq === finish.seq ? finish : input
    return {
      session: session.header, inheritedEventCount: 0 as SessionEventWindow['inheritedEventCount'],
      target: matched, events: [matched], startSeq: seq, endSeq: seq,
    }
  })
  const record = vi.fn(async () => true)
  const observe = createGrowthTurnObserver({
    hasActiveGrant: () => state.grant.mode === 'active',
    contextFor,
    getGrant: () => state.grant,
    verifyGrant,
    flush,
    readEvent,
    record,
    durable: () => durable,
  })
  const deliver = (...events: SessionEvent[]) => {
    for (const event of events) observe(session, event)
  }
  return { session, state, contextFor, verifyGrant, flush, readEvent, record, deliver, input }
}

describe('local conversation growth evidence', () => {
  it('commits a reference before waking the durable drain that checkpoints and verifies the source', async () => {
    const admission = Promise.withResolvers<boolean>()
    const admit = vi.fn(() => admission.promise)
    const wake = vi.fn()
    const run = fixture(undefined, undefined, { admit, wake })
    run.deliver(start, run.input, finish)
    await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce())
    expect(admit).toHaveBeenCalledExactlyOnceWith(target, {
      source: {
        sessionId: target.sessionId, workspaceId: target.workspaceId, kind: 'correction',
        seq: finish.seq, time: finish.time, inputSeq: run.input.seq, inputTime: run.input.time,
      },
      startSeq: start.seq, startTime: start.time, turn: start.data.turn, inputDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
    }, 4, expect.any(Function))
    expect(JSON.stringify(admit.mock.calls)).not.toContain(explicitCorrection)
    expect(wake).not.toHaveBeenCalled()
    expect(run.flush).not.toHaveBeenCalled()
    admission.resolve(true)
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce())
    expect(run.flush).not.toHaveBeenCalled()
    expect(run.readEvent).not.toHaveBeenCalled()
    expect(run.record).not.toHaveBeenCalled()
  })

  it('retries a failed durable admission before advancing to the next turn', async () => {
    vi.useFakeTimers()
    try {
      const admit = vi.fn<(context: MemoryRequestContext, reference: GrowthCaptureReference) => Promise<boolean>>()
        .mockRejectedValueOnce(new Error('fixture database temporarily unavailable')).mockResolvedValue(true)
      const wake = vi.fn()
      const run = fixture(undefined, undefined, { admit, wake })
      const secondStart = { ...start, seq: (finish.seq + 1) as SessionSeq, time: 45, data: { turn: 93 } }
      const secondInput = { ...userInput(explicitMemory), seq: (finish.seq + 2) as SessionSeq, time: 46 }
      const secondFinish = { ...finish, seq: (finish.seq + 12) as SessionSeq, time: 57, data: { ...finish.data, turn: 93 } }
      run.deliver(start, run.input, finish, secondStart, secondInput, secondFinish)
      await vi.advanceTimersByTimeAsync(0)
      expect(admit.mock.calls.map(([, reference]) => reference.source.seq)).toEqual([finish.seq])
      expect(wake).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(admit.mock.calls.map(([, reference]) => reference.source.seq)).toEqual([finish.seq, finish.seq, secondFinish.seq])
      expect(wake).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('discards a failed admission with a withdrawn grant before spending its next retry', async () => {
    vi.useFakeTimers()
    try {
      const admit = vi.fn().mockRejectedValueOnce(new Error('fixture database temporarily unavailable')).mockResolvedValue(true)
      const wake = vi.fn()
      const run = fixture(undefined, undefined, { admit, wake })
      run.deliver(start, run.input, finish)
      await vi.advanceTimersByTimeAsync(0)
      expect(admit).toHaveBeenCalledOnce()
      run.state.grant = { mode: 'off', revision: 5 }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(admit).toHaveBeenCalledOnce()
      expect(wake).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it.each([false, true])('wakes recovery after a lost admission reply with session closed = %s', async closed => {
    vi.useFakeTimers()
    try {
      const admit = vi.fn()
        .mockRejectedValueOnce(new Error('fixture Worker lost the committed reply')).mockResolvedValue(false)
      const wake = vi.fn()
      const run = fixture(undefined, undefined, { admit, wake })
      run.deliver(start, run.input, finish)
      await vi.advanceTimersByTimeAsync(0)
      if (closed) run.state.context = undefined
      await vi.advanceTimersByTimeAsync(1_000)
      expect(admit).toHaveBeenCalledTimes(closed ? 1 : 2)
      expect(wake).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it.each([
    [explicitCorrection, 'correction'],
    [explicitMemory, 'memory-request'],
    ['Correction: this project uses pnpm.', 'correction'],
    ['Please remember that this project uses pnpm.', 'memory-request'],
  ])('writes a reference to a durable, attributable user statement', async (text, kind) => {
    const run = fixture(userInput(text))
    run.deliver(start, run.input, finish)
    await vi.waitFor(() => expect(run.record).toHaveBeenCalledOnce())
    expect(run.verifyGrant).toHaveBeenCalledExactlyOnceWith(target, 4)
    expect(run.flush).toHaveBeenCalledExactlyOnceWith(run.session)
    expect(run.readEvent.mock.calls).toEqual([
      [{ sessionId: target.sessionId, seq: finish.seq, before: 0, after: 0 }],
      [{ sessionId: target.sessionId, seq: run.input.seq, before: 0, after: 0 }],
    ])
    expect(run.record).toHaveBeenCalledExactlyOnceWith(target, {
      workspaceId: target.workspaceId, sessionId: target.sessionId, kind,
      seq: finish.seq, time: finish.time, inputSeq: run.input.seq, inputTime: run.input.time,
    }, 4, expect.any(Function))
    expect(JSON.stringify(run.record.mock.calls)).not.toContain(text)
  })

  it.each([
    `> ${explicitCorrection}`, `<blockquote>${explicitMemory}</blockquote>`, `    ${explicitCorrection}`,
    '```text\nCorrection: use pnpm.\n```', '"Correction: use pnpm."', '纠正一下：这个项目用 pnpm 吗？',
    'My preference is pnpm.', 'I finished the migration.', '请记住：', 'Correction: > This quote is just an example.',
  ])('does not persist an ambiguous, quoted or ordinary statement', async text => {
    const run = fixture(userInput(text))
    run.deliver(start, run.input, finish)
    await withoutWork()
    expect(run.flush).not.toHaveBeenCalled()
    expect(run.readEvent).not.toHaveBeenCalled()
    expect(run.record).not.toHaveBeenCalled()
  })

  it('keeps disabled, mid-turn opt-in and revoked turns out of the SDK query path', async () => {
    const disabled = fixture()
    disabled.state.grant = { mode: 'off', revision: 0 }
    disabled.deliver(start, disabled.input)
    disabled.state.grant = { mode: 'active', revision: 1 }
    disabled.deliver(finish)
    expect(disabled.contextFor).not.toHaveBeenCalled()
    const revoked = fixture()
    revoked.deliver(start, revoked.input)
    revoked.state.grant = { mode: 'active', revision: 6 }
    revoked.deliver(finish)
    const differentHost = fixture()
    differentHost.verifyGrant.mockResolvedValue(false)
    differentHost.deliver(start, differentHost.input, finish)
    await withoutWork()
    expect(disabled.flush).not.toHaveBeenCalled()
    expect(revoked.flush).not.toHaveBeenCalled()
    expect(differentHost.flush).toHaveBeenCalledOnce()
    for (const run of [disabled, revoked, differentHost]) {
      expect(run.readEvent).not.toHaveBeenCalled()
      expect(run.record).not.toHaveBeenCalled()
    }
  })

  it('discards forked, remote, synthetic, mixed and missing-start turns', async () => {
    const local = fixture()
    local.deliver(local.input, finish)
    const seeded = fixture(undefined, { isSeeded: true })
    const child = fixture(undefined, { origin: 'subagent' })
    const remoteSource = fixture(userInput(explicitCorrection, {
      kind: 'user', rpcId: 'paired-prompt', principal: { kind: 'device' },
    }))
    const synthetic = fixture(userInput(explicitCorrection, { kind: 'user' }))
    const remoteScope = fixture()
    remoteScope.state.context = { ...target, scope: { ...owner, source: 'remote' } as typeof owner }
    for (const run of [seeded, child, remoteSource, synthetic, remoteScope]) run.deliver(start, run.input, finish)
    const mixed = fixture()
    mixed.deliver(start, mixed.input, { ...mixed.input, seq: (mixed.input.seq + 1) as SessionSeq }, finish)
    const interrupted = fixture()
    interrupted.deliver(start, interrupted.input, { ...finish, data: { ...finish.data, reason: { kind: 'interrupted' } } })
    await withoutWork()
    for (const run of [local, seeded, child, remoteSource, synthetic, remoteScope, mixed, interrupted]) {
      expect(run.flush).not.toHaveBeenCalled()
      expect(run.record).not.toHaveBeenCalled()
    }
  })

  it('compares the persisted end and input identities before handing off the observation', async () => {
    const inherited = fixture()
    const sourceReplaced = fixture()
    const persistedRead = inherited.readEvent.getMockImplementation()!
    inherited.readEvent.mockImplementation(async request => ({
      ...await persistedRead(request), inheritedEventCount: (finish.seq + 1) as SessionEventWindow['inheritedEventCount'],
    }))
    const originalRead = sourceReplaced.readEvent.getMockImplementation()!
    sourceReplaced.readEvent.mockImplementation(async request => {
      const result = await originalRead(request)
      return request.seq === finish.seq ? result : { ...result, target: { ...sourceReplaced.input, time: 99 } }
    })
    const failedFlush = fixture()
    failedFlush.flush.mockResolvedValue(false)
    for (const run of [inherited, sourceReplaced, failedFlush]) run.deliver(start, run.input, finish)
    await withoutWork()
    expect(inherited.readEvent).toHaveBeenCalledOnce()
    expect(sourceReplaced.readEvent).toHaveBeenCalledTimes(2)
    expect(failedFlush.readEvent).not.toHaveBeenCalled()
    for (const run of [inherited, sourceReplaced, failedFlush]) expect(run.record).not.toHaveBeenCalled()
  })

  it('rechecks the current owner and grant after flush and deduplicates live replay', async () => {
    const relocated = fixture()
    const pending = Promise.withResolvers<boolean>()
    relocated.flush.mockReturnValue(pending.promise)
    relocated.deliver(start, relocated.input, finish)
    await vi.waitFor(() => expect(relocated.flush).toHaveBeenCalledOnce())
    relocated.state.context = { ...target, workspaceId: 'moved-workspace' as typeof target.workspaceId }
    pending.resolve(true)
    const replay = fixture()
    replay.deliver(start, replay.input, finish)
    await vi.waitFor(() => expect(replay.record).toHaveBeenCalledOnce())
    replay.deliver(start, replay.input, finish)
    await withoutWork()
    expect(relocated.readEvent).not.toHaveBeenCalled()
    expect(relocated.record).not.toHaveBeenCalled()
    expect(replay.flush).toHaveBeenCalledOnce()
    expect(replay.record).toHaveBeenCalledOnce()
  })

  it('serializes consecutive valid turns while the first durability checkpoint is pending', async () => {
    const run = fixture()
    const secondStart = { ...start, seq: (finish.seq + 1) as SessionSeq, time: 45, data: { turn: 93 } }
    const secondInput = { ...userInput(explicitMemory), seq: (finish.seq + 2) as SessionSeq, time: 46 }
    const secondFinish = { ...finish, seq: (finish.seq + 12) as SessionSeq, time: 57, data: { ...finish.data, turn: 93 } }
    const pending = Promise.withResolvers<void>()
    const originalFlush = run.flush.getMockImplementation()!
    run.flush.mockImplementationOnce(async () => {
      await pending.promise
      return originalFlush()
    })
    const originalRead = run.readEvent.getMockImplementation()!
    run.readEvent.mockImplementation(async request => {
      const targetEvent = request.seq === secondFinish.seq ? secondFinish : request.seq === secondInput.seq ? secondInput : undefined
      if (targetEvent === undefined) return originalRead(request)
      return {
        session: run.session.header, inheritedEventCount: 0 as SessionEventWindow['inheritedEventCount'],
        target: targetEvent, events: [targetEvent], startSeq: request.seq, endSeq: request.seq,
      }
    })
    run.deliver(start, run.input, finish)
    await vi.waitFor(() => expect(run.flush).toHaveBeenCalledOnce())
    run.deliver(secondStart, secondInput, secondFinish)
    expect(run.flush).toHaveBeenCalledOnce()
    expect(run.record).not.toHaveBeenCalled()
    pending.resolve()
    await vi.waitFor(() => expect(run.record).toHaveBeenCalledTimes(2))
    expect(run.flush).toHaveBeenCalledTimes(2)
    expect(run.record).toHaveBeenNthCalledWith(1, target, expect.objectContaining({ kind: 'correction', seq: finish.seq }), 4, expect.any(Function))
    expect(run.record).toHaveBeenNthCalledWith(2, target, expect.objectContaining({ kind: 'memory-request', seq: secondFinish.seq }), 4, expect.any(Function))
  })

  it('does not inspect message content after the active turn loses its grant', async () => {
    const run = fixture()
    const readContent = vi.fn(() => run.input.data.content)
    const input: UserInput = { ...run.input, data: { ...run.input.data, get content() { return readContent() } } }
    run.deliver(start)
    run.state.grant = { mode: 'paused', revision: 5 }
    run.deliver(input, finish)
    await withoutWork()
    expect(readContent).not.toHaveBeenCalled()
    expect(run.record).not.toHaveBeenCalled()
  })
})
