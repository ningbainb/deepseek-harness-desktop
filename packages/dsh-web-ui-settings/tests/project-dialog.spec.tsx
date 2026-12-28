/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeProjectPath, ProjectDialog } from '../src/client/ProjectDialog.tsx'
import { visitKey } from '../src/client/project-list.ts'
import { installBrowserClose, installProjectDialog } from '../src/client/desktop-interactions.tsx'
import { deferred } from './deferred.ts'

afterEach(cleanup)
function session(id: string, updatedAt: number, options: { active?: boolean; blank?: boolean; origin?: string; cwd?: string; workingDirectory?: string } = {}) {
  return { id, updatedAt, blank: !!options.blank, retainedBy: { mainView: options.active ? 1 : 0 }, cwd: options.cwd, origin: options.origin,
    projectionValues: { workingDirectory: options.workingDirectory } }
}
function services(items: unknown[] = [], rows: ReturnType<typeof session>[] = [], archivedSessionIds: string[] = []) {
  const registry = { items, archivedSessionIds, phase: 'ready', state: 'idle' }
  const catalog = { byId: Object.fromEntries(rows.map(row => [row.id, row])), ids: rows.map(row => row.id), phase: 'ready' }
  const environments: { environmentId: string; resources: { path: string }[] }[] = []
  return {
    workspaces: {
      list: { getSnapshot: () => registry, subscribe: () => () => {} },
      environments: { getSnapshot: () => environments },
      create: vi.fn(async ({ path }: { path: string }) => {
        const created = { workspaceId: 'w', path }
        items.push(created)
        return created
      }),
      rename: vi.fn(async () => ({})),
    },
    uiWorkspace: { pickDirectory: vi.fn(async () => 'D:\\example'), connectWorkspace: vi.fn(async () => 'session'), openSession: vi.fn() },
    sessions: { list: { getSnapshot: () => catalog, subscribe: () => () => {} } },
  }
}

it('matches equivalent Windows folders without combining worktrees, drive-relative paths or case-sensitive roots', () => {
  expect(normalizeProjectPath('D:\\Work\\\\.\\repo\\temp\\..\\')).toBe(normalizeProjectPath('d:/work/repo'))
  expect(normalizeProjectPath('\\\\?\\D:\\Work\\repo')).toBe(normalizeProjectPath('D:/work/repo'))
  expect(normalizeProjectPath('\\\\?\\UNC\\server\\SHARE\\repo')).toBe(normalizeProjectPath('//Server/share//repo/'))
  expect(normalizeProjectPath('D:/')).not.toBe(normalizeProjectPath('D:'))
  expect(normalizeProjectPath('/work/Repo')).not.toBe(normalizeProjectPath('/work/repo'))
  expect(normalizeProjectPath('/work/a\\b')).not.toBe(normalizeProjectPath('/work/a/b'))
  expect(normalizeProjectPath('D:/repo.worktrees/fix')).not.toBe(normalizeProjectPath('D:/repo.worktrees/main'))
})

it('shows five current and recent projects, restores host order on demand, and searches beyond the short list', async () => {
  const items = Array.from({ length: 80 }, (_, i) => ({
    workspaceId: 'w' + i, title: 'Project ' + i, path: 'D:/work/tree-' + i, sessionIds: ['s' + i],
  }))
  const api = services(items, items.map((_, i) => session('s' + i, i + 1, { active: i === 3 })), ['s79'])
  const close = vi.fn()
  render(<ProjectDialog services={api as never} chooseExisting onClose={close} />)
  const list = within(screen.getByRole('region', { name: '已有项目' }))
  const visible = () => list.getAllByText(/^Project \d+$/).map(row => row.textContent)
  expect(visible()).toEqual(['Project 3', 'Project 78', 'Project 77', 'Project 76', 'Project 75'])
  const showAll = list.getByRole('button', { name: /全部项目.*80/ })
  expect(showAll.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(showAll)
  expect(visible()).toEqual(items.map(item => item.title))
  fireEvent.click(list.getByRole('button', { name: /只看最近/ }))
  expect(visible()).toHaveLength(5)
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'project work\\tree-20' } })
  expect(visible()).toEqual(['Project 20'])
  fireEvent.keyDown(search, { key: 'Enter' })
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('s20')
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(api.workspaces.create).not.toHaveBeenCalled()
})

it('collects inactive projects without moving folders, hiding live work, or changing the All list', async () => {
  const now = Date.now()
  const old = now - 31 * 86400_000
  const names = ['Quiet', 'Selected', 'Pinned', 'Waiting', 'Child', 'Running', 'Fresh', 'New', 'Unknown']
  const items = names.map(title => ({
    workspaceId: title, title, path: 'D:/work/' + title, sessionIds: [title],
    createdAt: title === 'Unknown' ? '' : new Date(title === 'New' ? now : old).toISOString(),
  }))
  const api = services(items, names.map(id => session(id, id === 'Unknown' ? 0 : id === 'Fresh' ? now : old, { active: id === 'Selected' })))
  Object.assign(api.workspaces.list.getSnapshot(), { pinnedSessionIds: ['Pinned'] })
  Object.assign(api.sessions.list.getSnapshot(), { projectionsBySession: { Child: { values: { subagentCatalog: [{ id: 'child' }] } } } })
  const statuses = new Map<string, unknown>([['Waiting', { pendingInteraction: {} }], ['child', { running: true }], ['Running', { running: true }]])
  const status = { getSnapshot: () => statuses, subscribe: () => () => {} }
  Object.assign(api, { get: (name: string) => name === 'uiSession:sessionStatus' ? status : undefined })
  Object.defineProperty(api, 'uiSession', { get: () => { throw new Error('uiSession was not injected') } })
  const close = vi.fn()
  render(<ProjectDialog services={api as never} chooseExisting onClose={close} />)
  const region = within(screen.getByRole('region', { name: '已有项目' }))
  fireEvent.click(region.getByRole('button', { name: /闲置项目.*1/ }))
  expect(region.getAllByText(/^D:\/work\//).map(row => row.textContent)).toEqual(['D:/work/Quiet'])
  fireEvent.click(region.getByRole('button', { name: /全部项目.*9/ }))
  expect(region.getAllByText(/^D:\/work\//).map(row => row.textContent)).toEqual(items.map(x => x.path))
  fireEvent.click(region.getByRole('button', { name: /闲置项目.*1/ }))
  fireEvent.click(region.getByText('Quiet'))
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('Quiet')
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(api.workspaces.create).not.toHaveBeenCalled()
  expect(api.workspaces.rename).not.toHaveBeenCalled()
})

it('never opens a stale selection after changing project groups', () => {
  const old = Date.now() - 32 * 86400_000
  const items = ['Old project', 'New project'].map(title => ({
    workspaceId: title, title, path: 'D:/work/' + title, sessionIds: [title],
  }))
  const api = services(items, [session('Old project', old), session('New project', Date.now())])
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('New project'))
  fireEvent.click(screen.getByRole('button', { name: /闲置项目.*1/ }))
  expect(screen.queryByText('New project')).toBeNull()
  expect(screen.queryByRole('button', { name: '打开已有项目' })).toBeNull()
  expect(api.uiWorkspace.openSession).not.toHaveBeenCalled()
})

it('removes a newly visited project from the open inactive list after another window uses it', () => {
  const old = Date.now() - 31 * 86400_000
  const items = ['Quiet', 'Reopened'].map(title => ({ workspaceId: title, title, path: 'D:/work/' + title, sessionIds: [title] }))
  const api = services(items, items.map(item => session(item.title, old)))
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /闲置项目.*2/ }))
  localStorage.setItem(visitKey, JSON.stringify([{ id: 'Reopened', owner: 'Reopened', at: Date.now() }]))
  try {
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: visitKey })) })
    expect(screen.queryByText('Reopened')).toBeNull()
    expect(screen.getByText('Quiet')).toBeTruthy()
  } finally { localStorage.removeItem(visitKey) }
})

it('protects an active session and child task while the status view is catching up', () => {
  const old = Date.now() - 31 * 86400_000
  const items = ['Working', 'Parent', 'Quiet'].map(title => ({
    workspaceId: title, title, path: 'D:/work/' + title, sessionIds: [title],
  }))
  const api = services(items, [...items.map(item => session(item.title, old)), session('child', old)])
  const catalog = api.sessions.list.getSnapshot()
  Object.assign(catalog.byId.Working!, { running: true })
  Object.assign(catalog.byId.child!, { running: true })
  Object.assign(catalog, { projectionsBySession: { Parent: { values: { subagentCatalog: [{ id: 'child' }] } } } })
  const statuses = new Map(['Working', 'child'].map(id => [id, { running: false }]))
  Object.assign(api, { get: () => ({ getSnapshot: () => statuses, subscribe: () => () => {} }) })
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /闲置项目/ }))
  expect(screen.getAllByText(/^D:\/work\//).map(row => row.textContent)).toEqual(['D:/work/Quiet'])
})

it('rejects a connection already owned by another workspace even if both folders have the same path', async () => {
  const items = [
    { workspaceId: 'own', title: 'Chosen', path: 'D:/repo', sessionIds: [] },
    { workspaceId: 'another', title: 'Other', path: 'D:/repo', sessionIds: ['session'] },
  ]
  const api = services(items, [session('session', Date.now(), { cwd: 'D:/repo' })])
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('Chosen'))
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await screen.findByText('项目已移动或移除，请重新选择。')
  expect(api.uiWorkspace.openSession).not.toHaveBeenCalled()
})

it('opens the unique search hit from the primary button without acting on an older hidden selection', async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ workspaceId: 'w' + i, title: 'Example ' + i, path: 'D:/ex-' + i }))
  const api = services(items)
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Example 1 D:/ }))
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'different' } })
  expect(screen.queryByRole('button', { name: '打开已有项目' })).toBeNull()
  fireEvent.change(search, { target: { value: 'ex-7' } })
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.connectWorkspace).toHaveBeenCalledExactlyOnceWith('w7'))
  expect(api.workspaces.rename).not.toHaveBeenCalled()
  expect(api.workspaces.create).not.toHaveBeenCalled()
})

it.each([false, true])('opens an active or recent conversation without manufacturing a blank (active %s)', async active => {
  const item = { workspaceId: 'w1', title: 'Project', path: 'D:/example', sessionIds: ['first', 'second', 'archived', 'sub'] }
  const api = services([item], [
    session('first', 1, { active }), session('second', 2), session('archived', 3), session('sub', 4, { origin: 'subagent' }),
  ], ['archived'])
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Project D:/ }))
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith(active ? 'first' : 'second'))
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(api.workspaces.rename).not.toHaveBeenCalled()
})

it('rechecks project membership before opening and delegates blank draft reuse to the SDK', async () => {
  const item = { workspaceId: 'w1', title: 'Same name', path: 'D:/trees/main', sessionIds: ['first'] }
  const items = [item, { workspaceId: 'w2', title: 'Same name', path: 'D:/trees/task', sessionIds: ['other'] }]
  const api = services(items, [session('first', 1), session('draft', 2, { blank: true, cwd: item.path }), session('other', 3)])
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  expect(screen.getAllByText('Same name')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: /trees\/main/ }))
  items[0] = { ...item, sessionIds: ['first', 'draft'] }
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.connectWorkspace).toHaveBeenCalledExactlyOnceWith('w1'))
  expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('session')
})

it.each([false, true])('never reopens a previous worktree or lets its blank crowd out the current conversation (blank %s)', async blank => {
  const item = { workspaceId: 'w1', title: 'Migrated', path: 'D:/trees/current', sessionIds: ['here', 'old'] }
  const api = services([item], [
    session('here', 1, { cwd: 'd:\\TREES\\current\\' }),
    session('old', 2, { blank, cwd: 'D:/trees/previous' }),
  ])
  render(<ProjectDialog services={api as never} chooseExisting language="en" onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Migrated D:/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Open existing project' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('here'))
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
})

function selectProject(rows: ReturnType<typeof session>[], initialFolder = 'D:/old') {
  const item = { workspaceId: 'p', defaultEnvironmentId: 'env', title: 'Project', path: 'D:/old', sessionIds: rows.map(row => row.id) }
  const api = services([item], rows)
  const main = { path: initialFolder }
  api.workspaces.environments.getSnapshot().push({ environmentId: 'env', resources: [main, { path: 'D:/other' }] })
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('Project'))
  return { main, ui: api.uiWorkspace, submit: () => fireEvent.click(screen.getByRole('button', { name: '打开已有项目' })) }
}

it('uses the current main folder before the workspace row catches up', () => {
  const { ui, submit } = selectProject([
    session('old', 2, { cwd: 'D:/old', active: true }), session('here', 1, { cwd: 'D:/new' }),
  ], 'D:/new')
  submit()
  expect(ui.openSession).toHaveBeenCalledExactlyOnceWith('here')
  expect(ui.connectWorkspace).not.toHaveBeenCalled()
})

it.each(['before', 'during'])('rejects a main folder change %s connection without a workspace row update', async timing => {
  const { main, ui, submit } = selectProject([])
  const pending = deferred<string>()
  ui.connectWorkspace.mockReturnValueOnce(pending.promise)
  if (timing === 'before') main.path = 'D:/new'
  submit()
  main.path = 'D:/new'
  pending.resolve('late')
  expect((await screen.findByRole('alert')).textContent).toContain('项目已移动或移除')
  expect(ui.openSession).not.toHaveBeenCalled()
  expect(ui.connectWorkspace).toHaveBeenCalledTimes(timing === 'before' ? 0 : 1)
})

it('skips a moved checkout and a blank the SDK cannot reuse instead of creating another blank', () => {
  const { ui, submit } = selectProject([
    session('here', 1, { cwd: 'D:/old' }),
    session('moved', 2, { cwd: 'D:/old', workingDirectory: 'D:/other', active: true }),
    session('draft', 3, { cwd: 'd:/OLD', blank: true }),
  ])
  submit()
  expect(ui.openSession).toHaveBeenCalledExactlyOnceWith('here')
  expect(ui.connectWorkspace).not.toHaveBeenCalled()
})

it('delegates an exact blank in the new environment to the SDK once', async () => {
  const { ui, submit } = selectProject([
    session('old', 2, { cwd: 'D:/old' }), session('draft', 1, { cwd: 'D:/new', blank: true }),
  ], 'D:/new')
  ui.connectWorkspace.mockResolvedValueOnce('draft')
  submit()
  await waitFor(() => expect(ui.openSession).toHaveBeenCalledExactlyOnceWith('draft'))
  expect(ui.connectWorkspace).toHaveBeenCalledExactlyOnceWith('p')
})

it('stays on the active draft rather than reconnecting to another blank in the same folder', async () => {
  const { ui, submit } = selectProject([
    session('other', 3, { blank: true, cwd: 'D:/old' }),
    session('active', 1, { blank: true, active: true, cwd: 'D:/old' }),
  ])
  ui.connectWorkspace.mockResolvedValueOnce('other')
  submit()
  await waitFor(() => expect(ui.openSession).toHaveBeenCalledOnce())
  expect(ui.openSession).toHaveBeenCalledWith('active')
  expect(ui.connectWorkspace).not.toHaveBeenCalled()
})

it('does not create a second blank while the first one still lacks its directory', async () => {
  const { ui, submit } = selectProject([session('placeholder', 1, { blank: true })])
  submit()
  expect((await screen.findByRole('alert')).textContent).toContain('项目列表暂不可用')
  expect(ui.connectWorkspace).not.toHaveBeenCalled()
  expect(ui.openSession).not.toHaveBeenCalled()
})

it.each([false, true])('keeps the only or active draft when Windows relists the same folder with another spelling (active %s)', active => {
  const { ui, submit } = selectProject([
    ...(active ? [session('history', 3, { cwd: 'D:/old' })] : []),
    session('draft', 1, { cwd: 'd:\\OLD', blank: true, active }),
  ])
  submit()
  expect(ui.openSession).toHaveBeenCalledExactlyOnceWith('draft')
  expect(ui.connectWorkspace).not.toHaveBeenCalled()
})

it('never opens a reconnected blank in a different projected working directory', async () => {
  const draft = session('draft', 1, { cwd: 'D:/old', blank: true })
  const { ui, submit } = selectProject([draft])
  const pending = deferred<string>()
  ui.connectWorkspace.mockReturnValueOnce(pending.promise)
  submit()
  draft.projectionValues.workingDirectory = 'D:/other'
  pending.resolve('draft')
  await screen.findByRole('alert')
  expect(ui.openSession).not.toHaveBeenCalled()
  expect(ui.connectWorkspace).toHaveBeenCalledExactlyOnceWith('p')
})

it('retains separate registrations of the same folder and obeys the selected workspace id', async () => {
  const items = [
    { workspaceId: 'w1', title: 'First', path: 'D:/shared', sessionIds: ['a'] },
    { workspaceId: 'w2', title: 'Second', path: 'D:/shared', sessionIds: ['b'] },
  ]
  const api = services(items, [session('a', 99), session('b', 1)])
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  expect(screen.getAllByText('D:/shared')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: /Second D:/ }))
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('b'))
  expect(api.workspaces.rename).not.toHaveBeenCalled()
})

it('does not navigate to another directory when the registered project moves during connection', async () => {
  const items = [{ workspaceId: 'w', title: 'Main', path: 'D:/trees/main', sessionIds: [] }]
  const api = services(items)
  const pending = deferred<string>()
  api.uiWorkspace.connectWorkspace.mockReturnValueOnce(pending.promise)
  const close = vi.fn()
  render(<ProjectDialog services={api as never} chooseExisting onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: /Main D:/ }))
  const submit = screen.getByRole('button', { name: '打开已有项目' })
  fireEvent.click(submit)
  fireEvent.click(submit)
  items[0] = { ...items[0]!, path: 'D:/trees/feature' }
  pending.resolve('late')
  await screen.findByRole('alert')
  expect(close).not.toHaveBeenCalled()
  expect(api.uiWorkspace.openSession).not.toHaveBeenCalled()
  expect(api.uiWorkspace.connectWorkspace).toHaveBeenCalledExactlyOnceWith('w')
})

it('never renames another directory on retry after a failed registration step', async () => {
  const items: unknown[] = []
  const api = services(items)
  api.workspaces.rename.mockRejectedValueOnce(new Error('offline'))
  render(<ProjectDialog services={api as never} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await waitFor(() => expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('example'))
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  await screen.findByRole('alert')
  items[0] = { workspaceId: 'w', path: 'D:/other-worktree', title: 'Other' }
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  expect(api.workspaces.rename).toHaveBeenCalledOnce()
  expect(api.workspaces.create).toHaveBeenCalledOnce()
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
})

it('does not create a workspace or blank while the host is still loading the catalog', async () => {
  const api = services()
  api.workspaces.list.getSnapshot().phase = 'pending'
  render(<ProjectDialog services={api as never} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await waitFor(() => expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('example'))
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  expect(api.workspaces.create).not.toHaveBeenCalled()
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it.each(['workspaces', 'sessions'] as const)('keeps the chosen folder until the first %s list arrives and admits one explicit create', async owner => {
  const api = services()
  const store = api[owner].list
  const ready = store.getSnapshot()
  let current = { ...ready, phase: 'pending' }
  let refresh!: () => void
  Object.assign(store, {
    getSnapshot: () => current,
    subscribe(listener: () => void) { refresh = listener; return () => {} },
  })
  const close = vi.fn()
  render(<ProjectDialog services={api as never} onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  const name = screen.getByLabelText('项目名称') as HTMLInputElement
  await waitFor(() => expect(name.value).toBe('example'))
  fireEvent.change(name, { target: { value: 'Keep this name' } })
  const submit = screen.getByRole('button', { name: '创建项目' }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('加载')
  fireEvent.submit(submit.form!)
  expect(api.workspaces.create).not.toHaveBeenCalled()
  act(() => { current = ready; refresh() })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(submit.disabled).toBe(false)
  expect(name.value).toBe('Keep this name')
  expect(api.workspaces.create).not.toHaveBeenCalled()
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  fireEvent.click(submit)
  fireEvent.click(submit)
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(api.workspaces.create).toHaveBeenCalledExactlyOnceWith({ path: 'D:\\example' })
  expect(api.workspaces.rename).toHaveBeenCalledExactlyOnceWith('w', 'Keep this name')
  expect(api.uiWorkspace.connectWorkspace).toHaveBeenCalledExactlyOnceWith('w')
  expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('session')
})

it('does not rename an already registered workspace resolved by the host through an alias', async () => {
  const known = { workspaceId: 'w', title: 'Keep my title', path: 'D:/real', sessionIds: ['first'] }
  const api = services([known], [session('first', 1)])
  api.workspaces.create.mockResolvedValueOnce(known)
  render(<ProjectDialog services={api as never} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await waitFor(() => expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('example'))
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalledOnce())
  expect(api.workspaces.rename).not.toHaveBeenCalled()
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(api.uiWorkspace.openSession).toHaveBeenCalledWith('first')
})

it('keeps a different worktree separate and opens only an exact normalized match from the folder picker', async () => {
  const api = services([
    { workspaceId: 'one', title: 'Project', path: 'D:/trees/main', sessionIds: ['main'] },
    { workspaceId: 'two', title: 'Project', path: 'D:/trees/task', sessionIds: ['task'] },
  ], [session('main', 99), session('task', 1)])
  api.uiWorkspace.pickDirectory.mockResolvedValueOnce('d:\\TREES\\.\\task\\')
  render(<ProjectDialog services={api as never} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  fireEvent.click(await screen.findByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('task'))
  expect(api.workspaces.create).not.toHaveBeenCalled()
  expect(api.workspaces.rename).not.toHaveBeenCalled()
})
it('opens one named project dialog from the native Add button and leaves browser clicks with the host', async () => {
  const api = services()
  const add = document.createElement('button')
  add.setAttribute('aria-label', '添加工作区')
  const hostClick = vi.fn()
  add.addEventListener('click', hostClick)
  document.body.append(add)
  const pickProjectDirectory = vi.fn(async () => undefined)
  const dispose = installProjectDialog(api as never)
  try {
    fireEvent.click(add)
    expect(hostClick).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    vi.stubGlobal('dshDesktop', { pickProjectDirectory })
    add.focus()
    fireEvent.click(add)
    const dialog = await screen.findByRole('dialog', { name: '创建项目' })
    expect(hostClick).toHaveBeenCalledTimes(1)
    expect(pickProjectDirectory).not.toHaveBeenCalled()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(add)
    expect(api.workspaces.create).not.toHaveBeenCalled()
    expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  } finally { dispose(); vi.unstubAllGlobals(); add.remove() }
})
it('chooses a folder, seeds its name, registers and enters a real workspace', async () => {
  const telemetry = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('dshDesktop', { recordFeatureEvent: telemetry })
  const api = services(), close = vi.fn()
  render(<ProjectDialog services={api as never} onClose={close} />)
  expect((screen.getByRole('button', { name: '创建项目' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await waitFor(() => expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('example'))
  fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '我的项目' } })
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(api.workspaces.create).toHaveBeenCalledWith({ path: 'D:\\example' })
  expect(api.workspaces.rename).toHaveBeenCalledWith('w', '我的项目')
  expect(api.uiWorkspace.openSession).toHaveBeenCalledWith('session')
  expect(telemetry.mock.calls).toEqual([
    [{ feature: 'project', outcome: 'started', detail: 'create' }],
    [{ feature: 'project', outcome: 'succeeded', detail: 'create' }],
  ])
  vi.unstubAllGlobals()
})
it('keeps an edited name and opens duplicate folders without renaming them', async () => {
  const api = services([{ workspaceId: 'existing', path: 'd:/example/', title: 'Existing' }])
  render(<ProjectDialog services={api as never} onClose={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: 'Custom' } })
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await screen.findByRole('button', { name: '打开已有项目' })
  expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('Custom')
  fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
  await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalled())
  expect(api.workspaces.create).not.toHaveBeenCalled(); expect(api.workspaces.rename).not.toHaveBeenCalled()
})
it('filters projects across path separators and opens a unique result with Enter without renaming', async () => {
  const api = services([{ workspaceId: 'one', path: 'D:\\客户\\Alpha', title: 'January' }, { workspaceId: 'two', path: 'D:/other', title: 'February' }])
  const close = vi.fn()
  render(<ProjectDialog services={api as never} chooseExisting onClose={close} />)
  const search = screen.getByRole('searchbox')
  expect(document.activeElement).toBe(search)
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toContain('January')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toContain('February')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(search)
  fireEvent.change(search, { target: { value: 'missing' } })
  expect(screen.getByText('没有匹配的项目')).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()
  fireEvent.change(search, { target: { value: 'jan 客户/alpha' } })
  expect(screen.queryByText('February')).toBeNull()
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: 'Enter' })
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(api.uiWorkspace.connectWorkspace).toHaveBeenCalledExactlyOnceWith('one')
  expect(api.workspaces.create).not.toHaveBeenCalled()
  expect(api.workspaces.rename).not.toHaveBeenCalled()
})

it('rejects a project moved after selection and keeps a custom new project name intact', async () => {
  const items = [{ workspaceId: 'x', path: 'D:/example', title: 'Existing' }]
  const api = services(items)
  render(<ProjectDialog services={api as never} chooseExisting onClose={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: 'Custom' } })
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  const submit = await screen.findByRole('button', { name: '打开已有项目' })
  items[0] = { workspaceId: 'x', path: 'D:/changed', title: 'Existing' }
  fireEvent.click(submit)
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('Custom')
  expect(api.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
  expect(api.workspaces.create).not.toHaveBeenCalled()
})

it('retains the registered workspace on a rename failure and safely retries', async () => {
  const api = services(), close = vi.fn()
  api.workspaces.rename.mockRejectedValueOnce(new Error('offline'))
  render(<ProjectDialog services={api as never} onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: /点击选择/ }))
  await waitFor(() => expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('example'))
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }))
  await waitFor(() => expect(close).toHaveBeenCalled())
  expect(api.workspaces.create).toHaveBeenCalledTimes(1)
})
it('delegates persistent browser close to the matching tab, including multiple browsers', async () => {
  document.body.innerHTML = '<div data-dsh-panel-host><div><div><div draggable="true"><button aria-label="关闭">one</button></div><div draggable="true"><button aria-label="关闭">two</button></div></div></div><div><div><div><div><input placeholder="输入网址，例如 example.com"></div></div></div><div><div><div><input placeholder="Enter a URL, e.g. example.com"></div></div></div></div></div>'
  const actions = [...document.querySelectorAll('button')].map(button => { const fn = vi.fn(); button.addEventListener('click', fn); return fn })
  const dispose = installBrowserClose(document)
  const buttons = screen.getAllByRole('button', { name: '关闭浏览器' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[1]!)
  expect(actions[0]).not.toHaveBeenCalled(); expect(actions[1]).toHaveBeenCalledTimes(1)
  dispose(); expect(document.querySelector('[data-dsh-browser-close]')).toBeNull()
  document.body.innerHTML = ''
})

it('routes the home workspace selector to the new dialog and retains existing project selection', async () => {
  const api = services([{ workspaceId: 'existing', path: 'D:/example', title: 'Existing' }])
  const pickFolder = vi.fn()
  Object.defineProperty(window, 'dshDesktop', { configurable: true, value: { pickProjectDirectory: pickFolder } })
  const trigger = document.createElement('button')
  trigger.setAttribute('aria-label', '选择工作区'); trigger.textContent = 'Existing'
  document.body.append(trigger)
  const dispose = installProjectDialog(api as never)
  try {
    fireEvent.click(trigger)
    await screen.findByRole('dialog', { name: '选择工作区' })
    fireEvent.click(screen.getByRole('button', { name: /Existing D:\/example/ }))
    fireEvent.click(screen.getByRole('button', { name: '打开已有项目' }))
    await waitFor(() => expect(api.uiWorkspace.openSession).toHaveBeenCalled())
    expect(api.workspaces.create).not.toHaveBeenCalled()
    expect(api.workspaces.rename).not.toHaveBeenCalled()
    expect(pickFolder).not.toHaveBeenCalled()
  } finally { dispose(); trigger.remove(); Reflect.deleteProperty(window, 'dshDesktop') }
})
