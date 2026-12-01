import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createTask } from '../src/core/tasks.ts'
import { HostTaskStoreV3, TaskLedgerRevisionConflictError } from '../src/host/v3-file-store.ts'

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
