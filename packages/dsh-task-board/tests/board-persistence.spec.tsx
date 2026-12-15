// @vitest-environment jsdom
import { act } from 'react'
import { createHash, webcrypto } from 'node:crypto'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { BoardController } from '../src/core/controller.ts'
import { collectEvidence } from '../src/core/evidence.ts'
import type { ExecutionEvent, ExecutionService } from '../src/core/execution.ts'
import type { TaskStore } from '../src/core/store.ts'
import { createLedgerDocumentV3, type TaskLedgerDocumentV3 } from '../src/core/store-v3.ts'
import { createTask, settleExecution, startExecution, type TaskRecord } from '../src/core/tasks.ts'
import { TaskBoard } from '../src/client/board/TaskBoard.tsx'
import { TaskReviewSettings } from '../src/client/board/TaskReviewSettings.tsx'
import { RemoteTaskStoreV3 } from '../src/client/v3-host-store.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let controller: BoardController | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  controller?.dispose()
  root = undefined
  controller = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mount(initialTask?: TaskRecord) {
  const task = initialTask ?? { ...createTask({ title: 'Scheduled task', description: '', prompt: '' }, 1, 'task-a'), schedule: { cron: '0 9 * * *', enabled: true, nextRunAt: Date.now() + 60_000, lastTriggeredAt: undefined } }
  let saved: TaskRecord[] = [task]
  const store: TaskStore = { load: () => structuredClone(saved), save: vi.fn(async tasks => { saved = structuredClone(tasks) as TaskRecord[] }), clear: () => {} }
  controller = new BoardController({ store, exec: { reconcile: () => undefined } as unknown as ExecutionService, sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open: () => {} } })
  controller.start()
  controller.openTask(task.id)
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(<TaskBoard controller={controller!} />) })
  return { store, saved: () => saved, container }
}

it('scopes board cards without blocking explicit navigation or carrying a delete confirmation to another task', async () => {
  document.documentElement.lang = 'en'
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  const task = (title: string, pinnedWorkspace?: string) => createTask({ title, pinnedWorkspace, description: '', prompt: '' }, 1, title)
  const a = task('Invoices', 'finance')
  const b = task('Leads', 'sales')
  const { container, store } = await mount(a)
  store.load = () => [a, b, task('Unassigned')]
  await act(async () => {
    await controller!.reloadSavedTasks()
    controller!.openBoard()
    window.dispatchEvent(new Event('dsh:task-board:home'))
  })
  const cards = () => [...container.querySelectorAll('button[data-status]')].map(card => card.getAttribute('title'))
  const select = container.querySelector<HTMLSelectElement>('[data-dsh-work-home] select')!
  await act(async () => { select.value = 'finance'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(cards()).toEqual(['Invoices'])
  await act(async () => { controller!.openTask(a.id) })
  await act(async () => { [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === 'Delete')!.click() })
  expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('Invoices')
  await act(async () => { controller!.closeBoard() })
  await act(async () => { controller!.openBoard(); controller!.openTask(b.id) })
  expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe('Leads')
  expect(container.querySelector('[role="alertdialog"]')).toBeNull()
  expect(cards()).toEqual(['Invoices'])
  await act(async () => { controller!.closeTask(); container.querySelector<HTMLButtonElement>('[data-dsh-work-toggle]')!.click() })
  expect(cards()).toEqual(['Invoices', 'Leads', 'Unassigned'])
  expect(store.save).not.toHaveBeenCalled()
})

it('retains a note during session creation without exposing it in a different workspace', async () => {
  const task: TaskRecord = { ...createTask({ title: 'Invoices', description: '', prompt: 'Check' }, 1, 'a'),
    status: 'done', executions: [{ id: 'e1', sessionId: 's1', workspaceId: 'work', startedAt: 1, endedAt: 2,
      result: 'succeeded', error: undefined }] }
  const { container, store } = await mount(task)
  await act(async () => { controller!.openBoard(); window.dispatchEvent(new Event('dsh:task-board:home')) })
  const note = () => container.querySelector<HTMLInputElement>('[data-dsh-work-journal] input')!
  const template = () => container.querySelector<HTMLTextAreaElement>('[data-dsh-work-templates] textarea')!
  const refresh = async (row: TaskRecord) => {
    store.load = () => [row]
    await act(async () => { await controller!.reloadSavedTasks() })
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note(), 'unsaved invoice')
    note().dispatchEvent(new Event('input', { bubbles: true }))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(template(), 'unfinished template')
    template().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const { task: pending, execution } = startExecution(task, 3, 'e2')
  await refresh(pending)
  expect(note().value).toBe('unsaved invoice')
  await refresh({ ...pending, executions: [...task.executions, { ...execution, sessionId: 's2', workspaceId: 'other' }] })
  expect(note().value).toBe('')
  expect(template().value).toBe('')
  await refresh(task)
  expect(note().value).toBe('unsaved invoice')
  expect(template().value).toBe('unfinished template')
  expect(store.save).not.toHaveBeenCalled()
})

it('keeps the next note while editing and refuses to replace a handoff changed during editing', async () => {
  document.documentElement.lang = 'en'
  const row = { kind: 'decision' as const, at: 42, text: 'Call on Friday', workspaceId: 'work' }
  const task = { ...createTask({ title: 'Plan', description: '', prompt: '', pinnedWorkspace: 'work' }, 1, 'plan'), journal: [row] }
  const { container, store, saved } = await mount(task)
  await act(async () => { controller!.openBoard(); window.dispatchEvent(new Event('dsh:task-board:home')) })
  const journal = container.querySelector<HTMLElement>('[data-dsh-work-journal]')!
  const field = journal.querySelector('input')!
  const edit = () => [...journal.querySelectorAll('button')].find(button => button.textContent === 'Edit')!
  const fill = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await fill('Prepare outline')
  await act(async () => { edit().click() })
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe(row.text)
  await fill('Call on Tuesday')
  await act(async () => { await controller!.reloadSavedTasks() })
  await act(async () => { journal.querySelector('form')!.requestSubmit() })
  expect(saved()[0]!.journal).toEqual([{ ...row, text: 'Call on Tuesday' }])
  expect(field.value).toBe('Prepare outline')
  await act(async () => { edit().click() })
  await fill('Call on Monday')
  store.load = () => [{ ...task, journal: [{ ...row, text: 'Completed elsewhere' }] }]
  await act(async () => { await controller!.reloadSavedTasks() })
  expect(journal.querySelector('[role="alert"]')?.textContent).toContain('original note changed')
  expect(journal.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true)
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(field.value).toBe('Prepare outline')
  expect(journal.textContent).toContain('Completed elsewhere')
  expect(store.save).toHaveBeenCalledTimes(1)
})

it('only arms the reviewed workspace after explicit confirmation and a fresh consent check', async () => {
  vi.stubGlobal('crypto', webcrypto)
  document.documentElement.lang = 'en'
  const prompt = 'Check overdue invoices'
  const { container, saved } = await mount({
    ...createTask({ title: 'Accounts', description: '', prompt }, 1, 'task-a'),
    status: 'done',
    executions: [{ id: 'last', sessionId: 'session', workspaceId: 'finance', startedAt: 1, endedAt: 2,
      result: 'succeeded', error: undefined, promptDigest: createHash('sha256').update(prompt).digest('hex') }],
    journal: [{ at: 3, kind: 'decision', workspaceId: 'previous', text: 'Previous scope' },
      { at: 4, kind: 'reference', workspaceId: 'finance', text: 'Current scope' }],
  })
  vi.spyOn(controller!, 'hasReviewService').mockReturnValue(true)
  let mode = 'active'
  const opportunities = vi.fn(() => Response.json({ mode, revision: 1, accepted: 4, needsWork: 0,
    rhythms: [{ taskId: 'task-a', days: 4, hour: 9, minute: 10, weekday: 1, cadence: 'weekdays' }] }))
  vi.stubGlobal('fetch', async (path: string) => path.includes('opportunities=1') ? opportunities() : new Response(null, { status: 404 }))
  const home = () => container.querySelector<HTMLElement>('[data-dsh-work-home]')!
  const click = async (selector: string) => act(async () => { home().querySelector<HTMLButtonElement>(selector)!.click() })
  await act(async () => { controller!.openBoard(); window.dispatchEvent(new Event('dsh:task-board:home')) })
  expect(home().querySelector('[data-dsh-work-journal] details')?.textContent).toContain('Previous scope')
  await click('[data-dsh-work-journal] > div > button')
  const draft = container.querySelector<HTMLFormElement>('form[role="dialog"]')!
  const body = [...draft.querySelectorAll('textarea')].map(el => el.value).join(' ')
  expect(body).toContain('Current scope')
  expect(body).not.toContain('Previous scope')
  await act(async () => { draft.querySelector<HTMLButtonElement>('button:has(+ button[type="submit"])')!.click() })
  await click('[data-dsh-work-rhythm] button')
  expect(saved()[0].schedule).toBeUndefined()
  mode = 'paused'
  await click('[data-dsh-work-rhythm] div:last-child button')
  expect(home().querySelector('[role="alert"]')).not.toBeNull()
  expect(saved()[0].schedule).toBeUndefined()
  mode = 'active'
  await act(async () => { window.dispatchEvent(new Event('dsh:task-board:review-changed')) })
  await click('[data-dsh-work-rhythm] button[aria-expanded="false"]')
  await act(async () => {
    home().querySelector<HTMLButtonElement>('[data-dsh-work-rhythm] div:last-child button')!.click()
    await vi.waitFor(() => expect(saved()[0].schedule?.enabled).toBe(true))
  })
  expect(saved()[0]).toMatchObject({ pinnedWorkspace: 'finance', schedule: { cron: '10 9 * * 1-5', enabled: true } })
  expect(home().querySelector('[data-dsh-work-rhythm]')).toBeNull()
})

it('locates mixed-width task terms without executing, returns to search and focuses the matching journal draft', async () => {
  const a = createTask({ title: 'Q4 report', description: 'August', prompt: '', pinnedWorkspace: 'finance' }, 1, 'a')
  const b = createTask({ title: 'Q4 budget', description: 'June', prompt: '', pinnedWorkspace: 'sales' }, 2, 'b')
  const { container, store } = await mount(a)
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  store.load = () => [a, b]
  await act(async () => { await controller!.reloadSavedTasks(); controller!.closeTask(); controller!.openBoard() })
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const input = async (field: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const press = async (key: string, isComposing = false) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, isComposing }))
  })
  search.focus()
  await input(search, 'Ｑ４')
  await press('Enter')
  expect(document.activeElement).toBe(container.querySelector('button[data-status]'))
  await press('Escape')
  expect(document.activeElement).toBe(search)
  await input(search, 'august Ｑ４')
  await press('Enter', true)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  await press('Enter')
  expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe(a.title)
  const handoff = async () => act(async () => { container.querySelector<HTMLButtonElement>('[data-dsh-task-handoff]')!.click() })
  await handoff()
  const note = () => container.querySelector<HTMLInputElement>('[data-dsh-work-journal] input')!
  expect(document.activeElement).toBe(note())
  expect(note().closest('[data-dsh-work-journal]')?.getAttribute('data-dsh-work-journal')).toBe(a.id)
  await input(note(), 'rough draft')
  await act(async () => { controller!.openTask(b.id) })
  await handoff()
  expect(note().value).toBe('')
  await act(async () => { controller!.openTask(a.id) })
  await handoff()
  expect(note().value).toBe('rough draft')
  expect(search.value).toBe('august Ｑ４')
  expect(store.save).not.toHaveBeenCalled()
})

it('navigates note-only results from search and restores the selected draft per project', async () => {
  const task = (id: string, project: string, at: number) => ({
    ...createTask({ title: id, description: '', prompt: '', pinnedWorkspace: project }, at, id),
    journal: [{ kind: 'next' as const, text: 'handoff ' + id, at, workspaceId: project }],
  })
  const first = task('first', 'sales', 1)
  const recent = task('recent', 'sales', 2)
  const other = task('other', 'finance', 3)
  const { container, store } = await mount(first)
  store.load = () => [first, recent, other]
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  await act(async () => {
    await controller!.reloadSavedTasks()
    controller!.openBoard()
    window.dispatchEvent(new Event('dsh:task-board:home'))
  })
  const project = container.querySelector<HTMLSelectElement>('[data-dsh-work-home] select')!
  const change = (value: string) => act(async () => {
    project.value = value
    project.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const field = () => container.querySelector<HTMLInputElement>('[data-dsh-work-journal] input')!
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const fill = (input: HTMLInputElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const key = (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
  })
  await change('sales')
  search.focus()
  await fill(search, 'handoff')
  expect(container.querySelector('button[data-status]')).toBeNull()
  await key('ArrowUp')
  expect(document.activeElement?.textContent).toContain('handoff recent')
  await key('ArrowDown')
  expect(document.activeElement?.textContent).toContain('handoff first')
  await key('Escape')
  expect(document.activeElement).toBe(search)
  await fill(search, 'handoff first')
  await key('Enter')
  expect(document.activeElement?.textContent).toContain('handoff first')
  expect(search.value).toBe('')
  await fill(field(), 'sales draft')
  await change('finance')
  expect(field().value).toBe('')
  await change('sales')
  expect(field().value).toBe('sales draft')
  expect(store.save).not.toHaveBeenCalled()
})

it('reuses normalized task text across queries and invalidates replaced records', async () => {
  const records = Array.from({ length: 160 }, (_, index) => createTask({
    title: 'Alpha item ' + index, description: 'Budget report', prompt: '',
  }, index + 1, 'item-' + index))
  const { container, store } = await mount(records[0])
  store.load = () => records
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, pendingApprovals: [] }))
  await act(async () => {
    await controller!.reloadSavedTasks()
    controller!.openBoard()
    controller!.closeTask()
  })
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const fill = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await fill('alpha bud')
  expect(container.querySelectorAll('button[data-status]')).toHaveLength(records.length)
  const normalize = vi.spyOn(String.prototype, 'normalize')
  await fill('alpha budget')
  expect(normalize.mock.calls.length).toBeLessThan(10)
  normalize.mockRestore()
  store.load = () => [{ ...records[0]!, description: 'Replaced' }, ...records.slice(1)]
  await act(async () => { await controller!.reloadSavedTasks() })
  expect(container.querySelectorAll('button[data-status]')).toHaveLength(records.length - 1)
})

it('links approvals only to existing tasks and returns focus without making a decision', async () => {
  const { container } = await mount()
  const requests = vi.fn(async (_url: string) => Response.json({ ok: true, pendingApprovals: ['gone', 'task-a'].map(id => ({
    workflowId: 'task:' + id, approvalId: 'nonce-' + id, title: 'Review ' + id, at: 1,
  })) }))
  vi.stubGlobal('fetch', requests)
  await act(async () => { controller!.closeTask(); controller!.openBoard() })
  const links = container.querySelectorAll<HTMLButtonElement>('[data-dsh-approval-task]')
  expect(links).toHaveLength(1)
  links[0].focus()
  await act(async () => { links[0].click() })
  expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe('Scheduled task')
  await act(async () => { controller!.closeTask() })
  expect(document.activeElement).toBe(links[0])
  expect(requests.mock.calls.flat().join(' ')).not.toContain('/approve')
})

it('focuses the refreshed approval from the inbox and reports an expired target without deciding it', async () => {
  const { container } = await mount()
  let ids = ['a', 'b']
  const requests = vi.fn(async (_url: string) => Response.json({ ok: true, pendingApprovals: ids.map(id => ({
    workflowId: 'task:' + id, approvalId: 'nonce-' + id, title: 'Review ' + id, at: 1,
  })) }))
  vi.stubGlobal('fetch', requests)
  const open = () => window.dispatchEvent(new CustomEvent('dsh:task-board:approvals', { detail: { taskId: 'b' } }))
  await act(async () => { controller!.closeTask(); controller!.openBoard(); open() })
  const banner = () => container.querySelector('[data-dsh-workflow-approvals]')!
  expect(document.activeElement).toBe(banner().querySelectorAll('li')[1])
  ids = ['a']
  await act(async () => { open() })
  expect(document.activeElement).toBe(banner())
  expect(container.textContent).toContain('该审批已不在待处理列表中')
  expect(requests.mock.calls.flat().join(' ')).not.toContain('/approve')
})

it('reviews only the newly loaded approval after reopening and refreshes on a stale decision', async () => {
  const { container } = await mount()
  const workflowId = 'task:review'
  const response = (approvalId: string) => Response.json({ ok: true, pendingApprovals: [
    { workflowId, approvalId, title: 'Review', at: 1, detail: approvalId },
  ] })
  let resume!: (value: Response) => void
  const reopened = new Promise<Response>(resolve => { resume = resolve })
  const get = vi.fn()
    .mockResolvedValueOnce(response('previous'))
    .mockReturnValueOnce(reopened)
    .mockResolvedValueOnce(response('replacement'))
    .mockResolvedValueOnce(Response.json({ ok: true, pendingApprovals: [] }))
  const decisions: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/dsh-desktop-compat/workflows') return get()
    if (url === '/api/dsh-desktop-compat/workflows/approve' && options?.method === 'POST') {
      decisions.push(JSON.parse(String(options.body)))
      return new Response(null, { status: decisions.length === 1 ? 409 : 200 })
    }
    return new Response(null, { status: 404 })
  })
  const banner = () => container.querySelector('[data-dsh-workflow-approvals]')
  const buttons = () => banner()!.querySelectorAll('button')
  await act(async () => { controller!.closeTask(); controller!.openBoard() })
  expect(banner()?.textContent).toContain('previous')
  await act(async () => { controller!.closeBoard() })
  await act(async () => { controller!.openBoard() })
  expect(banner()).toBeNull()
  await act(async () => { resume(response('reviewed')) })
  expect(banner()?.textContent).toContain('reviewed')
  await act(async () => { buttons()[0].click() })
  expect(decisions).toEqual([{ workflowId, approvalId: 'reviewed', decision: 'approve' }])
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
  expect(banner()?.textContent).toContain('replacement')
  await act(async () => { buttons()[1].click() })
  expect(decisions[1]).toEqual({ workflowId, approvalId: 'replacement', decision: 'deny' })
  expect(banner()).toBeNull()
})

async function mountFailedSchedule(error: string, ownership: Pick<TaskRecord, 'personalRoutineOwner' | 'projectId'>) {
  const runId = 'scheduled-run'
  const { container } = await mount({
    ...createTask({ title: 'Daily briefing', description: '', prompt: 'Prepare a checklist.' }, 1, 'scheduled-task'),
    ...ownership,
    status: 'failed',
    schedule: { cron: '0 9 * * *', enabled: true, nextRunAt: Date.now() + 86_400_000, lastTriggeredAt: 2,
      lastFailure: { at: 3, executionKey: runId, message: error } },
    executions: [{ id: runId, runId, workspaceId: 'workspace', sessionId: undefined, startedAt: 2, endedAt: 3,
      finishedAt: 3, result: 'failed', error }],
    runs: [{ runId, workspaceId: 'workspace', startedAt: 2, finishedAt: 3, resultStatus: 'failed',
      fallbackReason: error, runtimeProviderEvidence: {} }],
  })
  return container.querySelector('[role="dialog"]')!
}

it.each([
  ['en', 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED',
    'The shared request allowance was exhausted. This model request was blocked.'],
  ['zh', 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED', '共享请求额度已用尽，此模型请求已拦截。'],
  ['en', 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE',
    'The shared request allowance could not be checked. This model request was blocked.'],
  ['zh', 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE', '无法核验共享请求额度，此模型请求已拦截。'],
])('explains a blocked model request in %s (%s)', async (language, code, notice) => {
  document.documentElement.lang = language
  const detail = await mountFailedSchedule(`${code}: Host diagnostic`, { personalRoutineOwner: 'local:test' })
  const execution = detail.querySelector('li[data-result="failed"]')!
  expect(execution.textContent).toContain(notice)
  expect(execution.querySelector('button')).toBeNull()
  expect([...detail.querySelectorAll('p')].some(paragraph => paragraph.textContent?.includes(notice))).toBe(true)
  expect(detail.textContent).not.toContain(code)
})

it.each([
  ['routine provider failure', { personalRoutineOwner: 'local:test' }, 'Routine model was unavailable.'],
  ['project task failure', { projectId: 'project-a' }, 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED: Project run diagnostic'],
] as const)('preserves the original error for a %s', async (_label, ownership, error) => {
  const detail = await mountFailedSchedule(error, ownership)
  expect(detail.querySelector('li[data-result="failed"]')?.textContent).toContain(error)
})

it.each(['UTC', 'Asia/Shanghai', undefined])('shows schedule times in the indicated zone (%s)', async timezone => {
  const nextRunAt = Date.now() + 86_400_000
  const lastTriggeredAt = nextRunAt - 86_400_000
  const { container } = await mount({
    ...createTask({ title: 'Daily briefing', description: '', prompt: 'Prepare a checklist.' }, 1, 'routine'),
    personalRoutineOwner: 'local:test',
    schedule: { cron: '0 9 * * *', enabled: true, nextRunAt, lastTriggeredAt, ...(timezone && { timezone }) },
  })
  const detail = container.querySelector('[role="dialog"]')!.textContent
  const next = new Date(nextRunAt).toLocaleString(undefined, { timeZone: timezone })
  expect(detail).toContain(next)
  expect(detail).toContain(new Date(lastTriggeredAt).toLocaleString(undefined, { timeZone: timezone }))
  const tooltip = Array.from(container.querySelectorAll('[title]')).find(node => node.getAttribute('title')?.includes(next))
  expect(tooltip).toBeDefined()
  if (timezone) expect(tooltip!.getAttribute('title')).toContain(timezone)
})

it.each(['blur', 'preset'])('preserves a due personal routine when confirming its unchanged cron via %s', async action => {
  const due = Date.parse('2026-01-02T09:00:00Z')
  const schedule = { cron: '0 9 * * *', timezone: 'UTC', enabled: true, nextRunAt: due, lastTriggeredAt: due - 86_400_000 }
  const { saved, container } = await mount({
    ...createTask({ title: 'Daily briefing', description: '', prompt: 'Prepare a checklist.' }, 1, 'routine'),
    personalRoutineOwner: 'local:test',
    schedule,
  })
  await act(async () => {
    if (action === 'blur') {
      const input = container.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label]')!
      input.focus()
      input.blur()
    } else {
      const preset = container.querySelector('select')!
      preset.value = schedule.cron
      preset.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await controller!.waitForPersistence()
  })
  expect(saved()[0].schedule).toEqual(schedule)
})

it('keeps an independent schedule, waits for the ledger and retries only a missing workflow acknowledgement', async () => {
  document.documentElement.lang = 'en'
  const task = createTask({
    title: 'Watch reports', description: '', prompt: 'Summarize changes',
    workflow: {
      trigger: { kind: 'folder-change', folderPath: 'reports' }, budget: { maxRequests: 4 },
      approval: { mode: 'before-run' }, recovery: { maxRetries: 1, backoffSeconds: 30, onFailure: 'notify' },
    },
  }, 1, 'reports')
  const schedule = { cron: '0 9 * * *', enabled: true, nextRunAt: Date.now() + 86_400_000, lastTriggeredAt: undefined }
  const sync = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, synced: true, id: 'task:other' }))
    .mockResolvedValueOnce(Response.json({ ok: true, synced: true, id: 'task:reports' }))
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => url.endsWith('/sync') ? sync(JSON.parse(String(options?.body)))
    : Response.json({ ok: true, workflows: [{ id: 'task:reports', enabled: true, monitorState: 'watching' }] }))
  const { store, saved, container } = await mount({ ...task, schedule })
  await act(async () => { controller!.openBoard() })
  const panel = container.querySelector<HTMLElement>('[data-dsh-task-workflow]')!
  const button = (text: string) => [...panel.querySelectorAll('button')].find(item => item.textContent === text)!
  expect(panel.textContent).toContain('Monitoring')
  await act(async () => { button('Edit rule').click() })
  let finish!: () => void
  const save = vi.mocked(store.save).getMockImplementation()!
  vi.mocked(store.save).mockImplementationOnce(async tasks => {
    await new Promise<void>(resolve => { finish = resolve })
    await save(tasks)
  })
  await act(async () => { button('Save rule').click() })
  expect(sync).not.toHaveBeenCalled()
  await act(async () => { finish(); await controller!.waitForPersistence() })
  expect(saved()[0]!.schedule).toEqual(schedule)
  expect(panel.querySelector('[role="alert"]')?.textContent).toContain('unconfirmed')
  expect(sync).toHaveBeenCalledTimes(1)
  await act(async () => { button('Retry sync').click() })
  expect(sync).toHaveBeenCalledTimes(2)
  expect(sync.mock.calls[1]).toEqual(sync.mock.calls[0])
  expect(panel.querySelector('[role="alert"]')).toBeNull()
  expect(store.save).toHaveBeenCalledTimes(1)
})

it('warns that a failed schedule change is an unsaved draft and retries it from the detail', async () => {
  const { store, saved, container } = await mount()
  vi.mocked(store.save).mockRejectedValueOnce(new Error('HTTP 500'))
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { checkbox.click(); await controller!.waitForPersistence() })
  expect(checkbox.checked).toBe(false)
  expect(saved()[0].schedule?.enabled).toBe(true)
  const detail = container.querySelector('[role="dialog"]')!
  const alert = detail.querySelector('[role="alert"]')!
  expect(alert.textContent).toContain('保存未成功')
  expect(alert.textContent).toContain('定时任务仍按已保存的设置运行')
  const run = [...detail.querySelectorAll('button')].find(button => button.textContent === '执行')!
  expect(run.disabled).toBe(true)
  const retry = [...alert.querySelectorAll('button')].find(button => button.textContent === '重试保存')!
  await act(async () => { retry.click(); await controller!.waitForPersistence() })
  expect(saved()[0].schedule?.enabled).toBe(false)
  expect(detail.querySelector('[role="alert"]')).toBeNull()
  expect(run.disabled).toBe(false)
})

it.each([true, false])('checks the saved execution receipt independently of a draft conflict (matching receipt: %s)', async matches => {
  const task = createTask({ title: 'Settled task', description: '', prompt: '' }, 1, 'task-a')
  const sourceVersion = 'b'.repeat(64)
  const receipt = { sessionId: 'session-1', startedAt: 3, finishedAt: matches ? 7 : 6, sourceVersion, revision: 0, decision: null }
  const fetchReceipt = vi.fn(async (_input: string, options?: RequestInit) => Response.json(options?.method === 'POST'
    ? { ...receipt, revision: 1, decision: 'accepted' } : receipt))
  vi.stubGlobal('fetch', fetchReceipt)
  const { container, store } = await mount({ ...task, status: 'done', executions: [{ id: 'execution-1', sessionId: 'session-1',
    startedAt: 3, endedAt: 7, finishedAt: 7, result: 'succeeded', error: undefined }] })
  const initialReview = container.querySelector('[aria-label="成果验收"]')
  vi.mocked(store.save).mockRejectedValueOnce(Object.assign(new Error('concurrent edit'), { name: 'TaskLedgerV3ConflictError' }))
  await act(async () => {
    controller!.updateTask(task.id, { description: 'A draft edit' })
    expect(await controller!.waitForPersistence()).toBe(false)
  })
  expect(container.querySelector('[data-persistence="conflict"]')).not.toBeNull()
  const review = container.querySelector('[aria-label="成果验收"]')
  if (!matches) {
    expect(review).toBeNull()
    return
  }
  expect(review).not.toBeNull()
  expect(review).toBe(initialReview)
  expect(review!.textContent).toContain('待验收')
  const accept = [...review!.querySelectorAll('button')].find(button => button.textContent === '验收通过')!
  await act(async () => { accept.click() })
  const posted = fetchReceipt.mock.calls.find(([, options]) => options?.method === 'POST')
  expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ sourceVersion, revision: 0, decision: 'accepted' })
  expect(review?.textContent).toContain('已验收通过')
})

it('reviews the committed finish time while preserving a competing task draft', async () => {
  const taskId = 'review-task'
  const executionId = 'review-execution'
  const sessionId = 'review-session'
  const sourceVersion = 'c'.repeat(64)
  const { task: started } = startExecution(createTask({ title: 'Original', description: '', prompt: 'Run' }, 1, taskId), 3, executionId)
  const running: TaskRecord = { ...started, executions: started.executions.map(execution => ({ ...execution, sessionId })),
    runs: [{ runId: executionId, sessionId, workspaceId: 'shared', startedAt: 3, resultStatus: 'running', runtimeProviderEvidence: {} }] }
  const evidence = collectEvidence({ evidenceId: `ev-${executionId}`, runId: executionId, sessionId, workspaceId: 'shared',
    startedAt: 3, finishedAt: 7, resultStatus: 'awaiting-review',
  })
  const completed: TaskRecord = {
    ...settleExecution(running, executionId, 'succeeded', 7, undefined), title: 'Competing edit',
    runs: running.runs?.map(run => ({ ...run, finishedAt: 7, resultStatus: 'awaiting-review', evidenceId: evidence.evidenceId })),
  }
  const initial = createLedgerDocumentV3({ tasks: [running], revision: 1, updatedAt: 3 })
  const committed = createLedgerDocumentV3({ tasks: [completed], evidences: [evidence], revision: 2, updatedAt: 7 })
  const receipt = { sessionId, startedAt: 3, finishedAt: 7, sourceVersion, revision: 0, decision: null }
  const reviewRequests: RequestInit[] = []
  const attempted: TaskLedgerDocumentV3[] = []
  let ledger = initial
  const fetchImpl: typeof fetch = async (input, options) => {
    if (String(input).startsWith('/api/dsh-task-board/v3/run-feedback?')) {
      reviewRequests.push(options ?? {})
      return Response.json(options?.method === 'POST' ? { ...receipt, revision: 1, decision: 'accepted' } : receipt)
    }
    if (options?.method === 'PUT') {
      const body = JSON.parse(String(options.body)) as TaskLedgerDocumentV3
      attempted.push(body)
      if (body.tasks[0]?.status === 'running') return new Response(null, { status: 503 })
      ledger = committed
      return Response.json({ ok: false, code: 'task-board-revision-conflict', document: committed }, { status: 409 })
    }
    return Response.json(ledger)
  }
  vi.stubGlobal('fetch', fetchImpl)
  const store = new RemoteTaskStoreV3(fetchImpl)
  let finish!: (event: ExecutionEvent) => void
  const settled = new Promise<ExecutionEvent>(resolve => { finish = resolve })
  controller = new BoardController({
    store, evidenceStore: store, exec: { reconcile: () => settled } as unknown as ExecutionService,
    sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open: () => {} },
    now: () => 8,
  })
  await controller.start()
  controller.openTask(taskId)
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => {
    root!.render(<TaskBoard controller={controller!} />)
    controller!.updateTask(taskId, { title: 'Local task draft' })
    expect(await controller!.waitForPersistence()).toBe(false)
  })
  await act(async () => {
    finish({ kind: 'settled', taskId, executionId, outcome: 'succeeded' })
    await settled
    expect(await controller!.waitForPersistence()).toBe(false)
  })
  expect(attempted.at(-1)?.tasks[0]?.executions.at(-1)?.finishedAt).toBe(8)
  expect(ledger.tasks[0]?.title).toBe('Competing edit')
  expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe('Local task draft')
  expect(container.querySelector('[role="dialog"] [data-persistence]')?.getAttribute('data-persistence')).toBe('conflict')
  expect(controller.getLatestEvidence(taskId)?.evidenceId).toBe(evidence.evidenceId)
  const review = container.querySelector('[aria-label="成果验收"]')
  expect(review).not.toBeNull()
  expect(review!.textContent).toContain('待验收')
  const accept = [...review!.querySelectorAll('button')].find(button => button.textContent === '验收通过')!
  await act(async () => { accept.click() })
  expect(JSON.parse(String(reviewRequests.find(request => request.method === 'POST')?.body))).toEqual({
    sourceVersion, revision: 0, decision: 'accepted',
  })
  expect(review?.textContent).toContain('已验收通过')
})

it('requires confirmation before discarding an unsaved draft and restores the saved schedule', async () => {
  const { store, saved, container } = await mount()
  vi.mocked(store.save).mockRejectedValueOnce(new Error('HTTP 500'))
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { checkbox.click(); await controller!.waitForPersistence() })
  const detail = container.querySelector('[role="dialog"]')!
  const reload = [...detail.querySelectorAll('button')].find(button => button.textContent === '重新载入已保存内容')!
  await act(async () => { reload.click() })
  expect(checkbox.checked).toBe(false)
  expect(container.textContent).toContain('放弃此窗口未保存的更改并重新载入')
  const dialog = container.querySelector('[role="alertdialog"]')!
  const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent === '重新载入已保存内容')!
  await act(async () => { confirm.click(); await controller!.waitForPersistence() })
  expect(checkbox.checked).toBe(true)
  expect(saved()[0].schedule?.enabled).toBe(true)
  expect(detail.querySelector('[role="alert"]')).toBeNull()
})

it('retains unexported skill instructions through canceled navigation and review revocation', async () => {
  const tasks = ['First review task', 'Second review task'].map((title, index) =>
    createTask({ title, description: '', prompt: '' }, 1, `review-${index}`))
  let exportSignal: AbortSignal | undefined
  const fetchReview = vi.fn()
    .mockResolvedValueOnce(Response.json({
      mode: 'active', revision: 1, accepted: 4, needsWork: 0, canExportSkillDraft: true,
      repeatedTasks: tasks.map(task => ({ taskId: task.id, accepted: 2 })),
    }))
    .mockImplementationOnce((_path, { signal }: { signal: AbortSignal }) => {
      exportSignal = signal
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    .mockResolvedValueOnce(Response.json({ mode: 'off', revision: 2, accepted: 0, needsWork: 0 }))
  vi.stubGlobal('fetch', fetchReview)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const onOpenTask = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root!.render(<TaskReviewSettings tasks={tasks} onOpenTask={onOpenTask} />) })

  const button = (label: string, within: ParentNode = container) =>
    [...within.querySelectorAll('button')].find(item => item.textContent === label)!
  await act(async () => { button('本机任务复盘').click() })
  const draftButtons = [...container.querySelectorAll('button')].filter(item => item.textContent === '创建技能草案')
  await act(async () => { draftButtons[0].click() })
  const draft = () => container.querySelector<HTMLElement>('[aria-label="创建技能草案"]')!
  const instructions = () => draft().querySelector('textarea')!
  instructions().value = 'Instructions typed in the first draft.'
  await act(async () => { draftButtons[0].click() })
  expect(confirm).not.toHaveBeenCalled()

  await act(async () => { draftButtons[1].click() })
  expect(instructions().value).toBe('Instructions typed in the first draft.')
  expect(confirm).toHaveBeenCalledTimes(1)
  await act(async () => { button(tasks[1].title).click() })
  expect(onOpenTask).not.toHaveBeenCalled()
  await act(async () => { button('关闭', draft()).click() })
  expect(instructions().value).toBe('Instructions typed in the first draft.')

  confirm.mockReturnValueOnce(true)
  await act(async () => { draftButtons[1].click() })
  expect(draft().textContent).toContain(tasks[1].title)
  expect(instructions().value).toBe('')
  draft().querySelector<HTMLInputElement>('input[name="name"]')!.value = 'kept-draft'
  draft().querySelector<HTMLInputElement>('input[name="description"]')!.value = 'A draft awaiting export.'
  instructions().value = 'Instructions to keep after revocation.'
  await act(async () => { button('导出草案 ZIP', draft()).click() })
  expect(exportSignal?.aborted).toBe(false)
  await act(async () => {
    const mode = container.querySelector('select')!
    mode.value = 'off'
    mode.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(instructions().value).toBe('Instructions to keep after revocation.')
  expect(button('导出草案 ZIP', draft()).disabled).toBe(true)
  expect(exportSignal?.aborted).toBe(true)
  expect(fetchReview).toHaveBeenCalledTimes(3)
})
