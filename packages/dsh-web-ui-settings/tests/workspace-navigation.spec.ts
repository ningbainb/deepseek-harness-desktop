import { afterEach, expect, it, vi } from 'vitest'
import { workspaceNavigation } from '../src/client/workspace-navigation.ts'
import { deferred } from './deferred.ts'
import * as desktop from '@ningbainb/dsh-desktop-client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

function fixture() {
  const project = (id: string) => ({
    workspaceId: id, defaultEnvironmentId: 'env-' + id, title: 'Project ' + id,
    path: 'D:/work/' + id, sessionIds: [id, id + '-more'],
  })
  const items = [project('alpha'), project('beta')]
  const registry = { items, phase: 'ready', state: 'idle', archivedSessionIds: [] as string[] }
  const rows = items.flatMap(item => item.sessionIds.map(id => ({
    id, title: 'Session ' + id, origin: 'user', cwd: item.path, retainedBy: { mainView: 0 }, blank: false, updatedAt: 1234,
  })))
  const catalog = { ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])), phase: 'ready' }
  const drafts = new Map<string, { key: number }>()
  const scope = vi.fn()
  const openSession = vi.fn()
  const connectWorkspace = vi.fn()
  const services = {
    uiWorkspace: { openSession, connectWorkspace },
    workspaces: { list: { getSnapshot: () => registry } },
    sessions: { list: { getSnapshot: () => catalog }, scope },
  }
  const make = () => workspaceNavigation(services as never, drafts as never)
  const nav = make()
  function visit(id: string, window = nav) {
    for (const row of rows) row.retainedBy.mainView = Number(row.id === id)
    window.visit(id as never)
  }
  visit('alpha')
  return { scope, nav, visit, registry, items, catalog, drafts, openSession, connectWorkspace, make }
}

it('uses the project picker checkout rules and matches session titles before history indexing finishes', async () => {
  const f = fixture()
  const projects = f.nav.find('project work\\beta', '', false)
  expect(projects.map(row => row.title)).toEqual(['Project beta'])
  expect(f.nav.find('beta', 'alpha', false)).toEqual([])
  expect(f.nav.find('session beta-more', '', false).map(row => row.title)).toEqual(['Session beta-more'])
  expect(await projects[0]!.open()).toBe(true)
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('beta')
  expect(f.connectWorkspace).not.toHaveBeenCalled()
  f.items[1]!.path = 'D:/changed'
  expect(await projects[0]!.open()).toBe(false)
  expect(f.openSession).toHaveBeenCalledTimes(1)
})

it('lists draft presence across authorized projects with no text, payload copies or background session retains', async () => {
  const f = fixture()
  f.drafts.set('alpha', { key: 1 })
  f.drafts.set('beta', { key: 2 })
  localStorage.setItem('dsh.conversation.beta-more', JSON.stringify({ draft: { text: 'private fixture', references: [] } }))
  localStorage.setItem('dsh.conversation.alpha-more', JSON.stringify({ draft: '   ' }))
  localStorage.setItem('dsh.conversation.unknown', JSON.stringify({ draft: 'private fixture' }))
  const rows = f.nav.find('', '', true)
  expect(rows.map(row => row.title)).toEqual(['Session beta', 'Session alpha', 'Session beta-more'])
  expect(rows.every(row => row.kind === 'draft')).toBe(true)
  expect(JSON.stringify(rows)).not.toMatch(/private fixture|unknown/)
  expect(f.nav.find('private', '', true)).toEqual([])
  expect(f.nav.find('', 'alpha', true).map(row => row.title)).toEqual(['Session alpha'])
  expect(f.nav.find('project beta', '', true).length).toBe(2)
  expect(f.scope).not.toHaveBeenCalled()
  expect(await rows[0]!.open()).toBe(true)
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('beta')
  f.drafts.set('beta', { key: 3 })
  expect(await rows[0]!.open()).toBe(false)
  localStorage.removeItem('dsh.conversation.beta-more')
  expect(await rows[2]!.open()).toBe(false)
  expect(f.openSession).toHaveBeenCalledTimes(1)
})

it('restores the last viewed real conversation, not a background update or an empty composer, after reload', async () => {
  const f = fixture()
  f.visit('beta')
  f.catalog.byId['beta-more']!.blank = true
  f.visit('beta-more')
  f.catalog.byId.alpha!.updatedAt = Date.now()
  const reloaded = f.make()
  const result = reloaded.find('', '', false)[0]!
  expect(result.kind).toBe('restore')
  expect(result.title).toBe('Session beta')
  expect(await result.open()).toBe(true)
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('beta')
  expect(f.connectWorkspace).not.toHaveBeenCalled()
  expect(JSON.stringify(localStorage)).not.toMatch(/Session |Project |D:\/work/)
  f.visit('alpha')
  expect(await result.open()).toBe(false)
  expect(f.openSession).toHaveBeenCalledTimes(1)
})

it('preserves newer visits from a second window when switching in a window opened earlier', () => {
  const f = fixture()
  const second = f.make()
  f.visit('beta')
  f.visit('alpha-more', second)
  expect(f.make().find('', '', false)[0]?.id).toBe('beta')
})

it('declines a blank restore target if its last saved text disappeared after the result was rendered', async () => {
  const f = fixture()
  f.catalog.byId.beta!.blank = true
  localStorage.setItem('dsh.conversation.beta', JSON.stringify({ draft: 'draft' }))
  f.visit('beta')
  f.visit('alpha-more')
  const target = f.nav.find('', '', false)[0]!
  expect(target.id).toBe('beta')
  localStorage.removeItem('dsh.conversation.beta')
  expect(await target.open()).toBe(false)
  expect(f.openSession).not.toHaveBeenCalled()
  expect(f.nav.find('', '', false)[0]?.id).toBe('alpha')
})

it.each(['side', 'subagent'])('does not open a %s session returned by a late workspace connection', async origin => {
  const f = fixture()
  const pending = deferred<string>()
  f.items[1]!.sessionIds = []
  f.connectWorkspace.mockReturnValue(pending.promise)
  const opening = f.nav.find('project beta', '', false)[0]!.open()
  f.catalog.byId.beta!.origin = origin
  f.items[1]!.sessionIds = ['beta']
  pending.resolve('beta')
  expect(await opening).toBe(false)
  expect(f.openSession).not.toHaveBeenCalled()
})

it.each(['duplicate', 'archived', 'removed', 'environment', 'directory', 'subagent', 'side', 'pending', 'disposed'])(
  'rechecks session ownership and declines an invalid navigation (%s)', async condition => {
    const f = fixture()
    f.drafts.set('beta', { key: 1 })
    const entry = f.nav.find('', '', true)[0]!
    switch (condition) {
      case 'duplicate': f.items[0]!.sessionIds.push('beta'); break
      case 'archived': f.registry.archivedSessionIds.push('beta'); break
      case 'removed': f.catalog.ids = ['alpha']; break
      case 'environment': f.items[1]!.defaultEnvironmentId = 'env-moved'; break
      case 'directory': f.items[1]!.path = 'D:/other'; break
      case 'subagent': f.catalog.byId.beta!.origin = 'subagent'; break
      case 'side': f.catalog.byId.beta!.origin = 'side'; break
      case 'pending': f.catalog.phase = 'pending'; break
      case 'disposed': f.nav.dispose(); break
    }
    expect(await entry.open()).toBe(false)
    expect(f.openSession).not.toHaveBeenCalled()
  },
)

it('keeps one connection in flight and never steals focus if another project is selected', async () => {
  const f = fixture()
  f.items[1]!.sessionIds = []
  const pending = deferred<string>()
  f.connectWorkspace.mockReturnValue(pending.promise)
  const target = f.nav.find('project beta', '', false)[0]!
  const first = target.open()
  expect(await target.open()).toBe(false)
  f.visit('alpha-more')
  pending.resolve('beta')
  expect(await first).toBe(false)
  expect(f.connectWorkspace).toHaveBeenCalledOnce()
  expect(f.openSession).not.toHaveBeenCalled()
})

it('keeps live drafts and return navigation usable when local storage is disabled', () => {
  vi.stubGlobal('localStorage', { getItem() { throw new Error() }, setItem() { throw new Error() } })
  const f = fixture()
  f.drafts.set('alpha', { key: 1 })
  f.visit('beta')
  expect(f.nav.find('', '', true)).toHaveLength(1)
  expect(f.nav.find('', '', false)[0]?.title).toBe('Session alpha')
})

it('does not read editor documents for a title search or repeatedly parse them while filtering drafts', () => {
  const f = fixture()
  const project = f.items[1]!
  const count = 2500
  const title = 'Common topic'
  for (let i = 0; i < count; i++) {
    const id = 'long-' + i
    project.sessionIds.push(id)
    f.catalog.ids.push(id)
    f.catalog.byId[id] = { ...f.catalog.byId.beta!, id, title: title + ' ' + i }
  }
  localStorage.setItem('dsh.conversation.long-2499', JSON.stringify({ draft: 'editor content' }))
  const read = vi.spyOn(Storage.prototype, 'getItem')
  expect(f.nav.find('common topic 2499', '', false)[0]?.title).toBe('Common topic 2499')
  expect(read).not.toHaveBeenCalled()
  expect(f.nav.find('', 'beta', true)).toHaveLength(1)
  const reads = read.mock.calls.length
  expect(reads).toBeLessThanOrEqual(count + 2)
  expect(read.mock.calls.every(([name]) => name.startsWith('dsh.conversation.') && !name.includes('alpha'))).toBe(true)
  expect(f.nav.find('common', 'beta', true)).toHaveLength(1)
  expect(f.nav.find('unmatched', 'beta', true)).toHaveLength(0)
  expect(read).toHaveBeenCalledTimes(reads)
  expect(f.scope).not.toHaveBeenCalled()
})

it('does not expose ambiguous owners or unregistered sessions and never follows a new origin during selection', async () => {
  const f = fixture()
  f.items[1]!.workspaceId = 'shared'
  expect(f.nav.find('beta', '', false)).toEqual([])
  f.items[1]!.workspaceId = 'beta'
  const target = f.nav.find('session beta-more', '', false)[0]!
  f.items[0]!.workspaceId = 'replaced'
  expect(await target.open()).toBe(false)
  expect(f.openSession).not.toHaveBeenCalled()
})

it('falls back to the next valid visit after the latest workspace changes its environment', () => {
  const f = fixture()
  f.visit('beta')
  f.visit('alpha-more')
  f.items[1]!.defaultEnvironmentId = 'another-environment'
  expect(f.nav.find('', '', false)[0]?.id).toBe('alpha')
})

it('loads the existing Dock directory once and passes only a selected destination, never the typed query', async () => {
  const list = vi.spyOn(desktop, 'listDockDestinations').mockResolvedValue([
    { key: 'memory', title: '记忆', english: 'Memory', aliases: '本地记忆 复盘' },
    { key: 'task-board-tool', title: '任务看板', english: 'Task board', aliases: '自动化' },
  ])
  const open = vi.spyOn(desktop, 'openDesktopSurface').mockResolvedValue(true)
  const f = fixture()
  await Promise.all([f.nav.prepare(), f.nav.prepare()])
  expect(list).toHaveBeenCalledExactlyOnceWith()
  expect(f.nav.find('记忆', '', true)).toEqual([])
  expect(f.nav.find('记忆', 'alpha', false)).toEqual([])
  expect(f.nav.find('TASK board', '', false)[0]?.title).toBe('任务看板')
  expect(f.nav.find('本地 复盘', '', false)[0]?.kind).toBe('feature')
  expect(await f.nav.find('记忆', '', false)[0]!.open()).toBe(true)
  expect(open).toHaveBeenCalledExactlyOnceWith('extensions', { destination: 'memory' })
  expect(f.openSession).not.toHaveBeenCalled()
})
