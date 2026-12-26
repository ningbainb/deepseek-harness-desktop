import { afterEach, expect, it, vi } from 'vitest'
import { legacyScheduledRun } from '../src/client/legacy-schedule.ts'
import type { ControllerSnapshot } from '../src/core/controller.ts'
import { createTask, withSchedule } from '../src/core/tasks.ts'

const due = Date.UTC(2026, 10, 5, 9)
const task = withSchedule(createTask({
  title: '日报', description: '', prompt: '汇总', pinnedWorkspace: 'project',
}, due - 1, 'daily'), { enabled: true, cron: '0 9 * * *', nextRunAt: due }, due - 1)
const enabled = () => true
function page() {
  const snapshot: ControllerSnapshot = { tasks: [task], persistence: 'saved', boardOpen: false, selectedTaskId: undefined }
  return { snapshot, getSnapshot: () => snapshot, waitForPersistence: async () => snapshot.persistence === 'saved',
    runTask: vi.fn(async () => true) }
}

afterEach(() => { vi.unstubAllGlobals() })

it('excludes a second page during dispatch and rechecks a persisted claim before a delayed storage event', async () => {
  const held = new Set<string>()
  vi.stubGlobal('navigator', { locks: {
    async request(name: string, options: LockOptions, dispatch: (lock: object | null) => Promise<boolean> | boolean) {
      expect(options).toMatchObject({ mode: 'exclusive', ifAvailable: true })
      if (held.has(name)) return dispatch(null)
      held.add(name)
      try { return await dispatch({}) } finally { held.delete(name) }
    },
  } })
  let saved = task
  const another = { ...task, id: 'another' }
  const store = { load: vi.fn(() => [saved, another]) }
  const a = page()
  const b = page()
  a.snapshot.tasks = b.snapshot.tasks = [task, another]
  let release!: () => void
  let started!: () => void
  const admitted = new Promise<void>(resolve => { started = resolve })
  a.runTask.mockImplementation(async () => {
    started()
    await new Promise<void>(resolve => { release = resolve })
    saved = { ...task, status: 'done', executions: [{ id: 'run', startedAt: due, browserScheduledAt: due,
      sessionId: 'session', endedAt: due + 10, result: 'succeeded', error: undefined }] }
    return true
  })
  const first = legacyScheduledRun(a, store)(task.id, enabled)
  const second = legacyScheduledRun(b, store)
  await admitted
  expect(await second(task.id, enabled)).toBe(false)
  expect(await second(another.id, enabled)).toBe(false)
  expect(store.load).toHaveBeenCalledOnce()
  release()
  expect(await first).toBe(true)
  expect(await second(task.id, enabled)).toBe(false)
  expect(await second(another.id, enabled)).toBe(false)
  expect(store.load).toHaveBeenCalledTimes(3)
  expect(b.runTask).not.toHaveBeenCalled()
})

it('checks the saved slot without replacing a local edit, even on clients without Web Locks', async () => {
  vi.stubGlobal('navigator', {})
  const target = page()
  const store = { load: vi.fn(() => [task]), loadChecked: vi.fn(async () => [task]) }
  const run = legacyScheduledRun(target, store)
  store.loadChecked.mockResolvedValueOnce([withSchedule(task, { nextRunAt: due + 60_000 }, due)])
  expect(await run(task.id, enabled)).toBe(false)
  store.loadChecked.mockImplementationOnce(async () => {
    target.snapshot.persistence = 'saving'
    target.snapshot.tasks = [{ ...task, prompt: '未保存' }]
    return [task]
  })
  expect(await run(task.id, enabled)).toBe(false)
  expect(target.snapshot.tasks[0].prompt).toBe('未保存')
  expect(target.runTask).not.toHaveBeenCalled()
  expect(store.load).not.toHaveBeenCalled()
})

it('leaves manual and unpinned starts on their original controller path', async () => {
  const target = page()
  const store = { load: vi.fn(() => [task]) }
  const run = legacyScheduledRun(target, store)
  expect(await run(task.id)).toBe(true)
  target.snapshot.tasks = [{ ...task, pinnedWorkspace: undefined }]
  expect(await run(task.id, enabled)).toBe(true)
  expect(target.runTask).toHaveBeenCalledTimes(2)
  expect(store.load).not.toHaveBeenCalled()
})

it('protects unpinned schedules on a shared ledger before its cross-tab notification arrives', async () => {
  let available = false
  vi.stubGlobal('navigator', { locks: {
    request: (_name: string, options: LockOptions, dispatch: (lock: object | null) => Promise<boolean> | boolean) => {
      expect(options.ifAvailable).toBe(true)
      return dispatch(available ? {} : null)
    },
  } })
  const target = page()
  const unpinned = { ...task, pinnedWorkspace: undefined }
  target.snapshot.tasks = [unpinned]
  const store = { load: vi.fn(() => [unpinned]), subscribeExternal: () => () => {} }
  const run = legacyScheduledRun(target, store)
  expect(await run(task.id, enabled)).toBe(false)
  expect(store.load).not.toHaveBeenCalled()
  available = true
  store.load.mockReturnValueOnce([{ ...unpinned, executions: [{
    id: 'other-window', startedAt: due, browserScheduledAt: due, sessionId: 'other-session',
    endedAt: due + 1, result: 'succeeded', error: undefined,
  }] }])
  expect(await run(task.id, enabled)).toBe(false)
  expect(target.runTask).not.toHaveBeenCalled()
  expect(await run(task.id)).toBe(true)
  expect(store.load).toHaveBeenCalledOnce()
})
