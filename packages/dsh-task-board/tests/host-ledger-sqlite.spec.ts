import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createTask, type TaskRecord } from '../src/core/tasks.ts'
import { LocalStorageTaskStore, parseLedger } from '../src/core/store.ts'
import { HostTaskFileStore } from '../src/host/file-store.ts'
import { HostTaskStoreV3, TaskLedgerRevisionConflictError } from '../src/host/v3-file-store.ts'

function boundTask(): TaskRecord {
  return {
    ...createTask({ title: 'Daily', description: '', prompt: 'Review 2026-11-02', pinnedWorkspace: 'finance' }, 1, 'daily'),
    scheduleUsesRunDate: true,
    schedule: { enabled: true, cron: '0 9 * * *', timezone: 'UTC', nextRunAt: 100_000, lastTriggeredAt: undefined },
    journal: [{ workspaceId: 'finance', at: 2, kind: 'decision', text: 'Local notes' }],
  }
}

test('only a matching workspace activation can resume a timer in browser, v2 and v3 ledgers', async () => {
  const task = boundTask()
  let value = ''
  const local = new LocalStorageTaskStore('board', {
    getItem: () => value, setItem: (_, text) => { value = text }, removeItem: () => { value = '' },
  })
  local.save([task, { ...task, id: 'legacy', pinnedWorkspace: undefined, scheduleUsesRunDate: undefined }])
  const [stored, legacy] = JSON.parse(value)
  expect(stored.schedule.enabled).toBe(false)
  expect(legacy.schedule.enabled).toBe(true)
  expect(local.load()[0]?.schedule?.enabled).toBe(true)
  for (const row of [task, { ...stored, pinnedWorkspace: 'other' }, { ...stored, prompt: 'changed' },
    { ...stored, scheduleUsesRunDate: undefined }, { ...stored, schedule: { ...stored.schedule, cron: '* * * * *' } },
    { ...stored, schedule: { ...stored.schedule, workspaceActivation: undefined } }]) {
    expect(parseLedger(JSON.stringify([row]))[0]?.schedule?.enabled).toBe(false)
  }
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-work-json-'))
  try {
    const v2 = { path: join(root, 'tasks-v2.json') }
    const v3 = { path: join(root, 'tasks-v3.json') }
    await new HostTaskFileStore(v2).save([task])
    await new HostTaskStoreV3(v3).save([task])
    for (const { path } of [v2, v3]) expect(JSON.parse(await readFile(path, 'utf8')).tasks[0].schedule.enabled).toBe(false)
    for (const store of [new HostTaskFileStore(v2), new HostTaskStoreV3(v3)]) {
      expect((await store.load()).tasks[0]).toMatchObject({ schedule: { enabled: true }, journal: task.journal })
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a legacy SQLite rewrite cannot reactivate a bound task or erase its journal until the task is deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-work-sqlite-'))
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite' })
  const task = boundTask()
  try {
    await store.save([task])
    const db = new DatabaseSync(join(root, 'tasks-v3.sqlite'))
    try {
      const row = db.prepare("SELECT row_key, payload FROM ledger_rows WHERE kind='tasks'").get()!
      const stored = JSON.parse(String(row.payload))
      expect(stored.schedule.enabled).toBe(false)
      expect(stored.journal).toBeUndefined()
      delete stored.pinnedWorkspace
      delete stored.scheduleUsesRunDate
      delete stored.schedule.workspaceActivation
      const upsert = db.prepare(`INSERT INTO ledger_rows VALUES ('tasks', ?, 0, ?)
        ON CONFLICT(kind, row_key) DO UPDATE SET payload = excluded.payload`)
      const rewrite = () => {
        upsert.run(row.row_key, JSON.stringify(stored))
        db.exec('UPDATE ledger SET revision = revision + 1')
      }
      rewrite()
      expect((await store.load()).tasks[0]).toMatchObject({
        pinnedWorkspace: 'finance', schedule: { enabled: false }, journal: task.journal,
      })
      stored.executions.push({ id: 'manual', workspaceId: 'other', startedAt: 42 })
      stored.schedule.enabled = true
      rewrite()
      const rebound = (await store.load()).tasks[0]!
      expect(rebound.pinnedWorkspace).toBeUndefined()
      expect(rebound.schedule?.enabled).toBe(false)
      db.exec("DELETE FROM ledger_rows WHERE kind='tasks'")
      expect(db.prepare('SELECT * FROM task_work_state_v1').all()).toHaveLength(0)
      rewrite()
      expect((await store.load()).tasks[0]?.journal).toBeUndefined()
    } finally { db.close() }
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('shares the SQLite ledger revision across Host stores and preserves the legacy source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-sqlite-'))
  const path = join(root, 'tasks-v3.json')
  const oldStore = new HostTaskStoreV3({ path, now: () => 1 })
  const task = createTask({ title: 'Original', description: '', prompt: 'Local fixture' }, 1, 'original-task')
  const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 2 })
  const other = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 3 })
  try {
    await oldStore.save({ projects: [], evidences: [], tasks: [task] })
    const backup = await readFile(path, 'utf8')
    const stale = await other.load()
    expect(stale.tasks.map(row => row.id)).toEqual(['original-task'])
    await first.mutate(document => {
      document.tasks[0]!.title = 'New'
      return { result: undefined }
    })
    await expect(other.save(stale)).rejects.toBeInstanceOf(TaskLedgerRevisionConflictError)
    const current = await other.load()
    expect(current.tasks[0]?.title).toBe('New')
    expect(current.revision).toBe(stale.revision + 1)
    await other.mutate(() => ({ changed: false, result: undefined }))
    expect((await first.load()).revision).toBe(current.revision)
    expect(await readFile(path, 'utf8')).toBe(backup)
  } finally {
    await first.close()
    await other.close()
    await rm(root, { recursive: true, force: true })
  }
})
