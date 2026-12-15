import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { watchSessionSignals, type SessionSignals } from '../src/client/whale-island/session-signals.ts'
import { attentionOptions, installWaitTitle, navigateAttention } from '../src/client/whale-island/session-attention.ts'
import { ReturnPath, type ComposerHistory } from '../src/client/whale-island/return-path.ts'

function source<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
    publish(next: T = value) { value = next; for (const fn of [...listeners]) fn() },
    count: () => listeners.size,
  }
}

function feed() {
  const session = source({ running: false, removed: false, lastAgentError: null as string | null })
  function window(kind: string, type: string, reason?: string) {
    return {
      get entries(): never { throw new Error('The watch must not read or materialize transcript history') },
      change: { kind, entries: [{ event: { type, get data() {
        if (type !== 'turn/end') throw new Error('The watch must never access conversation content')
        return { reason: { kind: reason, error: 'Private message' } }
      } } }] },
    }
  }
  const eventSource = source(window('replace', 'turn/end', 'completed'))
  return { session, eventSource, emit: (type: string, reason?: string, kind = 'append') => {
    eventSource.publish(window(kind, type, reason))
  } }
}
const row = (id: string, title = '', running = false) => ({
  id, title, running, displayTitle: 'Private path', retainedBy: { mainView: 0 }, origin: undefined as string | undefined,
})

function setup(extra: ReturnType<typeof row>[] = []) {
  const main = row('current-id')
  main.retainedBy.mainView = 1
  const rows = [main, ...extra]
  const byId = Object.fromEntries(rows.map(item => [item.id, item]))
  const ids = rows.map(item => item.id)
  const list = source({ ids, byId, phase: 'ready' })
  const membership = { workspaceId: 'studio', sessionIds: [...ids] }
  const workspaces = source({ phase: 'ready', state: 'idle', items: [membership], archivedSessionIds: [] as string[] })
  const pending = source(new Map<string, unknown>())
  const panel = source({ activePanelId: 'desktop-whale-island' as string | null })
  const selectPanel = vi.fn((activePanelId: string | null) => panel.publish({ activePanelId }))
  const openSession = vi.fn((_id: string) => selectPanel(null))
  const bindings = new Map(ids.map(id => [id, feed()]))
  const sessions = { list, binding: (id: string) => bindings.get(id) }
  const services: Record<string, unknown> = {
    sessions, uiSession: { pendingInteractions: pending }, workspaces: { list: workspaces },
    uiWorkspace: { openSession }, layout: { panelInfo: panel, selectPanel },
  }
  const ctx = { get: (name: string) => services[name] } as unknown as Context
  const notify = vi.fn<(value: SessionSignals) => void>()
  return {
    list, main, bindings, membership, workspaces, pending, panel, services, openSession, selectPanel, notify,
    ctx, watch: () => watchSessionSignals(ctx, notify),
    last: () => notify.mock.calls.at(-1)![0],
  }
}

it('exposes only the title of a matched local wait and releases project observers as soon as it settles', async () => {
  const peer = row('peer', 'Cover')
  const f = setup([peer])
  f.main.title = 'Draft'
  const refreshed = vi.fn()
  const bridge: NonNullable<Parameters<typeof installWaitTitle>[1]> = {
    DafeiyuDesktopLifecycle: { refreshWaitScope: refreshed },
  }
  const stop = installWaitTitle(f.ctx, bridge)
  const title = bridge.__dshDafeiyuWaitScope!
  expect(f.list.count() + f.workspaces.count()).toBe(0)
  const question = { sessionId: peer.id, key: 'local-request', kind: 'question', text: 'private' }
  f.pending.publish(new Map([[peer.id, question]]))
  expect(title(peer.id, 'question')).toEqual({ title: 'Cover' })
  expect(title(peer.id, 'approval')).toBeNull()
  expect(title('unknown', 'question')).toBeNull()
  expect(f.list.count() + f.workspaces.count()).toBe(2)
  const watch = f.watch()
  const peerKey = f.last().targets.find(item => !item.current)!.key
  const registry = f.workspaces.getSnapshot()
  registry.items.push({ workspaceId: 'other', sessionIds: [peer.id] })
  refreshed.mockClear()
  f.workspaces.publish()
  expect(refreshed).toHaveBeenCalledOnce()
  expect(title(peer.id, 'question')).toBeNull()
  expect(await watch.open(peerKey)).toBe(false)
  expect(f.last().waiting).toBe(0)
  expect(f.openSession).not.toHaveBeenCalled()
  watch.dispose()
  registry.items.pop()
  f.pending.getSnapshot().set(f.main.id, { sessionId: f.main.id, key: 'active', kind: 'approval' })
  expect(title(peer.id, 'question')).toBeNull()
  expect(title(f.main.id, 'approval')).toEqual({ title: 'Draft' })
  f.pending.publish(new Map())
  expect(title(f.main.id, 'approval')).toBeNull()
  expect(f.list.count() + f.workspaces.count()).toBe(0)
  stop()
  expect(f.pending.count()).toBe(0)
  expect(bridge.__dshDafeiyuWaitScope).toBeUndefined()
  f.pending.getSnapshot().set(peer.id, question)
  expect(title(peer.id, 'question')).toBeNull()
})

it('keeps review kinds in the trusted picker and invalidates a changed kind even if a key is reused', async () => {
  const f = setup()
  const ask = { sessionId: f.main.id, key: 'request-secret', kind: 'question', text: 'private' }
  f.pending.publish(new Map([[f.main.id, ask]]))
  const handle = f.watch()
  const first = f.last().targets[0]!
  expect(first.review).toBe('question')
  expect(JSON.stringify(first)).not.toMatch(/private|request-secret/)
  f.pending.publish(new Map([[f.main.id, { ...ask, kind: 'approval' }]]))
  expect(await handle.open(first.key)).toBe(false)
  expect(f.last().targets[0]!.review).toBe('approval')
  expect(f.openSession).not.toHaveBeenCalled()
  handle.dispose()
})

it('limits targets to the conversation and its live, non-archived workspace peers', async () => {
  const child = row('subagent-id', 'child', true)
  child.origin = 'subagent'
  const f = setup([
    row('work-id', 'Making a draft', true), row('ask-id', 'A decision', true), row('off-id', 'foreign', true),
    row('old-id', 'archived', true), row('inactive-id', 'past conversation'), child,
  ])
  f.membership.sessionIds = f.membership.sessionIds.filter(id => id !== 'off-id')
  f.workspaces.getSnapshot().items.push({ workspaceId: 'other', sessionIds: ['off-id'] })
  f.workspaces.getSnapshot().archivedSessionIds.push('old-id')
  f.pending.getSnapshot().set('ask-id', { content: 'Private question' }).set('off-id', {}).set('subagent-id', {})
  const handle = f.watch()
  const snapshot = f.last()
  expect(snapshot).toMatchObject({ workspaceId: 'studio', state: 'waiting', running: 1, waiting: 1 })
  expect(snapshot.targets.map(({ label, state, current }) => [label, state, current])).toEqual([
    ['A decision', 'waiting', false], ['Making a draft', 'running', false], ['', 'idle', true],
  ])
  expect(JSON.stringify(snapshot)).not.toMatch(/-id|Private|foreign|child|archived/)
  expect(f.bindings.get('off-id')!.eventSource.count()).toBe(0)
  expect(f.bindings.get('inactive-id')!.eventSource.count()).toBe(0)
  expect(await handle.open('ask-id')).toBe(false)
  expect(f.openSession).not.toHaveBeenCalled()
  const returned = vi.fn()
  expect(await handle.open(snapshot.targets[0]!.key, returned)).toBe(true)
  expect(returned).toHaveBeenCalledExactlyOnceWith('ask-id')
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('ask-id')
  expect(f.panel.getSnapshot().activePanelId).toBeNull()
  expect(f.list.count() + f.pending.count() + f.workspaces.count() + f.panel.count()).toBe(0)
  expect(await handle.open(snapshot.targets[0]!.key)).toBe(false)
  handle.dispose()
})

it.each([
  ['completed', 'completed'], ['error', 'failed'], ['blocked', 'failed'], ['aborted', 'stopped'],
  ['interrupted', 'stopped'], ['max-tokens', 'stopped'], ['forked', 'idle'],
])('observes only new turn boundaries and distinguishes %s', async (reason, expected) => {
  const f = setup()
  const b = f.bindings.get(f.main.id)!
  f.main.running = true
  const handle = f.watch()
  const key = f.last().targets[0]!.key
  expect(f.last().state).toBe('running')
  b.emit('turn/end', 'completed', 'prepend')
  b.emit('turn/end', 'completed', 'replace')
  for (let i = 0; i < 100; ++i) {
    b.emit('assistant/live-chunk')
    b.session.publish()
  }
  await Promise.resolve()
  expect(f.notify).toHaveBeenCalledOnce()
  b.emit('turn/end', reason)
  f.main.running = false
  f.list.publish()
  await Promise.resolve()
  expect(f.last()).toMatchObject({ state: expected, running: 0, targets: [{ state: expected, current: true, key }] })
  expect(JSON.stringify(f.last())).not.toContain('Private')
  b.emit('turn/start')
  b.session.publish({ running: true, lastAgentError: null, removed: false })
  await Promise.resolve()
  expect(f.last()).toMatchObject({ state: 'running', running: 1 })
  b.session.publish({ running: false, lastAgentError: null, removed: false })
  await Promise.resolve()
  expect(f.last().state).toBe('idle')
  handle.dispose()
})

it.each([['completed', 'completed'], ['error', 'failed'], ['aborted', 'stopped']])(
  'shows live work ahead of a %s outcome while keeping its original picker link', async (reason, outcome) => {
    const peer = row('peer-id', 'Review', true)
    const f = setup([peer])
    f.main.running = true
    const handle = f.watch()
    const key = f.last().targets.find(item => !item.current)!.key
    f.bindings.get(peer.id)!.emit('turn/end', reason)
    peer.running = false
    f.list.publish()
    await Promise.resolve()
    expect(f.last()).toMatchObject({
      state: 'running', running: 1, waiting: 0,
      targets: [{ key, state: outcome, current: false }, { current: true, state: 'running' }],
    })
    f.pending.publish(new Map([[f.main.id, {}]]))
    await Promise.resolve()
    expect(f.last()).toMatchObject({ state: 'waiting', waiting: 1, running: 0 })
    f.pending.publish(new Map())
    await Promise.resolve()
    expect(f.last().state).toBe('running')
    f.main.running = false
    f.list.publish()
    await Promise.resolve()
    expect(f.last()).toMatchObject({ state: outcome, running: 0, waiting: 0 })
    const returned = vi.fn()
    expect(await handle.open(key, returned)).toBe(true)
    expect(returned).toHaveBeenCalledExactlyOnceWith(peer.id)
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith(peer.id)
    handle.dispose()
  },
)

it('keeps a terminal delta delivered in the same batch as a start and suppresses stale error text', async () => {
  const f = setup()
  const b = f.bindings.get(f.main.id)!
  b.session.publish({ running: false, lastAgentError: 'Previous private diagnosis', removed: false })
  const watcher = f.watch()
  expect(f.last().state).toBe('idle')
  f.main.running = true
  f.list.publish()
  b.emit('turn/end', 'completed')
  await Promise.resolve()
  expect(f.last().state).toBe('running')
  f.main.running = false
  f.list.publish()
  await Promise.resolve()
  expect(f.last().state).toBe('completed')
  b.session.publish({ running: true, lastAgentError: null, removed: false })
  await Promise.resolve()
  b.session.publish({ running: false, lastAgentError: 'Private diagnosis', removed: false })
  await Promise.resolve()
  expect(f.last().state).toBe('failed')
  expect(JSON.stringify(f.notify.mock.calls)).not.toContain('diagnosis')
  watcher.dispose()
})

it('never guesses workspace membership or lets a missing navigation service select a different target', async () => {
  const peer = row('peer-id', 'Other', true)
  const f = setup([peer])
  delete f.services.uiWorkspace
  const watcher = f.watch()
  const peerKey = f.last().targets.find(item => !item.current)!.key
  expect(await watcher.open(peerKey)).toBe(false)
  expect(f.selectPanel).not.toHaveBeenCalled()
  f.workspaces.getSnapshot().items.push({ workspaceId: 'ambiguous', sessionIds: [f.main.id] })
  f.workspaces.publish()
  await Promise.resolve()
  expect(f.last().workspaceId).toBeUndefined()
  expect(f.last().targets).toHaveLength(1)
  expect(await watcher.open(f.last().targets[0]!.key)).toBe(true)
  expect(f.selectPanel).toHaveBeenCalledExactlyOnceWith(null)
  watcher.dispose()
})

it.each(['catalog-pending', 'workspace-pending', 'workspace-loading', 'workspace-error', 'shared', 'legacy', 'blank', 'oversized'])(
  'drops peer subscriptions and invalidates stale links on %s', async condition => {
    const f = setup([row('peer-id', 'Peer', true)])
    const handle = f.watch()
    const old = f.last().targets.find(item => !item.current)!.key
    const returned = vi.fn()
    if (condition === 'catalog-pending') f.list.publish({ ...f.list.getSnapshot(), phase: 'pending' })
    else if (condition === 'workspace-pending') f.workspaces.publish({ ...f.workspaces.getSnapshot(), phase: 'pending' })
    else if (condition === 'workspace-loading') f.workspaces.publish({ ...f.workspaces.getSnapshot(), state: 'loading' })
    else if (condition === 'workspace-error') f.workspaces.publish({ ...f.workspaces.getSnapshot(), state: 'error' })
    else {
      f.membership.workspaceId = condition === 'blank' ? '  ' : condition === 'oversized' ? 'x'.repeat(257) : condition
      f.workspaces.publish()
    }
    expect(await handle.open(old, returned)).toBe(false)
    expect(returned).not.toHaveBeenCalled()
    expect(f.openSession).not.toHaveBeenCalled()
    expect(f.last().workspaceId).toBeUndefined()
    expect(f.last().targets).toEqual([expect.objectContaining({ current: true })])
    expect(f.last().running).toBe(0)
    expect(f.bindings.get('peer-id')!.eventSource.count()).toBe(0)
    handle.dispose()
  },
)

it('requires one catalogued main view and never exposes retained-only peer rows', async () => {
  const peer = row('peer-id', 'Peer', true)
  const f = setup([peer])
  const handle = f.watch()
  const original = f.last().targets.find(item => item.current)!
  peer.retainedBy.mainView = 1
  f.list.publish({ ...f.list.getSnapshot(), ids: [f.main.id] })
  expect(await handle.open(original.key)).toBe(false)
  expect(f.last().targets).toEqual([])
  expect(f.last().workspaceId).toBeUndefined()
  f.main.retainedBy.mainView = 0
  f.list.publish()
  await Promise.resolve()
  expect(f.last().targets).toEqual([])
  f.main.retainedBy.mainView = 1
  peer.retainedBy.mainView = 0
  f.list.publish()
  await Promise.resolve()
  expect(f.last().targets).toEqual([expect.objectContaining({ current: true })])
  expect(f.last().targets[0]!.key).not.toBe(original.key)
  expect(f.last().workspaceId).toBe('studio')
  handle.dispose()
})

it('revalidates the selected key against archive and workspace changes before opening', async () => {
  const peer = row('peer-id', 'Review', true)
  const f = setup([peer])
  const watcher = f.watch()
  const original = f.last().targets.find(item => !item.current)!
  f.workspaces.publish({ ...f.workspaces.getSnapshot(), archivedSessionIds: [peer.id] })
  expect(await watcher.open(original.key)).toBe(false)
  expect(f.bindings.get(peer.id)!.eventSource.count()).toBe(0)
  const old = f.last().targets[0]!.key
  f.workspaces.publish({ phase: 'ready', state: 'idle', items: [{ workspaceId: 'next', sessionIds: [f.main.id] }], archivedSessionIds: [] })
  expect(await watcher.open(old)).toBe(false)
  expect(f.last().workspaceId).toBe('next')
  expect(f.last().targets[0]!.key).not.toBe(old)
  f.workspaces.publish({ phase: 'ready', state: 'idle', items: [], archivedSessionIds: [] })
  await Promise.resolve()
  expect(f.last().workspaceId).toBeUndefined()
  expect(f.last().targets).toHaveLength(1)
  expect(f.openSession).not.toHaveBeenCalled()
  watcher.dispose()
})

it('keeps a confirmed result on release and rejects a stale or removed generation', async () => {
  const peer = row('peer-id', 'Review', true)
  const f = setup([peer])
  const watcher = f.watch()
  const b = f.bindings.get(peer.id)!
  b.emit('turn/end', 'error')
  f.bindings.delete(peer.id)
  peer.running = false
  f.list.publish()
  await Promise.resolve()
  expect(f.last().state).toBe('failed')
  expect(b.session.count() + b.eventSource.count()).toBe(0)
  const finished = f.last().targets[0]!.key
  const replacement = feed()
  f.bindings.set(peer.id, replacement)
  f.list.publish()
  expect(await watcher.open(finished)).toBe(false)
  expect(f.last().state).toBe('idle')
  const main = f.bindings.get(f.main.id)!
  const target = f.last().targets[0]!.key
  main.session.publish({ ...main.session.getSnapshot(), removed: true })
  expect(await watcher.open(target)).toBe(false)
  expect(f.last().targets).toEqual([])
  expect(f.openSession).not.toHaveBeenCalled()
  watcher.dispose()
})

it('rejects a replaced interaction in the island picker and the conversation header', async () => {
  const peer = row('peer-id', 'Cover')
  const f = setup([peer])
  const question = { kind: 'question', key: 'one', sessionId: peer.id }
  f.pending.publish(new Map([[peer.id, question]]))
  const watch = f.watch()
  const old = f.last().targets.find(item => !item.current)!
  const options = attentionOptions(f.ctx, f.main.id)!
  expect(options.requests).toEqual([{ id: peer.id, key: 'one', kind: 'question', title: 'Cover' }])
  f.pending.publish(new Map([[peer.id, { ...question, key: 'two' }]]))
  expect(await watch.open(old.key)).toBe(false)
  expect(f.last().targets.find(item => !item.current)!.key).not.toBe(old.key)
  f.panel.publish({ activePanelId: null })
  expect(navigateAttention(f.ctx, new ReturnPath(), {} as ComposerHistory, options, undefined, options.requests[0])).toBe(false)
  expect(f.openSession).not.toHaveBeenCalled()
  watch.dispose()
})

it('keeps the first return point and excludes stale, archived, ambiguous or unrelated targets', () => {
  const peer = row('peer-id', 'Review')
  const f = setup([peer])
  f.panel.publish({ activePanelId: null })
  const links = new ReturnPath()
  const history = { bookmark: vi.fn(() => ({})) } as unknown as ComposerHistory
  const request = { kind: 'approval', key: 'request', sessionId: peer.id }
  f.pending.publish(new Map([[peer.id, request]]))
  const options = attentionOptions(f.ctx, f.main.id)!
  const go = () => navigateAttention(f.ctx, links, history, options, links.getSnapshot(), options.requests[0])
  const registry = f.workspaces.getSnapshot()
  registry.archivedSessionIds.push(peer.id)
  expect(go()).toBe(false)
  registry.archivedSessionIds.pop()
  registry.items.push({ workspaceId: 'other', sessionIds: [peer.id] })
  expect(go()).toBe(false)
  f.membership.sessionIds.pop()
  expect(go()).toBe(false)
  registry.items.pop()
  f.membership.sessionIds.push(peer.id)
  f.pending.getSnapshot().set(f.main.id, { ...request, sessionId: f.main.id })
  expect(go()).toBe(false)
  f.pending.getSnapshot().delete(f.main.id)
  expect(go()).toBe(true)
  expect(links.getSnapshot()).toMatchObject({ sessionId: peer.id, chat: { id: f.main.id, workspaceId: 'studio' } })
  links.set({ sessionId: f.main.id })
  expect(go()).toBe(true)
  expect(links.getSnapshot()).toEqual({ sessionId: peer.id })
  expect(history.bookmark).toHaveBeenCalledOnce()
})

it('handles a rejected navigation without closing the island and cancels queued emissions on teardown', async () => {
  const f = setup()
  f.openSession.mockImplementation(() => { throw new Error('Conversation no longer available') })
  const watcher = f.watch()
  const key = f.last().targets[0]!.key
  expect(await watcher.open(key)).toBe(false)
  expect(f.selectPanel).not.toHaveBeenCalled()
  f.pending.publish(new Map([[f.main.id, {}]]))
  watcher.dispose()
  await Promise.resolve()
  expect(f.notify).toHaveBeenCalledOnce()
  expect(f.bindings.get(f.main.id)!.session.count()).toBe(0)
  expect(f.bindings.get(f.main.id)!.eventSource.count()).toBe(0)
  expect(f.panel.count()).toBe(0)
})

it('bounds observers, prioritizes newly active peers over dormant feeds and counts every active peer', async () => {
  const peers = Array.from({ length: 35 }, (_, i) => row('peer-' + i, 'Task ' + i, true))
  const f = setup(peers)
  const watcher = f.watch()
  const subscriptions = () => [...f.bindings.values()].reduce((sum, b) => sum + b.eventSource.count(), 0)
  expect(subscriptions()).toBeLessThanOrEqual(8)
  expect(f.last().running).toBe(35)
  for (const peer of peers) peer.running = false
  f.list.publish()
  await Promise.resolve()
  const last = peers.at(-1)!
  last.running = true
  f.list.publish()
  await Promise.resolve()
  const b = f.bindings.get(last.id)!
  expect(b.eventSource.count()).toBe(1)
  expect(subscriptions()).toBeLessThanOrEqual(8)
  last.running = false
  b.emit('turn/end', 'completed')
  f.list.publish()
  await Promise.resolve()
  expect(f.last().state).toBe('completed')
  watcher.dispose()
  expect(subscriptions()).toBe(0)
})
