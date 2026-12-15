/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { registerOfficeAppsIntegration } from '../src/client/settings-sdk-adapter.ts'
import { OfficeAppsComposerTrigger } from '../src/client/work-mode/OfficeAppsComposerBar.tsx'
import { officeAppsStore } from '../src/client/work-mode/office-apps-store.ts'
import { workModeEn, workModeZh, type WorkModeLocaleKey } from '../src/client/work-mode/locales.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanup()
  cleanups.splice(0).forEach(dispose => dispose())
  officeAppsStore.setExperienceMode('dev')
  officeAppsStore.seedSnapshot(undefined)
  localStorage.clear()
})

function fixture(target = 'blank') {
  const listeners = new Set<() => void>()
  const workspace = { phase: 'ready', state: 'idle', archivedSessionIds: [] as string[], items: [
    { workspaceId: 'first', sessionIds: ['other'] },
    { workspaceId: 'selected', sessionIds: ['source', 'blank'] },
  ] }
  const make = (id: string) => {
    const state = { sessionId: id, removed: false, running: false, blank: true, awaitingFirstTurn: false }
    const editor = { draft: '', attachmentIds: [] as string[], occurrences: [] as string[], focus: vi.fn(), submit: vi.fn() }
    return { id, retainedBy: { mainView: id === 'source' ? 1 : 0 }, state,
      binding: { sessionId: id, session: { getSnapshot: () => state }, ctx: editor }, editor }
  }
  const rows = { source: make('source'), blank: make('blank'), other: make('other') }
  const row = (id: string) => rows[id as keyof typeof rows]
  const select = (id: string) => {
    for (const entry of Object.values(rows)) entry.retainedBy.mainView = Number(entry.id === id)
    listeners.forEach(listener => listener())
  }
  const openSession = vi.fn(select)
  let beforeLoad: () => void = () => {}
  const openWorkspace = vi.fn(async (_id: string, prepare: (id: string) => void) => {
    await Promise.resolve()
    beforeLoad()
    // The SDK acquires the new mainView before the synchronous hook, releasing
    // the previous view only after successful draft preparation.
    row(target).retainedBy.mainView++
    try { prepare(target) } finally { row(target).retainedBy.mainView-- }
    select(target)
  })
  let locked = false
  const initialize = vi.fn((binding: ReturnType<typeof make>['binding'], options: { prompt: string; whenDraftExists: string }) => {
    const editor = binding.ctx
    if (locked) return 'blocked'
    if (options.whenDraftExists === 'keep' && (editor.draft || editor.attachmentIds.length)) return 'preserved'
    editor.draft = [editor.draft, options.prompt].filter(Boolean).join('\n')
    return 'applied'
  })
  const services: Record<string, unknown> = {
    sessions: {
      binding: (id: string) => row(id)?.binding,
      list: {
        getSnapshot: () => ({ phase: 'ready', ids: Object.keys(rows), byId: rows }),
        subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) },
      },
    },
    workspaces: { list: { getSnapshot: () => workspace } },
    uiWorkspace: { openWorkspace, openSession },
    conversation: { input: { for: (editor: unknown) => editor, requestDraftInitialization: initialize } },
  }
  type Props = Parameters<typeof OfficeAppsComposerTrigger>[0]
  let inject!: (session: string) => Props
  const context = {
    get: (name: string) => services[name],
    slots: {
      inject: (_name: string, mount: () => () => void) => mount(),
      register: (options: { inject: typeof inject }) => { inject = options.inject; return () => {} },
    },
    locale: {
      register: () => () => {},
      bind: () => (key: WorkModeLocaleKey) => workModeZh[key],
      getSnapshot: () => ({ active: 'zh' }),
    },
  }
  const dispose = registerOfficeAppsIntegration(context as never, {
    en: workModeEn, zh: workModeZh, OfficeAppsComposerTrigger, onOpenExtensions: vi.fn(),
  })
  cleanups.push(dispose)
  const renderChoice = () => {
    officeAppsStore.seedSnapshot({ catalogVersion: 'fixture', items: [], connectedCount: 0, workOfficePresetId: 'work-office' })
    officeAppsStore.setExperienceMode('office')
    render(<div>
      <div data-composer-card><OfficeAppsComposerTrigger {...inject(target)} /></div>
      <div data-composer-dock />
    </div>)
  }
  return { rows, workspace, select, inject, target: row(target), openWorkspace, openSession, initialize, listeners,
    run: (prompt = 'template') => inject('source').onRunPrompt(prompt),
    beforeLoad: (fn: () => void) => { beforeLoad = fn }, lock: () => { locked = true }, renderChoice }
}

it('uses the source workspace, preserves the original chat and only fills the new blank', async () => {
  const f = fixture()
  f.rows.source.editor.draft = 'unfinished'
  await f.run()
  expect(f.openWorkspace).toHaveBeenCalledExactlyOnceWith('selected', expect.any(Function), { agentPreset: 'work-office' })
  expect(f.rows.other.editor.draft).toBe('')
  expect(f.rows.source.editor.draft).toBe('unfinished')
  expect(f.target.editor.draft).toBe('template')
  expect(f.target.editor.submit).not.toHaveBeenCalled()
  f.renderChoice()
  expect(screen.getByRole('status').textContent).toBe(workModeZh.officeDraftFilled)
  fireEvent.click(screen.getByRole('button', { name: workModeZh.officeDraftBack }))
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith('source')
  expect(f.listeners.size).toBe(0)
})

it('asks inline before appending and keeps later edits, references and files', async () => {
  const f = fixture()
  Object.assign(f.target.editor, { draft: 'original', occurrences: ['chip'], attachmentIds: ['pdf'] })
  await f.run()
  expect(f.target.editor.draft).toBe('original')
  f.renderChoice()
  expect(screen.getByRole('status').textContent).toBe(workModeZh.officeDraftExisting)
  f.target.editor.draft = 'edited'
  fireEvent.click(screen.getByRole('button', { name: workModeZh.officeDraftAppend }))
  expect(f.target.editor).toMatchObject({ draft: 'edited\ntemplate', occurrences: ['chip'], attachmentIds: ['pdf'] })
  expect(f.initialize).toHaveBeenLastCalledWith(f.target.binding, { prompt: 'template', whenDraftExists: 'append' })
  expect(f.target.editor.submit).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: workModeZh.officeDraftAppend })).toBeNull()
})

it('routes the version comparison chip to the current workspace as an editable draft only', async () => {
  const f = fixture('source')
  Object.assign(f.target.editor, { draft: 'check dates', attachmentIds: ['old', 'new'] })
  f.renderChoice()
  fireEvent.click(screen.getByRole('button', { name: workModeZh.compareDocStarterChip }))
  const append = await screen.findByRole('button', { name: workModeZh.officeDraftAppend })
  expect(f.target.editor.draft).toBe('check dates')
  expect(f.openWorkspace).toHaveBeenCalledExactlyOnceWith('selected', expect.any(Function), { agentPreset: 'work-office' })
  fireEvent.click(append)
  expect(f.target.editor.draft).toBe('check dates\n' + workModeZh.compareDocStarterPrompt)
  expect(f.target.editor.draft).toContain('doc_read(path=新版, compareWith=旧版)')
  expect(workModeEn.compareDocStarterPrompt).toContain('doc_read(path=new, compareWith=old)')
  expect(f.target.editor.attachmentIds).toEqual(['old', 'new'])
  expect(f.target.editor.submit).not.toHaveBeenCalled()
})

it('returns to editing an attachment-only draft without changing or sending it', async () => {
  const f = fixture('source')
  f.target.editor.attachmentIds.push('file')
  await f.run()
  f.renderChoice()
  expect(screen.queryByRole('button', { name: workModeZh.officeDraftBack })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: workModeZh.officeDraftEdit }))
  expect(f.target.editor.focus).toHaveBeenCalledOnce()
  expect(f.target.editor.draft).toBe('')
  expect(f.target.editor.attachmentIds).toEqual(['file'])
  expect(f.target.editor.submit).not.toHaveBeenCalled()
  expect(f.listeners.size).toBe(0)
})

it.each(['navigation', 'archive', 'moved', 'replacement', 'ambiguous'])('refuses stale draft routing after %s', async reason => {
  const f = fixture()
  f.beforeLoad(() => {
    if (reason === 'navigation') f.select('other')
    if (reason === 'archive') f.workspace.archivedSessionIds.push('blank')
    if (reason === 'moved') f.workspace.items[0].sessionIds.push('blank')
    if (reason === 'replacement') f.rows.source.binding = { ...f.rows.source.binding }
    if (reason === 'ambiguous') f.workspace.items[0].sessionIds.push('source')
  })
  await f.run()
  expect(f.initialize).not.toHaveBeenCalled()
  expect(f.target.retainedBy.mainView).toBe(0)
  expect(f.openSession).not.toHaveBeenCalled()
})

it('discards a queued template on dismiss or navigation, including stale button callbacks', async () => {
  const f = fixture('source')
  f.target.editor.draft = 'mine'
  await f.run()
  const first = f.inject('source').draftFeedback?.getSnapshot()
  expect(first?.append).toBeTypeOf('function')
  first?.dismiss()
  await f.run('another')
  const second = f.inject('source').draftFeedback?.getSnapshot()
  first?.append?.()
  expect(second?.append).toBeTypeOf('function')
  expect(f.inject('source').draftFeedback?.getSnapshot()).toBe(second)
  f.select('other')
  f.select('source')
  second?.append?.()
  expect(f.target.editor.draft).toBe('mine')
  expect(f.listeners.size).toBe(0)
})

it('drops the pending choice and cancels an in-flight template when leaving office mode', async () => {
  const f = fixture('source')
  f.target.editor.draft = 'local'
  await f.run()
  f.renderChoice()
  expect(f.listeners.size).toBe(1)
  act(() => officeAppsStore.setExperienceMode('dev'))
  expect(f.listeners.size).toBe(0)
  act(() => officeAppsStore.setExperienceMode('office'))
  expect(screen.queryByRole('button', { name: workModeZh.officeDraftAppend })).toBeNull()
  const pending = f.run('late')
  act(() => officeAppsStore.setExperienceMode('dev'))
  await pending
  expect(f.initialize).toHaveBeenCalledOnce()
  expect(f.target.editor.draft).toBe('local')
  expect(f.listeners.size).toBe(0)
})

it('never reopens an archived source and leaves the destination editable', async () => {
  const f = fixture()
  await f.run()
  f.workspace.archivedSessionIds.push('source')
  const feedback = f.inject('blank').draftFeedback!
  const notice = feedback.getSnapshot()
  expect(notice?.back).toBeTypeOf('function')
  notice?.back?.()
  expect(f.openSession).not.toHaveBeenCalled()
  expect(f.target.editor.draft).toBe('template')
  expect(feedback.getSnapshot()?.kind).toBe('unavailable')
  expect(feedback.getSnapshot()?.back).toBeUndefined()
})

it('retires the filled notice on the first turn and ignores cancelled SDK navigation', async () => {
  const f = fixture()
  f.openWorkspace.mockImplementationOnce(async () => {})
  await f.run()
  expect(f.initialize).not.toHaveBeenCalled()
  expect(f.listeners.size).toBe(0)
  await f.run()
  expect(f.listeners.size).toBe(1)
  f.target.state.running = true
  f.select('blank')
  expect(f.listeners.size).toBe(0)
  expect(f.inject('blank').draftFeedback?.getSnapshot()).toBeUndefined()
})

it('lets the latest click win and never opens a locked draft', async () => {
  const f = fixture()
  await Promise.all([f.run('first'), f.run('latest')])
  expect(f.initialize).toHaveBeenCalledOnce()
  expect(f.target.editor.draft).toBe('latest')
  const locked = fixture()
  locked.lock()
  await locked.run()
  expect(locked.rows.source.retainedBy.mainView).toBe(1)
  expect(locked.inject('source').draftFeedback?.getSnapshot()?.kind).toBe('busy')
  expect(locked.target.editor.draft).toBe('')
})
