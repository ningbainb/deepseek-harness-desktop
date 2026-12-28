import { expect, it, vi } from 'vitest'
import { messageBranches } from '../src/client/MessageBranch.tsx'
import { deferred } from './deferred.ts'

function setup() {
  const source = { id: 'a', cwd: 'D:/work', running: false, retainedBy: { mainView: 1 } }
  const child = { id: 'c', cwd: 'D:/work', retainedBy: {} }
  const list = { phase: 'ready', ids: ['a'], byId: { a: source, c: child } }
  const project = { workspaceId: 'w', path: source.cwd, defaultEnvironmentId: 'original', sessionIds: ['a'] }
  const registry = { phase: 'ready', state: 'idle', archivedSessionIds: [] as string[], items: [project] }
  const inbox: unknown[] = []
  const state = { sessionId: 'a', openState: 'open', running: false, pendingSubmissions: [] as string[] }
  const entry = (id: string, seq: number, kind = 'user') => ({
    type: 'event', event: { type: 'user/message', seq, surfaceOp: 'append', data: { id, source: { kind } } },
  })
  const entries = [entry('old', 3), entry('notice', 4, 'system'), entry('new', 23)]
  const binding = {
    sessionId: 'a', eventSource: { getSnapshot: () => ({ entries }) },
    session: { getSnapshot: () => state, projections: { faceOf: () => ({ getSnapshot: () => ({ 'next-step': inbox }) }) } },
  }
  const openSession = vi.fn()
  const pending = deferred<string>()
  const forkSession = vi.fn(async (_id: string, onCreated: (id: string) => void) => {
    const id = await pending.promise
    list.ids.push(id)
    project.sessionIds.push(id)
    onCreated(id)
    return id
  })
  const listeners = new Set<() => void>()
  const api = {
    sessions: { binding: vi.fn(() => binding), list: {
      getSnapshot: () => list,
      subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    } },
    workspaces: { list: { getSnapshot: () => registry } },
    uiWorkspace: { forkSession, openSession },
  }
  const controller = messageBranches(api as never)
  const run = (id = 'old') => controller.run('a' as never, id as never)
  return { run, controller, forkSession, openSession, pending, source, registry, project, child, entries, inbox, api, state, binding, listeners }
}

it('forks once at the selected durable user message, including its prompt but none of the later reply', async () => {
  const f = setup()
  const first = f.run()
  expect(await f.run()).toBe('busy')
  expect(await f.run('new')).toBe('busy')
  expect(f.forkSession).toHaveBeenCalledExactlyOnceWith('a', expect.any(Function), { atSeq: 3 })
  f.pending.resolve('c')
  expect(await first).toBe('opened')
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('c')
  expect(f.listeners.size).toBe(0)
})

it.each(['wrong user', 'synthetic', 'replacement', 'duplicate', 'running', 'pending', 'queued', 'archive', 'moved', 'ambiguous', 'disposed'])(
  'does not create a branch for an unavailable selection (%s)', async condition => {
    const f = setup()
    switch (condition) {
      case 'wrong user': f.entries[0]!.event.data.source.kind = 'system'; break
      case 'synthetic': f.entries[0]!.type = 'transient'; break
      case 'replacement': f.entries[0]!.event.surfaceOp = 'replace'; break
      case 'duplicate': f.entries.push(f.entries[0]!); break
      case 'running': f.state.running = true; break
      case 'pending': f.state.pendingSubmissions.push('pending'); break
      case 'queued': f.inbox.push({ source: { kind: 'user' } }); break
      case 'archive': f.registry.archivedSessionIds.push('a'); break
      case 'moved': f.project.path = 'D:/moved'; break
      case 'ambiguous': f.registry.items.push({ ...f.project, workspaceId: 'other' }); break
      case 'disposed': f.controller.dispose(); break
    }
    f.pending.resolve('c')
    expect(await f.run()).not.toBe('opened')
    expect(f.forkSession).not.toHaveBeenCalled()
    expect(f.openSession).not.toHaveBeenCalled()
  },
)

it.each(['leave', 'leave and return', 'environment', 'generation', 'archive', 'other path', 'dispose', 'same id'])(
  'never takes focus on a stale or invalid branch response (%s)', async mode => {
    const f = setup()
    const first = f.run()
    switch (mode) {
      case 'leave': f.source.retainedBy.mainView = 0; break
      case 'leave and return':
        f.source.retainedBy.mainView = 0
        f.listeners.forEach(listener => listener())
        f.source.retainedBy.mainView = 1
        break
      case 'environment': f.project.defaultEnvironmentId = 'moved'; break
      case 'generation': f.api.sessions.binding.mockReturnValue({ ...f.binding }); break
      case 'archive': f.registry.archivedSessionIds.push('c'); break
      case 'other path': f.child.cwd = 'D:/elsewhere'; break
      case 'dispose': f.controller.dispose(); break
    }
    f.pending.resolve(mode === 'same id' ? 'a' : 'c')
    expect(await first).not.toBe('opened')
    expect(f.openSession).not.toHaveBeenCalled()
    expect(f.listeners.size).toBe(0)
  },
)

it('recognizes a created child even if a later rename fails and never forks it a second time', async () => {
  const f = setup()
  f.forkSession.mockImplementationOnce(async (_id, onCreated) => {
    onCreated('c')
    throw new Error('rename failed')
  })
  expect(await f.run()).toBe('created')
  expect(f.forkSession).toHaveBeenCalledTimes(1)
  expect(f.openSession).not.toHaveBeenCalled()
})

it('rejects a different child from the one announced by the SDK', async () => {
  const f = setup()
  f.forkSession.mockImplementationOnce(async (_id, onCreated) => {
    f.api.sessions.list.getSnapshot().ids.push('c')
    f.project.sessionIds.push('c')
    onCreated('different')
    return 'c'
  })
  expect(await f.run()).toBe('created')
  expect(f.openSession).not.toHaveBeenCalled()
})
