import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const owner = () => 'local-owner'
const day = 86_400_000

function completedTask(id: string) {
  const task = createTask({ title: 'Synthetic task', description: '', prompt: 'p' }, 1, id)
  const running = startExecution(task, 2, 'run')
  running.execution.sessionId = 'session-' + id
  return settleExecution(running.task, 'run', 'succeeded', 3, undefined)
}

async function decide(store: HostTaskStoreV3, taskId: string, decision: 'accepted' | 'needs-work' | null) {
  const target = { taskId, executionId: 'run' }
  const current = await store.runFeedback(target, owner)
  if (current.status !== 'ok') throw new Error('Missing run feedback')
  const { sourceVersion, revision } = current.receipt
  expect(await store.runFeedback(target, owner, { sourceVersion, revision, decision })).toMatchObject({
    status: 'ok', receipt: { decision },
  })
}

it('captures only explicit reviews during active consent and drops displaced evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-stats-'))
  const path = join(root, 'tasks-v3.json')
  const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  const other = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  try {
    await first.save([completedTask('before-grant'), completedTask('active-run'), completedTask('paused-run')])
    await decide(first, 'before-grant', 'accepted')
    expect(await first.taskReviewStats(owner)).toEqual({ status: 'ok', stats: { mode: 'off', revision: 0, accepted: 0, needsWork: 0 } })
    expect(await first.taskReviewStats(() => undefined, { mode: 'active', revision: 0 })).toEqual({ status: 'unavailable' })
    expect(await first.taskReviewStats(owner, { mode: 'active', revision: 0 }))
      .toMatchObject({ status: 'ok', stats: { mode: 'active', revision: 1, accepted: 0, needsWork: 0 } })
    await decide(first, 'active-run', 'accepted')
    await decide(first, 'active-run', 'accepted')
    expect(await other.taskReviewStats(owner)).toMatchObject({ stats: { accepted: 1, needsWork: 0 } })
    expect(await other.taskReviewStats(() => 'different-owner')).toMatchObject({ stats: { mode: 'off', accepted: 0 } })
    expect(await other.taskReviewStats(owner, { mode: 'paused', revision: 0 }))
      .toMatchObject({ status: 'conflict', stats: { mode: 'active', revision: 1 } })
    await other.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    expect(await first.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'paused', revision: 2, accepted: 1 } })
    await decide(first, 'paused-run', 'accepted')
    await decide(first, 'active-run', 'needs-work')
    expect(await first.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'paused', accepted: 0, needsWork: 0 } })
    await first.taskReviewStats(owner, { mode: 'active', revision: 2 })
    await decide(other, 'active-run', 'accepted')
    expect(await first.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'active', revision: 3, accepted: 1, needsWork: 0 } })
    await decide(first, 'active-run', 'needs-work')
    expect(await other.taskReviewStats(owner)).toMatchObject({ stats: { accepted: 0, needsWork: 1 } })
    await first.save([completedTask('before-grant'), completedTask('paused-run')])
    expect(await other.taskReviewStats(owner)).toMatchObject({ stats: { accepted: 0, needsWork: 0 } })

    await decide(first, 'paused-run', 'needs-work')
    expect(await first.taskReviewStats(owner)).toMatchObject({ stats: { accepted: 0, needsWork: 1 } })
    expect(await first.taskReviewStats(owner, { mode: 'off', revision: 3 }))
      .toMatchObject({ stats: { mode: 'off', revision: 4, accepted: 0, needsWork: 0 } })
    expect(await other.runFeedback({ taskId: 'paused-run', executionId: 'run' }, owner))
      .toMatchObject({ receipt: { decision: 'needs-work' } })
  } finally {
    await first.close()
    await other.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('retains a bounded recent set and expires old evidence across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-decay-'))
  const path = join(root, 'tasks-v3.json')
  let now = day * 40
  const store = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const restarted = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  try {
    const identifiers = Array.from({ length: 129 }, (_, index) => 'task-' + index)
    await store.save(identifiers.map(completedTask))
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    for (const id of identifiers) await decide(store, id, 'accepted')
    expect(await store.taskReviewStats(owner)).toMatchObject({ stats: { accepted: 128 } })
    await store.close()
    expect(await restarted.taskReviewStats(owner)).toMatchObject({ stats: { revision: 1, accepted: 128 } })
    now += day * 31
    expect(await restarted.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'active', accepted: 0, needsWork: 0 } })
  } finally {
    await store.close()
    await restarted.close()
    await rm(root, { recursive: true, force: true })
  }
})
