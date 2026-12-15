import type { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { trackComposer } from '../src/client/whale-island/return-to-chat.ts'

afterEach(() => { vi.unstubAllGlobals() })

function setup() {
  const id = 'main'
  const main = { id, retainedBy: { mainView: 1 } }
  const peer = { id: 'peer', retainedBy: { mainView: 0 } }
  const catalog = { phase: 'ready', ids: [id], byId: { main, peer } }
  const registry = {
    phase: 'ready', state: 'idle', archivedSessionIds: [] as string[],
    items: [{ workspaceId: 'studio', sessionIds: [id] }],
  }
  const session = { sessionId: id, removed: false, subagent: null as null | { address: { mode: string } } }
  const binding = { sessionId: id, session: { getSnapshot: () => session } }
  const sessions = {
    list: { getSnapshot: () => catalog },
    binding: (key: string) => key === id ? binding : undefined,
  }
  const write = vi.fn(() => 'applied')
  const services: Record<string, unknown> = {
    sessions, workspaces: { list: { getSnapshot: () => registry } },
    conversation: { input: { requestDraftInitialization: write } },
  }
  const frames: (() => void)[] = []
  const editor = { isContentEditable: true, focus: vi.fn() }
  const panel = { querySelector: (selector: string) => selector === '[data-composer-input]' ? editor : null }
  const page = {
    addEventListener: vi.fn(), removeEventListener: vi.fn(), activeElement: null,
    querySelector: (_selector: string): typeof panel | null => null,
  }
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', { getSelection: () => null })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
  const tracker = trackComposer({ get: (name: string) => services[name] } as unknown as Context)
  const mount = () => { page.querySelector = selector => selector === '[data-conversation-session="main"]' ? panel : null }
  const unmount = () => { page.querySelector = () => null }
  return { id, catalog, peer, session, registry, sessions, binding, services, write, tracker, mount, unmount, editor, frames, page, panel }
}

it('offers the pet a scoped return location without handing it a session or its draft', () => {
  const f = setup()
  const saved = f.tracker.capture()
  expect(saved.origin).toStrictEqual({ id: f.id, workspaceId: 'studio', view: { range: undefined, top: null, inputTop: undefined } })
  f.registry.items = []
  expect(f.tracker.capture().origin).toBeUndefined()
  expect(f.write).not.toHaveBeenCalled()
  f.tracker.dispose()
})

it('preserves the selection of an ungrouped chat when Esc closes the pet picker', () => {
  const f = setup()
  f.registry.items = []
  f.mount()
  const text = { nodeType: 3, nodeValue: 'notes', parentNode: f.editor }
  Object.assign(f.editor, { textContent: 'notes', contains: (node: unknown) => node === text, childNodes: [text] })
  vi.stubGlobal('Node', { TEXT_NODE: 3 })
  const setBaseAndExtent = vi.fn()
  vi.stubGlobal('window', { getSelection: () => ({
    rangeCount: 1, anchorNode: text, focusNode: text, anchorOffset: 4, focusOffset: 2, setBaseAndExtent,
  }) })
  const saved = f.tracker.capture()
  expect(saved.origin).toBeUndefined()
  expect(saved.hasSelection).toBe(true)
  saved.restore(new AbortController().signal)
  f.frames.shift()!()
  expect(setBaseAndExtent).toHaveBeenCalledExactlyOnceWith(text, 4, text, 2)
  expect(f.write).not.toHaveBeenCalled()
  f.tracker.dispose()
})

it('preserves an existing draft across unmount, appends only once and restores the remounted editor', () => {
  const f = setup()
  f.mount()
  const saved = f.tracker.capture()
  f.unmount()
  f.registry.state = 'loading'
  f.registry.items = [{ ...f.registry.items[0]! }]
  expect(saved.append('context')).toBe(true)
  expect(saved.append('again')).toBe(false)
  expect(f.write).toHaveBeenCalledExactlyOnceWith(f.binding, { prompt: 'context', whenDraftExists: 'append' })
  saved.restore(new AbortController().signal)
  f.frames.shift()!()
  expect(f.editor.focus).not.toHaveBeenCalled()
  f.mount()
  f.frames.shift()!()
  expect(f.editor.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  f.tracker.dispose()
})

it('waits for the primary composer without focusing an embedded copy of the same chat', () => {
  const f = setup()
  const saved = f.tracker.capture()
  const second = { ...f.editor, focus: vi.fn() }
  const embedded = { dataset: { conversationVariant: 'embedded' }, querySelector: () => second }
  let mounted = false
  f.page.querySelector = selector => selector.includes('data-conversation-variant="main"') ? mounted ? f.panel : null : embedded
  saved.restore(new AbortController().signal)
  f.frames.shift()!()
  expect(second.focus).not.toHaveBeenCalled()
  mounted = true
  f.frames.shift()!()
  expect(f.editor.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  expect(second.focus).not.toHaveBeenCalled()
  f.tracker.dispose()
})

it.each(['ungrouped', 'no-service'])('supports a retained %s conversation with no visible editor', mode => {
  const f = setup()
  if (mode === 'ungrouped') f.registry.items = []
  else delete f.services.workspaces
  expect(f.tracker.capture().append('draft')).toBe(true)
  expect(f.write).toHaveBeenCalledOnce()
  f.tracker.dispose()
})

it('never redirects an unbound hero capture into the next session', () => {
  const f = setup()
  const binding = f.sessions.binding
  f.sessions.binding = () => undefined
  const saved = f.tracker.capture()
  f.sessions.binding = binding
  expect(saved.sessionId).toBeUndefined()
  expect(saved.append('draft')).toBe(false)
  saved.restore(new AbortController().signal)
  expect(f.frames).toHaveLength(0)
  expect(f.write).not.toHaveBeenCalled()
  f.tracker.dispose()
})

it.each([
  'overlap', 'retained-only', 'catalog-pending', 'archived', 'removed', 'replaced',
  'workspace-changed', 'workspace-ambiguous', 'workspace-pending', 'workspace-error', 'owner-lost', 'service-lost',
])('rejects %s on capture, append and delayed focus', condition => {
  const f = setup()
  const saved = f.tracker.capture()
  saved.restore(new AbortController().signal)
  if (condition === 'overlap') f.peer.retainedBy.mainView = 1
  if (condition === 'retained-only') f.catalog.ids = []
  if (condition === 'catalog-pending') f.catalog.phase = 'pending'
  if (condition === 'archived') f.registry.archivedSessionIds.push(f.id)
  if (condition === 'removed') f.session.removed = true
  if (condition === 'replaced') f.sessions.binding = () => ({ ...f.binding })
  if (condition === 'workspace-changed') f.registry.items[0]!.workspaceId = 'other'
  if (condition === 'workspace-ambiguous') f.registry.items.push({ workspaceId: 'other', sessionIds: [f.id] })
  if (condition === 'workspace-pending') f.registry.phase = 'pending'
  if (condition === 'workspace-error') f.registry.state = 'error'
  if (condition === 'owner-lost') f.registry.items = []
  if (condition === 'service-lost') delete f.services.workspaces
  expect(saved.append('draft')).toBe(false)
  const validNewTarget = ['workspace-changed', 'owner-lost', 'service-lost', 'replaced'].includes(condition)
  expect(f.tracker.capture().sessionId).toBe(validNewTarget ? f.id : undefined)
  f.mount()
  f.frames.shift()!()
  expect(f.editor.focus).not.toHaveBeenCalled()
  expect(f.write).not.toHaveBeenCalled()
  f.tracker.dispose()
})

it('keeps read-only subagents and disposed captures from receiving a draft', () => {
  const f = setup()
  f.session.subagent = { address: { mode: 'unknown' } }
  const saved = f.tracker.capture()
  expect(saved.append('draft')).toBe(false)
  f.session.subagent.address.mode = 'continuable'
  f.tracker.dispose()
  expect(saved.append('draft')).toBe(false)
  expect(f.write).not.toHaveBeenCalled()
})
