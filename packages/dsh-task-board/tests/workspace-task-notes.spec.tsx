// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { BoardController } from '../src/core/controller.ts'
import type { ExecutionService } from '../src/core/execution.ts'
import { createTask, type NewTaskInput, type TaskRecord } from '../src/core/tasks.ts'
import { type TaskStore } from '../src/core/store.ts'
import { TaskLedgerV3ConflictError } from '../src/core/store-v3.ts'
import { workspaceTaskNotes } from '../src/client/workspace-task-notes.ts'
import { TaskBoard } from '../src/client/board/TaskBoard.tsx'
import { TaskScope } from '../src/client/board/WhaleTask.tsx'
import { NewTaskModal } from '../src/client/board/NewTaskModal.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cleanup: Array<() => void> = []
const signal = new AbortController().signal

afterEach(async () => {
  await act(async () => { for (const dispose of cleanup.splice(0).reverse()) dispose() })
  delete document.documentElement.dataset.dshWhaleIslandReady
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function record(id: string, patch: Partial<TaskRecord> = {}): TaskRecord {
  return { ...createTask({ title: id, description: 'private', prompt: 'secret', pinnedWorkspace: 'a' }, 31, id), ...patch }
}

function fixture(rows: TaskRecord[] = []) {
  let saved = rows
  let now = 100
  let workspaceId = 'a'
  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
  const sessions = { subscribe, getSnapshot: () => ({
    phase: 'ready', ids: ['chat'], byId: { chat: { id: 'chat', retainedBy: { mainView: 1 } } },
  }) }
  const spaces = { subscribe, getSnapshot: () => ({
    phase: 'ready', items: [{ workspaceId, sessionIds: ['chat'] }], archivedSessionIds: [],
  }) }
  const save = vi.fn<TaskStore['save']>(tasks => { saved = [...tasks] })
  const load = vi.fn<TaskStore['load']>(() => saved)
  let external: (() => void) | undefined
  const run = vi.fn()
  const controller = new BoardController({
    workspaceTitle: id => id === 'a' ? 'Blue Bay' : 'Green Bay',
    store: { load, save, clear() {}, subscribeExternal(listener) {
      external = listener
      return () => { external = undefined }
    } }, now: () => ++now, uuid: () => 'task-' + now,
    sessions: { list: { getSnapshot: () => ({ current: 'chat' }), subscribe: () => () => {} }, open() {} },
    exec: { reconcile: () => undefined, run } as unknown as ExecutionService,
  })
  controller.start()
  type Args = Parameters<typeof workspaceTaskNotes>
  const anchor = { removed: false, subagent: false }
  const source = { list: sessions, binding: () => ({ session: { getSnapshot: () => anchor } }) }
  const notes = workspaceTaskNotes(controller, source as unknown as Args[1], spaces as unknown as Args[2])
  cleanup.push(() => { notes.dispose(); controller.dispose() })
  return {
    controller, notes, link: notes.connect()!, listeners, load, save, saved: () => saved, run, anchor,
    external: () => external!(),
    move(id: string) { workspaceId = id; for (const change of listeners) change() },
    async sync(next: TaskRecord[]) { saved = next; await controller.reloadSavedTasks() },
  }
}

async function newTaskForm(draft?: NewTaskInput) {
  const ctx = fixture()
  const form = document.body.appendChild(document.createElement('div'))
  const root = createRoot(form)
  cleanup.push(() => root.unmount())
  const close = vi.fn()
  await act(async () => {
    root.render(<TaskScope.Provider value={ctx.notes}>
      <NewTaskModal controller={ctx.controller} onClose={close} draft={draft} worktreeAvailable />
    </TaskScope.Provider>)
  })
  const title = form.querySelector<HTMLInputElement>('input[data-dialog-start]')!
  const enterTitle = () => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Check the bay')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const checkbox = () => form.querySelector<HTMLInputElement>('[data-dsh-current-workspace]')
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
  return { ...ctx, form, title, close, enterTitle, checkbox, submit }
}

it('links only on explicit choice, protects that edit, and offers the new todo without executing it', async () => {
  const { form, title, checkbox, close, enterTitle, submit, link, saved, run } = await newTaskForm()
  expect(document.activeElement).toBe(title)
  expect(checkbox()?.checked).toBe(false)
  expect(checkbox()?.closest('label')?.textContent).toContain('Blue Bay')
  await act(async () => checkbox()!.click())
  await act(async () => { title.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
  expect(close).not.toHaveBeenCalled()
  await act(async () => form.querySelector<HTMLButtonElement>('[role="alertdialog"] [data-dialog-start]')!.click())
  await enterTitle()
  await act(async () => submit.click())
  expect(saved()[0]).toMatchObject({ pinnedWorkspace: 'a', status: 'todo', executions: [] })
  expect((await link.list(signal)).map(row => row.title)).toEqual(['Check the bay'])
  expect(run).not.toHaveBeenCalled()
})

it('requires a new choice on switching workspaces and checks the session again on submission', async () => {
  const { form, checkbox, enterTitle, submit, move, anchor, save, saved } = await newTaskForm()
  await enterTitle()
  await act(async () => checkbox()!.click())
  await act(async () => move('b'))
  expect(checkbox()?.checked).toBe(false)
  expect(checkbox()?.closest('label')?.textContent).toContain('Green Bay')
  expect(submit.disabled).toBe(true)
  await act(async () => checkbox()!.click())
  anchor.removed = true
  await act(async () => submit.click())
  expect(save).not.toHaveBeenCalled()
  expect(checkbox()).toBeNull()
  await act(async () => form.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  await act(async () => submit.click())
  expect(saved()[0].pinnedWorkspace).toBeUndefined()
})

it('clears the choice for isolation and workflow modes and keeps ordinary creation unlinked', async () => {
  const { form, checkbox, enterTitle, submit, saved } = await newTaskForm()
  const mode = form.querySelector('select')!
  const switchMode = (value: string) => act(async () => {
    mode.value = value
    mode.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await enterTitle()
  await act(async () => checkbox()!.click())
  await switchMode('git-worktree')
  expect(checkbox()).toBeNull()
  await switchMode('shared-workspace')
  expect(checkbox()?.checked).toBe(false)
  await act(async () => checkbox()!.click())
  const workflow = form.querySelector('details')!
  const toggle = (open: boolean) => act(async () => {
    workflow.open = open
    workflow.dispatchEvent(new Event('toggle'))
  })
  await toggle(true)
  expect(checkbox()).toBeNull()
  await toggle(false)
  expect(checkbox()?.checked).toBe(false)
  await act(async () => submit.click())
  expect(saved()[0].pinnedWorkspace).toBeUndefined()
  expect(saved()[0].workflow).toBeUndefined()
})

it('does not retarget an existing draft', async () => {
  const { checkbox, submit, saved } = await newTaskForm({ title: 'Other bay', prompt: '', description: '', pinnedWorkspace: 'b' })
  expect(checkbox()).toBeNull()
  await act(async () => submit.click())
  expect(saved()[0].pinnedWorkspace).toBe('b')
})

it('projects only active task titles and scoped next steps and revokes stale workspace handles', async () => {
  const { notes, link, listeners, move, save } = fixture([
    record('A', { journal: [
      { text: 'next A', kind: 'next', workspaceId: 'a', at: 20 },
      { text: 'private', kind: 'decision', workspaceId: 'a', at: 21 },
      { text: 'next B', kind: 'next', workspaceId: 'b', at: 22 },
    ] }),
    record('B', { pinnedWorkspace: 'b' }), record('unbound', { pinnedWorkspace: undefined }),
    record('planned', { status: 'backlog' }), record('done', { status: 'done' }), record('failed', { status: 'failed' }),
    record('routine', { personalRoutineOwner: 'secret' }), record('running', { status: 'running' }),
  ])
  const changed = vi.fn()
  link.subscribe(changed)
  expect(notes.connect()).toBe(link)
  const list = await link.list(signal)
  expect(list).toEqual([
    { id: 'A', title: 'A', status: 'todo', updatedAt: 31 },
    { id: 'planned', title: 'planned', status: 'backlog', updatedAt: 31 },
    { id: 'running', title: 'running', status: 'running', updatedAt: 31 },
  ])
  expect(await link.next(list[0], signal)).toBe('next A')
  expect(await link.next(list[2], signal)).toBe('')
  expect(link.open('B')).toBe(false)
  await expect(link.append({ ...list[0], id: 'B' }, 'note', signal)).rejects.toMatchObject({ code: 'changed' })
  move('b')
  expect(changed).toHaveBeenCalledOnce()
  expect(notes.connect()?.workspaceId).toBe('b')
  expect(link.open('A')).toBe(false)
  await expect(link.list(signal)).rejects.toMatchObject({ code: 'changed' })
  await expect(link.create({ title: 'new', prompt: 'p' }, signal)).rejects.toMatchObject({ code: 'changed' })
  expect(save).not.toHaveBeenCalled()
  notes.dispose()
  expect(listeners.size).toBe(0)
  expect(notes.connect()).toBeUndefined()
  await expect(link.next(list[0], signal)).rejects.toMatchObject({ code: 'unavailable' })
})

it('reuses a signed preview only in its original workspace after switching away and back', async () => {
  const { notes, link, move, sync, save } = fixture([record('A')])
  const [task] = await link.list(signal)
  move('b')
  const second = notes.connect()!
  await sync([record('A', { pinnedWorkspace: 'b' })])
  await expect(second.current(task, signal)).rejects.toMatchObject({ code: 'changed' })
  await expect(second.append(task, 'must stay private', signal)).rejects.toMatchObject({ code: 'changed' })
  move('a')
  const back = notes.connect()!
  expect(back).not.toBe(link)
  await expect(back.current(task, signal)).rejects.toMatchObject({ code: 'changed' })
  await sync([record('A')])
  expect(await back.current(task, signal)).toBe(task)
  await sync([record('A', { updatedAt: 55 })])
  expect(await back.current(task, signal)).not.toBe(task)
  expect(save).not.toHaveBeenCalled()
})

it('invalidates a failed SSE read and coalesces on-demand retries without returning stale data or writing', async () => {
  const { controller, link, external, load, save, notes } = fixture([record('A')])
  const [task] = await link.list(signal)
  const changed = vi.fn()
  link.subscribe(changed)
  load.mockRejectedValueOnce(new Error('offline'))
  external()
  await controller.refreshForReview()
  expect(changed).toHaveBeenCalledOnce()
  expect(notes.canRead(controller.getSnapshot().tasks[0])).toBe(false)
  expect(load).toHaveBeenCalledTimes(2)
  load.mockRejectedValueOnce(new Error('still offline'))
  await expect(link.list(signal)).rejects.toMatchObject({ code: 'unavailable' })
  expect(load).toHaveBeenCalledTimes(3)
  expect(changed).toHaveBeenCalledOnce()
  load.mockResolvedValueOnce([record('A', { title: 'revised', updatedAt: 60 })])
  const [list, refreshed] = await Promise.all([link.list(signal), link.current(task, signal)])
  expect(load).toHaveBeenCalledTimes(4)
  expect(list[0].title).toBe('revised')
  expect(refreshed).toEqual(list[0])
  await expect(link.append(task, 'stale', signal)).rejects.toMatchObject({ code: 'changed' })
  expect(save).not.toHaveBeenCalled()
})

it('rechecks the workspace after a recovery GET, and never reloads over an uncommitted local draft', async () => {
  const { controller, link, external, load, save, move } = fixture([record('A')])
  const [task] = await link.list(signal)
  load.mockRejectedValueOnce(new Error('offline'))
  external()
  await controller.refreshForReview()
  load.mockResolvedValueOnce([record('A')])
  const attempted = link.append(task, 'blocked', signal)
  move('b')
  await expect(attempted).rejects.toMatchObject({ code: 'changed' })
  expect(save).not.toHaveBeenCalled()
  move('a')
  save.mockRejectedValueOnce(new Error('unsaved'))
  await expect(link.append(task, 'local draft', signal)).rejects.toMatchObject({ code: 'pending' })
  external()
  await expect(link.list(signal)).rejects.toMatchObject({ code: 'busy' })
  expect(load).toHaveBeenCalledTimes(3)
  expect(controller.getSnapshot().tasks[0].journal?.at(-1)?.text).toBe('local draft')
  expect(save).toHaveBeenCalledOnce()
})

it('preserves journal export review only for a literal opt-in and never adds an execution', async () => {
  const { link, saved, run } = fixture()
  const base = { title: 'Take notes', prompt: 'A next step' }
  await link.create({ ...base, hasJournalContext: true }, signal)
  await link.create({ ...base, hasJournalContext: false }, signal)
  await link.create({ ...base, hasJournalContext: 'true' as unknown as boolean }, signal)
  expect(saved().map(row => row.hasJournalContext)).toEqual([true, undefined, undefined])
  expect(run).not.toHaveBeenCalled()
})

it.each(['done', 'failed'] as const)('requires the latest reviewed card when a running task becomes %s', async status => {
  const { controller, notes, link, sync, saved, run, save } = fixture([record('A', { status: 'running' })])
  const [inFlight] = await link.list(signal)
  expect(Object.isFrozen(inFlight)).toBe(true)
  expect(await link.current(inFlight, signal)).toBe(inFlight)
  const finished = record('A', { status, updatedAt: 70, title: 'Revised', schedule: {
    enabled: false, cron: '0 9 * * *', nextRunAt: undefined, lastTriggeredAt: undefined,
  } })
  await sync([finished])
  expect(await link.list(signal)).toEqual([])
  expect(notes.canTake(finished)).toBe(false)
  await expect(link.next(inFlight, signal)).rejects.toMatchObject({ code: 'changed' })
  await expect(link.append(inFlight, 'stale', signal)).rejects.toMatchObject({ code: 'changed' })
  await expect(link.current({ ...inFlight }, signal)).rejects.toMatchObject({ code: 'changed' })
  const revised = await link.current(inFlight, signal)
  expect(revised).not.toBe(inFlight)
  expect(revised).toEqual({ id: 'A', title: 'Revised', status, updatedAt: 70 })
  const changed = { ...finished, journal: [{ kind: 'next' as const, at: 70, workspaceId: 'a', text: 'written elsewhere' }] }
  await sync([changed])
  await expect(link.append(revised, 'outdated', signal)).rejects.toMatchObject({ code: 'changed' })
  const latest = await link.current(revised, signal)
  expect(latest).not.toBe(revised)
  expect(latest).toEqual(revised)
  expect(await link.next(latest, signal)).toBe('written elsewhere')
  await sync([structuredClone(changed)])
  expect(await link.current(latest, signal)).toBe(latest)
  expect(save).not.toHaveBeenCalled()
  await link.append(latest, 'reviewed', signal)
  const [row] = saved()
  expect(row).toMatchObject({ status, schedule: finished.schedule, prompt: 'secret', executions: [] })
  expect(row.journal).toEqual([changed.journal[0], { at: expect.any(Number), kind: 'next', workspaceId: 'a', text: 'reviewed' }])
  expect(run).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledOnce()
  expect(link.open(latest.id)).toBe(true)
  expect(controller.getSnapshot().selectedTaskId).toBe('A')
  document.documentElement.dataset.dshWhaleIslandReady = 'true'
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  cleanup.push(() => root.unmount())
  await act(async () => { root.render(<TaskScope.Provider value={notes}><TaskBoard controller={controller} /></TaskScope.Provider>) })
  expect(container.querySelector('[data-dsh-whale-next] p')?.textContent).toBe('reviewed')
  expect(container.querySelector('[data-dsh-whale-companion-task]')).toBeNull()
})

it('does not follow a deleted, reassigned, private or recreated id into another task', async () => {
  const { link, sync, save } = fixture([record('A')])
  const [source] = await link.list(signal)
  for (const rows of [[], [record('A', { pinnedWorkspace: 'b' })], [record('A', { pinnedWorkspace: undefined })],
    [record('A', { personalRoutineOwner: 'private' })], [record('A', { createdAt: 39 })]]) {
    await sync(rows)
    await expect(link.current(source, signal)).rejects.toMatchObject({ code: 'changed' })
    await expect(link.append(source, 'old note', signal)).rejects.toMatchObject({ code: 'changed' })
  }
  expect(save).not.toHaveBeenCalled()
})

it('never uses a removed session or subagent as a workspace identity', async () => {
  const { notes, link, anchor } = fixture([record('A')])
  anchor.removed = true
  expect(notes.connect()).toBeUndefined()
  anchor.removed = false
  anchor.subagent = true
  await expect(link.list(signal)).rejects.toMatchObject({ code: 'changed' })
  expect(link.open('A')).toBe(false)
})

it('creates a one-time todo and appends an explicit next note without running or editing the prompt', async () => {
  const { link, controller, saved, run } = fixture()
  const task = await link.create({ title: 'Field notes', prompt: 'Catch 2' }, signal)
  expect(saved()[0]).toEqual({ id: task.id, title: task.title, description: '', prompt: 'Catch 2',
    status: 'todo', createdAt: 101, updatedAt: 101, executions: [], pinnedWorkspace: 'a' })
  await link.append(task, 'Follow the trail', signal)
  expect(saved()[0]).toMatchObject({ status: 'todo', prompt: 'Catch 2', executions: [],
    journal: [{ workspaceId: 'a', kind: 'next', text: 'Follow the trail' }] })
  expect(run).not.toHaveBeenCalled()
  const [fresh] = await link.list(signal)
  expect(await link.next(fresh, signal)).toBe('Follow the trail')
  await expect(link.append(task, 'duplicate', signal)).rejects.toMatchObject({ code: 'changed' })
  expect(link.open(task.id)).toBe(true)
  expect(controller.getSnapshot()).toMatchObject({ boardOpen: true, selectedTaskId: task.id })
})

it('rejects duplicates, oversized or aborted requests and never reports a conflicted local draft as saved', async () => {
  const { link, save, run, controller } = fixture([record('full', {
    journal: Array.from({ length: 32 }, (_, at) => ({ at, kind: 'next', text: String(at), workspaceId: 'a' })),
  })])
  const [full] = await link.list(signal)
  await expect(link.append(full, 'more', signal)).rejects.toMatchObject({ code: 'full' })
  await expect(link.append(full, 'a'.repeat(601), signal)).rejects.toMatchObject({ code: 'invalid' })
  const input = { title: 'A', prompt: 'Capture' }
  await expect(link.create(input, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new TaskLedgerV3ConflictError(undefined))
  const write = link.create(input, signal)
  await expect(link.create(input, signal)).rejects.toMatchObject({ code: 'busy' })
  await expect(write).rejects.toMatchObject({ code: 'pending' })
  expect(controller.getSnapshot().persistence).toBe('conflict')
  await expect(link.create(input, signal)).rejects.toMatchObject({ code: 'busy' })
  expect(save).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
})

it('launches from the native task footer only when the island accepts the id and no schedule edit is dirty', async () => {
  const { notes, controller } = fixture([record('A', {
    journal: [{ kind: 'next', at: 4, workspaceId: 'a', text: 'local' }, { kind: 'next', at: 7, workspaceId: 'b', text: 'secret B' }],
  })])
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  controller.openBoard()
  controller.openTask('A')
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  cleanup.push(() => root.unmount())
  await act(async () => { root.render(<TaskScope.Provider value={notes}><TaskBoard controller={controller} /></TaskScope.Provider>) })
  const action = () => container.querySelector<HTMLButtonElement>('[data-dsh-whale-companion-task]')
  expect(action()).toBeNull()
  await act(async () => { document.documentElement.dataset.dshWhaleIslandReady = 'true' })
  expect(action()?.textContent).toBe('带到鲸屿')
  expect(container.querySelector('[data-dsh-whale-next] p')?.textContent).toBe('local')
  expect(container.textContent).not.toContain('secret B')
  const cron = container.querySelector<HTMLInputElement>('input[placeholder="0 9 * * *"]')!
  const edit = async (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(cron, text)
    cron.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await edit('incomplete')
  expect(action()?.disabled).toBe(true)
  await edit('0 9 * * *')
  expect(action()?.disabled).toBe(false)
  await act(async () => action()!.click())
  expect(controller.getSnapshot().boardOpen).toBe(true)
  const accepted = vi.fn((event: Event) => { event.preventDefault() })
  window.addEventListener('dsh-whale-companion-task', accepted, { once: true })
  cleanup.push(() => window.removeEventListener('dsh-whale-companion-task', accepted))
  await act(async () => action()!.click())
  expect(accepted).toHaveBeenCalledOnce()
  expect((accepted.mock.calls[0][0] as CustomEvent).detail).toEqual({ taskId: 'A' })
  expect(controller.getSnapshot().boardOpen).toBe(false)
})
