import { useSyncExternalStore, type ComponentType } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { installSessionDraftIndicator } from '../src/client/SessionDraftIndicator.tsx'
import { en, type WebUIPluginsKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); localStorage.clear() })

function store<T>(initial: T) {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    count: () => listeners.size,
    set(next: T) {
      state = next
      listeners.forEach(fn => fn())
    },
  }
}

type Input = { draft: string; attachmentIds: string[] }
type RowProps = { sessionId: string; t(key: WebUIPluginsKey): string }
type DockProps = { sessionId: string; useInput(select: (value: Input) => boolean): boolean }

function fixture(withNavigation = false) {
  const inputs = new Map<string, ReturnType<typeof store<Input>>>()
  function input(id: string) {
    if (!inputs.has(id)) inputs.set(id, store<Input>({ draft: '', attachmentIds: [] }))
    return inputs.get(id)!
  }
  const list = store<{ phase: string; ids?: string[]; byId: Record<string, unknown> }>({ phase: 'ready', byId: {} })
  const projects = store({
    phase: 'ready', state: 'idle', archivedSessionIds: [] as string[],
    items: [{ workspaceId: 'studio', sessionIds: ['a', 'b', 'start'] }, { workspaceId: 'other', sessionIds: ['c'] }],
  })
  const openSession = vi.fn()
  const services = { workspaces: { list: projects }, uiWorkspace: { openSession } }
  const scope = vi.fn((id: string) => id)
  const retain = vi.fn()
  const mounted = new Map<string, ComponentType<never>>()
  const disposers: Array<() => void> = []
  const dispose = installSessionDraftIndicator({
    inject: withNavigation && ((_: unknown, mount: (scope: unknown) => void) => mount({
      ...services, sessions: { list, scope, retain }, provide() {},
      effect(fn: () => () => void) { disposers.push(fn()) },
    })) || undefined,
    get: (key: keyof typeof services) => services[key],
    sessions: { list, scope, retain },
    conversation: { input: { for: (id: string) => ({ state: input(id) }) } },
    slots: {
      inject: (_name: string, mount: () => () => void) => mount(),
      register: ({ name }: { name: string }, component: ComponentType<never>) => {
        mounted.set(name, component)
        return () => mounted.delete(name)
      },
    },
  } as unknown as Context)
  const stop = () => { dispose(); disposers.forEach(off => off()) }
  const Mark = mounted.get('sidebar.session.row.trailing') as ComponentType<RowProps>
  const Hint = mounted.get('sidebar.session.row.hover') as ComponentType<RowProps>
  const Dock = mounted.get('conversation.input.dock') as ComponentType<DockProps>
  const dock = render(<></>)
  const t = vi.fn((key: WebUIPluginsKey) => en[key])
  function visit(id: string, phase = 'ready') {
    const session = input(id)
    act(() => list.set({
      phase,
      ids: [...inputs.keys()],
      byId: Object.fromEntries([...inputs.keys()].map(key => [key, { id: key, title: 'Title ' + key, retainedBy: key === id ? { mainView: 1 } : { recent: 1 } }])),
    }))
    dock.rerender(<Dock sessionId={id} useInput={select =>
      useSyncExternalStore(session.subscribe, () => select(session.getSnapshot()))} />)
  }
  const edit = (id: string, draft: string, attachmentIds: string[] = []) => act(() => input(id).set({ draft, attachmentIds }))
  const Hero = mounted.get('conversation.hero.options') as ComponentType<RowProps>
  return { Mark, Hint, Hero, visit, edit, input, scope, retain, list, mounted, t, stop, dock, projects, openSession }
}

it.each(['workspaces', 'sessions'])('remembers the mounted conversation when the first %s list arrives late', owner => {
  const { projects, list, visit, Hero, t, stop, retain } = fixture(true)
  if (owner === 'workspaces') projects.set({ ...projects.getSnapshot(), phase: 'pending' })
  visit('a', owner === 'sessions' ? 'pending' : 'ready')
  act(() => {
    if (owner === 'workspaces') projects.set({ ...projects.getSnapshot(), phase: 'ready' })
    else list.set({ ...list.getSnapshot(), phase: 'ready' })
  })
  visit('start')
  render(<Hero sessionId="start" t={t} />)
  try {
    expect(screen.getByRole('button').title).toContain('Title a')
    expect(retain).not.toHaveBeenCalled()
  } finally { act(stop) }
})

it('drops a released draft marker when another window clears its saved text', () => {
  const { Mark, visit, edit, list, t, stop } = fixture(true)
  render(<Mark sessionId="a" t={t} />)
  visit('a')
  edit('a', 'saved text')
  visit('start')
  const snapshot = list.getSnapshot()
  act(() => list.set({ ...snapshot, byId: { ...snapshot.byId, a: { id: 'a', retainedBy: {} } } }))
  try {
    expect(screen.getByText(en.sessionDraft)).toBeTruthy()
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'dsh.conversation.a' })) })
    expect(screen.queryByText(en.sessionDraft)).toBeNull()
  } finally { act(stop) }
})

it('shows a quiet accessible draft only on a different row and keeps native row interaction', () => {
  const { Mark, Hint, visit, edit, t, input, scope, retain, stop } = fixture()
  const open = vi.fn()
  render(<><button onClick={open}><Mark sessionId="a" t={t} /></button>
    <Mark sessionId="b" t={t} /><Hint sessionId="a" t={t} /></>)
  visit('a')
  edit('a', '   ')
  expect(scope).not.toHaveBeenCalled()
  edit('a', 'private message')
  expect(input('a').count()).toBe(1)
  // Clearing and restoring within one React commit must not discard presence.
  act(() => {
    input('a').set({ draft: '', attachmentIds: [] })
    input('a').set({ draft: 'private message', attachmentIds: [] })
  })
  expect(screen.queryByText(en.sessionDraft)).toBeNull()
  visit('b')
  const mark = screen.getByRole('img', { name: en.sessionDraftHint })
  expect(mark.title).toBe(en.sessionDraftHint)
  expect(mark.textContent).toBe(en.sessionDraft)
  expect(mark.tabIndex).toBe(-1)
  expect(screen.getByText(en.sessionDraftHint)).toBeTruthy()
  expect(document.body.textContent).not.toContain('private message')
  fireEvent.click(mark)
  expect(open).toHaveBeenCalledOnce()
  edit('b', 'first')
  t.mockClear()
  for (const text of ['second', 'third', 'fourth']) edit('b', text)
  expect(t).not.toHaveBeenCalled()
  expect(scope.mock.calls).toEqual([['a'], ['a'], ['b']])
  expect(retain).not.toHaveBeenCalled()
  visit('a')
  expect(screen.queryByText(en.sessionDraftHint)).toBeNull()
  expect(screen.getAllByText(en.sessionDraft)).toHaveLength(1)
  edit('a', '')
  visit('b')
  expect(screen.queryByText(en.sessionDraft)).toBeNull()
  act(stop)
})

it('resumes the latest local unsent draft from an empty hero and rechecks ownership before opening', () => {
  const { Hero, visit, edit, t, projects, list, openSession, stop, retain } = fixture()
  visit('a')
  edit('a', 'private text')
  visit('b')
  edit('b', '', ['attachment-id'])
  visit('c')
  edit('c', 'another workspace')
  visit('start')
  const page = render(<Hero sessionId="start" t={t} />)
  const resume = () => screen.getByRole('button', { name: /Resume draft/ })
  expect(resume().title).toContain('Title b')
  expect(document.body.innerHTML).not.toMatch(/private text|attachment-id|another workspace|Title c/)
  const current = projects.getSnapshot()
  const catalog = list.getSnapshot()
  act(() => list.set({ ...catalog, byId: { ...catalog.byId, incoming: { id: 'incoming', retainedBy: { mainView: 1 } } } }))
  expect(screen.queryByRole('button')).toBeNull()
  act(() => list.set(catalog))
  act(() => projects.set({ ...current, state: 'loading' }))
  expect(screen.queryByRole('button')).toBeNull()
  act(() => projects.set({ ...current, items: [{ workspaceId: 'shared', sessionIds: ['b', 'start'] }] }))
  expect(screen.queryByRole('button')).toBeNull()
  act(() => projects.set(current))
  // Simulate a move that lands after the last paint and before its notification.
  current.items[1]!.sessionIds.push('b')
  fireEvent.click(resume())
  expect(openSession).not.toHaveBeenCalled()
  current.items[1]!.sessionIds.pop()
  fireEvent.click(resume())
  expect(openSession).toHaveBeenCalledExactlyOnceWith('b')
  expect(retain).not.toHaveBeenCalled()
  act(() => projects.set({ ...current, archivedSessionIds: ['b'] }))
  expect(resume().title).toContain('Title a')
  edit('start', 'typing')
  expect(screen.queryByRole('button')).toBeNull()
  edit('start', '')
  expect(resume().title).toContain('Title a')
  edit('a', '')
  expect(screen.queryByRole('button')).toBeNull()
  page.unmount()
  expect(projects.count()).toBe(0)
  act(stop)
})

it('chooses an older draft by title without exposing content or opening a moved session', () => {
  const { Hero, visit, edit, t, projects, openSession, retain, stop } = fixture()
  visit('a')
  edit('a', 'unsent message')
  visit('b')
  edit('b', '', ['file-id'])
  visit('start')
  render(<Hero sessionId="start" t={t} />)
  const picker = screen.getByRole('combobox', { name: en.chooseDraft })
  expect(picker.textContent).toMatch(/Title b.*Title a/)
  expect(picker.outerHTML).not.toMatch(/unsent message|file-id/)
  const option = screen.getByRole('option', { name: /Title a/ }) as HTMLOptionElement
  projects.getSnapshot().archivedSessionIds.push('a')
  fireEvent.change(picker, { target: { value: option.value } })
  expect(openSession).not.toHaveBeenCalled()
  projects.getSnapshot().archivedSessionIds.pop()
  fireEvent.change(picker, { target: { value: option.value } })
  expect(openSession).toHaveBeenCalledExactlyOnceWith('a')
  expect(retain).not.toHaveBeenCalled()
  edit('a', '')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.getByRole('button').title).toContain('Title b')
  act(stop)
})

it('tracks attachment-only drafts, a late send acknowledgement, removal and plugin cleanup', () => {
  const { Mark, visit, edit, input, list, mounted, dock, t, stop } = fixture()
  render(<Mark sessionId="a" t={t} />)
  visit('a')
  edit('a', '', ['private-attachment-id'])
  visit('b')
  expect(screen.getByText(en.sessionDraft)).toBeTruthy()
  expect(document.body.textContent).not.toContain('private-attachment-id')
  edit('a', '')
  expect(screen.queryByText(en.sessionDraft)).toBeNull()
  expect(input('a').count()).toBe(0)
  visit('a')
  edit('a', 'another draft')
  visit('b')
  act(() => list.set({ phase: 'ready', byId: { b: { retainedBy: { mainView: 1 } } } }))
  expect(screen.queryByText(en.sessionDraft)).toBeNull()
  expect(input('a').count()).toBe(0)
  edit('b', 'unsent')
  dock.unmount()
  act(stop)
  expect(mounted.size).toBe(0)
  expect(list.count()).toBe(0)
  expect(input('b').count()).toBe(0)
})

it('bounds observed drafts and drops the oldest listeners without opening other sessions', () => {
  const { Mark, visit, edit, input, t, retain, dock, stop } = fixture()
  render(<><Mark sessionId="0" t={t} /><Mark sessionId="64" t={t} /></>)
  for (let i = 0; i < 65; i++) {
    visit(String(i))
    edit(String(i), 'unsent')
  }
  visit('empty')
  expect(input('0').count()).toBe(0)
  expect(input('64').count()).toBe(1)
  expect(screen.getAllByText(en.sessionDraft)).toHaveLength(1)
  expect(retain).not.toHaveBeenCalled()
  dock.unmount()
  act(stop)
  expect(input('64').count()).toBe(0)
})
