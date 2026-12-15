import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionLogOffset, type SessionHeader } from '@deepseek-ai/dsh-session'
import {
  Session, fixtureSessionData, SessionProjectionCache, titleProjectionDefinition,
  type CheckpointRecord, type ReadonlySessionData,
} from './session-sdk-fixture.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { installSessionCheckpointRecovery, refreshBlankSessionCheckpoints, type SessionCheckpointRecoveryServices } from '../src/session-checkpoint-recovery.ts'

function fixture(count = 1) {
  const histories = Array.from({ length: count }, (_unused, index) => {
    const sessionId = SessionId(`checkpoint-${index}`)
    const session = Session.create(sessionId, [], { ...Session.create(sessionId).header, cwd: '/fixture', createdAt: index + 1 })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Durable original message' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    return { session, events: session.snapshotEvents() }
  })
  const checkpoints = new Map(histories.map(({ session }) => [session.id, {
    asOfSeq: -1, meta: {},
    values: { sessionListMetadata: { blank: true, lastPromptAt: null } },
  }]))
  const handles = histories.map(({ session, events }) => ({
    header: session.header, inheritedEventCount: SessionLogOffset(0),
    read: vi.fn(async () => ({ events, eventState: 'detached' as const })),
    close: vi.fn(async () => {}),
  }))
  type Source = Parameters<SessionCheckpointRecoveryServices['cache']['write']>[0]
  const folded = new Map<ReadonlySessionData, ReturnType<typeof checkpoints.get>>()
  const services = {
    sessionData: fixtureSessionData,
    persistence: {
      list: vi.fn(async () => histories.map(({ session }) => ({ header: session.header, revision: 'fixture' }))),
      stat: vi.fn(async (id: SessionId) => ({ header: histories.find(({ session }) => session.id === id)!.session.header, revision: 'fixture' })),
      open: vi.fn(async sessionId => handles[histories.findIndex(({ session }) => session.id === sessionId)]),
    },
    projections: {
      getProjectionsFromCache: vi.fn((header: SessionHeader, _keys?: readonly string[], _options?: { acceptLowerFormatVersion?: boolean }) => checkpoints.get(header.id)),
      getProjections: vi.fn((data: ReadonlySessionData) => {
        const snapshot = { asOfSeq: data.seq - 1, meta: {}, values: { sessionListMetadata: { blank: false, lastPromptAt: 1 } } }
        folded.set(data, snapshot)
        return snapshot
      }),
    },
    cache: {
      write: vi.fn(async (source: Source) => {
        const snapshot = folded.get(source.readonlyView())
        if (!snapshot) throw new Error('Checkpoint must use the same validated data view')
        checkpoints.set(source.id, snapshot)
      }),
    },
    sessions: { get: vi.fn(() => undefined), messageProjections: [] },
  }
  return { histories, checkpoints, handles, services }
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('cold blank session checkpoint recovery', () => {
  it('waits for the official session controller to register metadata before scanning cold checkpoints', async () => {
    const ctx = new Context()
    const { services, histories, handles, checkpoints } = fixture()
    const original = JSON.stringify(histories[0].events)
    let metadataRegistered = false
    const cachedSnapshot = services.projections.getProjectionsFromCache.getMockImplementation()!
    services.projections.getProjectionsFromCache.mockImplementation(header => metadataRegistered ? cachedSnapshot(header) : undefined)
    try {
      ctx.provide('sessions', services.sessions as never)
      ctx.provide('sessionPersistence', services.persistence as never)
      ctx.provide('sessionProjectionCache', services.cache as never)
      ctx.provide('sessionData', services.sessionData)
      ctx.provide('sessionProjections', services.projections as never)
      ctx.provide('logger', { warn: vi.fn() } as never)
      installSessionCheckpointRecovery(ctx)
      await new Promise(resolveWait => setTimeout(resolveWait, 20))
      expect(services.persistence.list).not.toHaveBeenCalled()
      expect(services.projections.getProjectionsFromCache).not.toHaveBeenCalled()
      metadataRegistered = true
      ctx.provide('sessionController', {} as never)
      await vi.waitFor(() => expect(handles[0].close).toHaveBeenCalledTimes(1))
      expect(services.persistence.list).toHaveBeenCalledTimes(1)
      expect(services.cache.write).toHaveBeenCalledTimes(1)
      expect(checkpoints.get(histories[0].session.id)?.values.sessionListMetadata.blank).toBe(false)
      expect(JSON.stringify(histories[0].events)).toBe(original)
      expect(services.sessions.get).not.toHaveBeenCalledWith(expect.anything(), expect.anything())
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('disposes a pending recovery registration without scanning after the controller arrives', async () => {
    const ctx = new Context()
    const { services } = fixture()
    ctx.provide('sessions', services.sessions as never)
    ctx.provide('sessionPersistence', services.persistence as never)
    ctx.provide('sessionProjectionCache', services.cache as never)
    ctx.provide('sessionData', services.sessionData)
    ctx.provide('sessionProjections', services.projections as never)
    installSessionCheckpointRecovery(ctx)
    await ctx.fiber.dispose()
    ctx.provide('sessionController', {} as never)
    await new Promise(resolveWait => setTimeout(resolveWait, 20))
    expect(services.persistence.list).not.toHaveBeenCalled()
    expect(services.cache.write).not.toHaveBeenCalled()
  })

  it('folds only validated durable events without activating or mutating the session', async () => {
    const { services, handles, histories } = fixture()
    const original = JSON.stringify(histories[0].events)
    const result = await refreshBlankSessionCheckpoints(services, new AbortController().signal)
    expect(result).toEqual({ scanned: 1, refreshed: 1, failed: 0 })
    expect(services.persistence.open).toHaveBeenCalledWith(histories[0].session.id, 'read', { signal: expect.any(AbortSignal) })
    expect(services.cache.write).toHaveBeenCalledTimes(1)
    const source = services.cache.write.mock.calls[0]![0]
    expect(source.header).toEqual(histories[0].session.header)
    expect(source.inheritedEventCount).toBe(0)
    expect(await source.readonlyView().readEvents()).toEqual(histories[0].events)
    expect(source.readonlyView().seq).toBe(histories[0].events.length)
    expect(services.projections.getProjections).toHaveBeenCalledWith(source.readonlyView())
    expect(handles[0].close).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(histories[0].events)).toBe(original)
  })

  it('writes the precise original log watermark through the RC1 cache without a synthetic resume marker', async () => {
    const ctx = new Context()
    const { services, handles, histories } = fixture()
    const session = histories[0].session
    session.append('session/title', { title: 'Saved name', messageSeqs: [], source: { kind: 'user' } })
    const events = await session.readEvents()
    handles[0].read.mockResolvedValue({ events, eventState: 'shared-frozen' })
    const records = new Map<SessionId, CheckpointRecord>()
    const table = {
      get: (id: SessionId) => records.get(id),
      put: async (id: SessionId, record: CheckpointRecord) => { records.set(id, record) },
    }
    const title = await fixtureSessionData.register(titleProjectionDefinition)
    try {
      ctx.provide('sessions', services.sessions as never)
      ctx.provide('sessionData', fixtureSessionData)
      ctx.provide('storageDomain', { open: async () => ({ table: () => table, close: async () => {} }) } as never)
      await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 50, writeIntervalMs: 10_000 })
      const cache: SessionCheckpointRecoveryServices['cache'] = ctx.sessionProjectionCache
      const publish = services.cache.write.getMockImplementation()!
      services.cache.write.mockImplementation(async source => {
        await cache.write(source)
        await publish(source)
      })
      expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal))
        .toEqual({ scanned: 1, refreshed: 1, failed: 0 })
      expect(ctx.sessionProjectionCache.checkpointRowsForHeader(session.header)?.title)
        .toEqual({ ver: titleProjectionDefinition.stateVersion, seq: events.at(-1)!.seq, val: 'Saved name' })
      expect(await session.readEvents()).toEqual(events)
      expect(handles[0].close).toHaveBeenCalledTimes(1)
    } finally {
      await title.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('leaves an absent or already nonblank checkpoint untouched', async () => {
    const { services, checkpoints, histories } = fixture(2)
    checkpoints.delete(histories[0].session.id)
    checkpoints.get(histories[1].session.id)!.values.sessionListMetadata.blank = false
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 2, refreshed: 0, failed: 0 })
    expect(services.persistence.open).not.toHaveBeenCalled()
  })

  it('refreshes a predecessor title from the durable log once', async () => {
    const { services, checkpoints, histories, handles } = fixture()
    const { session, events } = histories[0]
    checkpoints.delete(session.id)
    services.projections.getProjectionsFromCache.mockImplementation((header, _keys, options) =>
      options?.acceptLowerFormatVersion ? { asOfSeq: events[0].seq, meta: {}, values: { title: 'Automatic title' } } : checkpoints.get(header.id))
    const durable = {
      asOfSeq: events.at(-1)!.seq, meta: {},
      values: { sessionListMetadata: { blank: false, lastPromptAt: 1 }, title: 'Renamed before upgrade' },
    }
    services.projections.getProjections.mockReturnValueOnce(durable)
    services.cache.write.mockImplementationOnce(async source => { checkpoints.set(source.id, durable) })
    const signal = new AbortController().signal
    expect(await refreshBlankSessionCheckpoints(services, signal)).toEqual({ scanned: 1, refreshed: 1, failed: 0 })
    expect(services.projections.getProjectionsFromCache).toHaveBeenCalledWith(session.header, ['title'], { acceptLowerFormatVersion: true })
    expect(checkpoints.get(session.id)).toBe(durable)
    expect(await refreshBlankSessionCheckpoints(services, signal)).toEqual({ scanned: 1, refreshed: 0, failed: 0 })
    expect(handles[0].read).toHaveBeenCalledTimes(1)
  })

  it('does not rewrite a blank checkpoint that already covers the durable cut', async () => {
    const { services, checkpoints, histories, handles } = fixture()
    checkpoints.get(histories[0].session.id)!.asOfSeq = histories[0].events.at(-1)!.seq
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 1, refreshed: 0, failed: 0 })
    expect(services.cache.write).not.toHaveBeenCalled()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('does not read live sessions, subagents or sessions without a workspace', async () => {
    const { services, histories } = fixture(3)
    services.persistence.list.mockResolvedValue([
      { header: histories[0].session.header, revision: 'fixture' },
      { header: { ...histories[1].session.header, origin: 'subagent' }, revision: 'fixture' },
      { header: { ...histories[2].session.header, cwd: undefined }, revision: 'fixture' },
    ])
    services.sessions.get.mockImplementation(sessionId => sessionId === histories[0].session.id ? histories[0].session : undefined)
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 3, refreshed: 0, failed: 0 })
    expect(services.persistence.open).not.toHaveBeenCalled()
    expect(services.cache.write).not.toHaveBeenCalled()
  })

  it('isolates a cache lookup failure without hiding the next recoverable session', async () => {
    const { services, handles } = fixture(2)
    services.projections.getProjectionsFromCache.mockImplementationOnce(() => { throw new Error('Unavailable checkpoint') })
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 2, refreshed: 1, failed: 1 })
    expect(handles[0].read).not.toHaveBeenCalled()
    expect(handles[1].close).toHaveBeenCalledTimes(1)
  })

  it('isolates failed reads and still restores another session', async () => {
    const { services, handles } = fixture(2)
    handles[0].read.mockRejectedValue(new Error('Corrupt log'))
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 2, refreshed: 1, failed: 1 })
    expect(services.cache.write).toHaveBeenCalledTimes(1)
    expect(handles[0].close).toHaveBeenCalledTimes(1)
    expect(handles[1].close).toHaveBeenCalledTimes(1)
  })

  it('leaves a session that becomes live during the read untouched', async () => {
    const { services, handles, histories } = fixture()
    handles[0].read.mockImplementation(async () => {
      services.sessions.get.mockReturnValue(histories[0].session)
      return { events: histories[0].events, eventState: 'detached' }
    })
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 1, refreshed: 0, failed: 0 })
    expect(services.cache.write).not.toHaveBeenCalled()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('does not publish a checkpoint over a changed storage revision', async () => {
    const { services, handles } = fixture()
    services.persistence.stat.mockResolvedValueOnce({ header: handles[0].header, revision: 'replaced' })
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 1, refreshed: 0, failed: 0 })
    expect(services.cache.write).not.toHaveBeenCalled()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('preserves the previous checkpoint when an SDK projection stops part-way through a log', async () => {
    const { services, histories, handles } = fixture()
    services.projections.getProjections.mockReturnValueOnce({
      asOfSeq: histories[0].events.at(-1)!.seq,
      meta: { title: { error: true } },
      values: { sessionListMetadata: { blank: false, lastPromptAt: 1 } },
    })
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 1, refreshed: 0, failed: 1 })
    expect(services.cache.write).not.toHaveBeenCalled()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('waits for the SDK cache durability chain and times out instead of pretending it succeeded', async () => {
    vi.useFakeTimers()
    const timeoutController = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => {
      setTimeout(() => timeoutController.abort(new Error('Timeout')), milliseconds)
      return timeoutController.signal
    })
    const { services, handles } = fixture()
    services.cache.write.mockImplementation(async () => {})
    const result = refreshBlankSessionCheckpoints(services, new AbortController().signal)
    let settled = false
    void result.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toEqual({ scanned: 1, refreshed: 0, failed: 1 })
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('releases the reader if shutdown occurs while the SDK write chain is blocked', async () => {
    const { services, handles } = fixture()
    const controller = new AbortController()
    services.cache.write.mockImplementationOnce(() => {
      controller.abort()
      return new Promise<void>(() => {})
    })
    await expect(refreshBlankSessionCheckpoints(services, controller.signal)).rejects.toThrow()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('honors shutdown cancellation and releases read handles', async () => {
    const { services, handles } = fixture()
    const controller = new AbortController()
    handles[0].read.mockImplementation(async () => { controller.abort(); return { events: [], eventState: 'detached' } })
    await expect(refreshBlankSessionCheckpoints(services, controller.signal)).rejects.toThrow()
    expect(services.cache.write).not.toHaveBeenCalled()
    expect(handles[0].close).toHaveBeenCalledTimes(1)
  })

  it('limits concurrent storage reads to four', async () => {
    const { services, handles } = fixture(9)
    let active = 0
    let maximum = 0
    for (const handle of handles) {
      const originalRead = handle.read.getMockImplementation()!
      handle.read.mockImplementation(async () => {
        active += 1
        maximum = Math.max(maximum, active)
        await new Promise(resolveWait => setTimeout(resolveWait, 5))
        active -= 1
        return originalRead()
      })
    }
    expect(await refreshBlankSessionCheckpoints(services, new AbortController().signal)).toEqual({ scanned: 9, refreshed: 9, failed: 0 })
    expect(maximum).toBe(4)
  })
})
