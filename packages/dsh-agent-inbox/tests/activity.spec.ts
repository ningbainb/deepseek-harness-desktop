import { describe, expect, it } from 'vitest'
import { createFixtureSession } from '../../../shared/tests/session-fixture.ts'
import { SessionSeq, SessionId, SessionLogOffset, SESSION_FORMAT_VERSION } from '../src/host/sdk-adapter.ts'
import type { Session, SessionEvent } from '../src/host/sdk-adapter.ts'
import { createActivity } from '../src/host/activity.ts'

describe('Host-scoped workbench', () => {
  const session = (id: string) => ({ id, requestContext: () => ({ model: 'local-model' }) }) as Session
  const event = (seq: number, end = false) => ({ seq, time: seq, type: end ? 'turn/end' : 'turn/start', data: end ? { reason: {kind: 'completed'} } : {} }) as SessionEvent
  it('reconciles sequence replays, filters private sessions and excludes content from projection', async () => {
    const access = new Set(['a'])
    const hub = createActivity({ board: () => undefined, pending: () => [], access: () => id => access.has(id), decide: () => false, detail: () => undefined })
    hub.observe(session('b'), event(9))
    hub.observe(session('a'), event(3,true))
    hub.observe(session('a'), event(2))
    hub.observe(session('a'), event(3,true))
    const first = await hub.service.snapshot()
    expect(first.rows).toHaveLength(1)
    expect(first.rows[0]).toMatchObject({ sessionId: 'a', model: 'local-model', status: 'completed', sequence: 3, hostId: first.host.id })
    const waiting = hub.service.wait(first.cursor, new AbortController().signal)
    const finish = hub.question('a')
    const next = await waiting
    expect(next?.cursor).not.toBe(first.cursor)
    expect(next?.rows[0].status).toBe('question')
    finish()
    access.clear()
    expect((await hub.service.snapshot()).rows).toEqual([])
  })
  it('returns a fresh snapshot for an obsolete cursor and stops cleanly if a device disconnects', async () => {
    const hub = createActivity({ board: () => undefined, pending: () => [], access: () => () => true, decide: () => false, detail: () => undefined })
    const controller = new AbortController()
    const current = await hub.service.wait('previous-host-generation', controller.signal)
    const pending = hub.service.wait(current!.cursor, controller.signal)
    controller.abort()
    expect(await pending).toBeNull()
  })

  const deps = () => ({ board: () => undefined, pending: () => [], access: () => () => true, decide: () => false, detail: () => undefined })
  it('checks approval visibility after an asynchronous board read and excludes private requests from the cursor', async () => {
    const grants = new Set(['a', 'b'])
    const items = ['a', 'b'].map(id => ({ id, sessionId: id, toolName: 'write', waitingSince: 1 }))
    let finishRead!: () => void
    const loading = new Promise<void>(resolve => { finishRead = resolve })
    const hub = createActivity({ ...deps(), access: () => id => grants.has(id), pending: () => items,
      board: () => ({ read: async () => { await loading; return [] } }) })
    const started = hub.service.snapshot()
    grants.delete('b')
    finishRead()
    const snapshot = await started
    expect(snapshot.rows.map(r => r.requestId)).toEqual(['a'])
    expect(snapshot.rows[0]).not.toHaveProperty('arguments')
    items.pop()
    expect((await hub.service.snapshot()).cursor).toBe(snapshot.cursor)
  })
  it('withdraws an aborted question immediately, even if the SDK answerer is still pending', async () => {
    const hub = createActivity(deps())
    const abort = new AbortController()
    const finish = hub.question('a', abort.signal)
    const pending = await hub.service.snapshot()
    expect(pending.rows[0].status).toBe('question')
    const waiting = hub.service.wait(pending.cursor, new AbortController().signal)
    abort.abort()
    expect((await waiting)?.rows).toEqual([])
    finish()
    hub.question('a', abort.signal)
    expect((await hub.service.snapshot()).rows).toEqual([])
  })
  it('bounds repeated access checks per snapshot and never forwards extra board fields', async () => {
    let checks = 0
    let granted = true
    const board = Array.from({ length: 300 }, (_, i) => ({
      sessionId: 'a', taskId: 't', eventId: String(i), timestamp: i, status: 'completed' as const,
      arguments: 'private', prompt: 'private', hostId: 'foreign',
    }))
    const hub = createActivity({ ...deps(), board: () => ({ read: async () => board }),
      access: () => () => { checks++; return granted } })
    const snapshot = await hub.service.snapshot()
    expect(checks).toBe(1)
    expect(snapshot.more).toBe(true)
    expect(snapshot.rows).toHaveLength(200)
    expect(snapshot.rows[0]).toMatchObject({ hostId: snapshot.host.id, eventId: '299' })
    expect(JSON.stringify(snapshot)).not.toContain('private')
    granted = false
    expect((await hub.service.snapshot()).rows).toEqual([])
    expect(checks).toBe(2)
  })
  const start = (seq: number) => ({ type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: 0 } } as const)
  const end = (seq: number, kind: 'completed' | 'forked' | 'interrupted') => ({ type: 'turn/end', seq: SessionSeq(seq), time: seq, data: { turn: 0, reason: { kind } } } as const)
  it('separates forked SDK seeds from owned turns and reinstates authoritative lower sequences on reattach', async () => {
    const hub = createActivity(deps())
    const id = SessionId('source')
    hub.restore(createFixtureSession(id, [start(0), end(1, 'completed')]))
    const child = SessionId('child')
    const header = { id: child, createdAt: 0, version: SESSION_FORMAT_VERSION, isSeeded: true }
    const marker = { type: 'session/end-seed', seq: SessionSeq(1), time: 0, data: { inherited: true } } as const
    hub.restore(createFixtureSession(child, [start(0), marker, end(2, 'forked')], header, SessionLogOffset(1)))
    expect((await hub.service.snapshot()).rows.map(r => [r.sessionId, r.status])).toEqual([['source', 'completed']])
    hub.restore(createFixtureSession(id, [start(0)]))
    expect((await hub.service.snapshot()).rows[0]).toMatchObject({ sessionId: id, status: 'running', sequence: 0 })
    hub.restore(createFixtureSession(child, [start(0), marker, end(2, 'forked'), start(3), end(4, 'interrupted')], header, SessionLogOffset(1)))
    expect((await hub.service.snapshot()).rows[0]).toMatchObject({ sessionId: child, status: 'interrupted', sequence: 4 })
    hub.restore(createFixtureSession(id))
    expect((await hub.service.snapshot()).rows.map(r => r.sessionId)).toEqual([child])
  })
  it('changes the cursor across plugin epochs even if the visible rows and Host ID match', async () => {
    const first = await createActivity(deps()).service.snapshot()
    const next = await createActivity(deps()).service.snapshot()
    expect(first.host.id).toBe(next.host.id)
    expect(first.rows).toEqual(next.rows)
    expect(first.cursor).not.toBe(next.cursor)
  })
  it('keeps manual activity after a settled board run and merges a running board run', async () => {
    const board = [{ sessionId: 'a', taskId: 't', eventId: 'run', title: 'task', status: 'completed' as 'completed' | 'running', timestamp: 3 }]
    const hub = createActivity({ ...deps(), board: () => ({ read: async () => board }) })
    hub.observe(session('a'), event(2, true))
    expect((await hub.service.snapshot()).rows.map(r => r.eventType)).toEqual(['task/run'])
    hub.observe(session('a'), event(5))
    expect((await hub.service.snapshot()).rows.map(r => r.eventType)).toEqual(['turn/start', 'task/run'])
    board[0]!.status = 'running'
    expect((await hub.service.snapshot()).rows.map(r => r.eventType)).toEqual(['task/run'])
  })
})
