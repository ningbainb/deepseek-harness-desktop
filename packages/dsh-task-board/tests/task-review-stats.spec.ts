import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const owner = () => 'local-owner'
const day = 86_400_000

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(ready => { resolve = ready })
  return { promise, resolve }
}

function completedTask(id: string) {
  return completedTaskAt(id, 3)
}

function completedTaskAt(id: string, finishedAt: number) {
  const task = createTask({ title: 'Synthetic task', description: '', prompt: 'p' }, 1, id)
  const running = startExecution(task, 2, 'run')
  running.execution.sessionId = 'session-' + id
  return settleExecution(running.task, 'run', 'succeeded', finishedAt, undefined)
}

async function decide(store: HostTaskStoreV3, taskId: string, decision: 'accepted' | 'needs-work' | null, executionId = 'run', reviewer = owner) {
  const target = { taskId, executionId }
  const current = await store.runFeedback(target, reviewer)
  if (current.status !== 'ok') throw new Error('Missing run feedback')
  const { sourceVersion, revision } = current.receipt
  expect(await store.runFeedback(target, reviewer, { sourceVersion, revision, decision })).toMatchObject({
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

it('keeps the first authorized review across corrections and expires it independently of the latest review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-first-review-'))
  const path = join(root, 'tasks-v3.json')
  let now = day * 40
  const store = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const reopened = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  try {
    await store.save([completedTask('corrected'), completedTask('before-consent')])
    await decide(store, 'before-consent', 'accepted')
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(store, 'before-consent', 'needs-work')
    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.firstReviews')

    await decide(store, 'corrected', 'needs-work')
    now += day * 20
    await decide(reopened, 'corrected', 'accepted')
    expect(await store.taskReviewStats(owner)).toMatchObject({
      stats: { accepted: 1, needsWork: 1, firstReviews: { accepted: 0, needsWork: 1 } },
    })
    expect(await reopened.taskReviewStats(() => 'different-owner')).not.toHaveProperty('stats.firstReviews')

    now += day * 11
    const afterExpiry = await reopened.taskReviewStats(owner)
    expect(afterExpiry).toMatchObject({ stats: { accepted: 1, needsWork: 0 } })
    expect(afterExpiry).not.toHaveProperty('stats.firstReviews')
  } finally {
    await store.close()
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('uses current accepted runs to report an owner-scoped median execution duration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-accepted-duration-'))
  const path = join(root, 'tasks-v3.json')
  let now = day * 40
  const store = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const reopened = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const differentOwner = () => 'different-owner'
  try {
    await store.save([completedTaskAt('short', 1_002), completedTaskAt('long', 5_002), completedTaskAt('shared', 15_002)])
    await decide(store, 'short', 'accepted')
    expect(await store.taskReviewStats(owner)).not.toHaveProperty('stats.acceptedDuration')
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await store.taskReviewStats(differentOwner, { mode: 'active', revision: 0 })
    await decide(store, 'short', 'needs-work')
    await decide(store, 'short', 'accepted')
    await decide(store, 'long', 'accepted')
    await decide(store, 'shared', 'accepted', 'run', differentOwner)
    await decide(store, 'shared', 'needs-work')
    await store.close()

    expect(await reopened.taskReviewStats(owner)).toMatchObject({ stats: { acceptedDuration: { medianMs: 3_000, samples: 2 } } })
    expect(await reopened.taskReviewStats(differentOwner)).toMatchObject({ stats: { acceptedDuration: { medianMs: 15_000, samples: 1 } } })
    await decide(reopened, 'short', 'needs-work')
    expect(await reopened.taskReviewStats(owner)).toMatchObject({ stats: { acceptedDuration: { medianMs: 5_000, samples: 1 } } })
    await reopened.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    expect(await reopened.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'paused', acceptedDuration: { medianMs: 5_000, samples: 1 } } })
    now += day * 31
    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.acceptedDuration')
    now -= day * 31
    await reopened.save([completedTaskAt('short', 1_002), completedTaskAt('long', 6_002), completedTaskAt('shared', 15_002)])
    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.acceptedDuration')
    expect(await reopened.taskReviewStats(differentOwner, { mode: 'off', revision: 1 })).not.toHaveProperty('stats.acceptedDuration')
  } finally {
    await store.close()
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('removes first-review evidence on revocation without treating reapproval as a first review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-first-review-revoked-'))
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => day * 40 })
  try {
    await store.save([completedTask('revoked'), completedTask('still-eligible')])
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(store, 'revoked', 'accepted')
    await decide(store, 'still-eligible', 'needs-work')
    expect(await store.taskReviewStats(owner)).toMatchObject({ stats: { firstReviews: { accepted: 1, needsWork: 1 } } })
    await decide(store, 'revoked', null)
    await decide(store, 'revoked', 'accepted')
    expect(await store.taskReviewStats(owner)).toMatchObject({
      stats: { accepted: 1, needsWork: 1, firstReviews: { accepted: 0, needsWork: 1 } },
    })
    const disabled = await store.taskReviewStats(owner, { mode: 'off', revision: 1 })
    expect(disabled).toMatchObject({ stats: { mode: 'off', accepted: 0, needsWork: 0 } })
    expect(disabled).not.toHaveProperty('stats.firstReviews')
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('opens a previous ledger schema and uses only legacy revision 1 receipts for first review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-first-review-legacy-'))
  const path = join(root, 'tasks-v3.json')
  const original = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  const reopened = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  try {
    await original.save([completedTask('single'), completedTask('multiple')])
    await original.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(original, 'single', 'accepted')
    await decide(original, 'multiple', 'needs-work')
    await decide(original, 'multiple', 'accepted')
    await original.close()

    const previous = new DatabaseSync(join(root, 'tasks-v3.sqlite'))
    try {
      previous.exec(`
        ALTER TABLE task_review_sources_v1 DROP COLUMN first_decision;
        ALTER TABLE task_review_sources_v1 DROP COLUMN first_reviewed_at;
      `)
    } finally { previous.close() }

    expect(await reopened.taskReviewStats(owner)).toMatchObject({
      stats: { accepted: 2, needsWork: 0, firstReviews: { accepted: 1, needsWork: 0 } },
    })
    await decide(reopened, 'single', 'needs-work')
    expect(await reopened.taskReviewStats(owner)).toMatchObject({
      stats: { accepted: 1, needsWork: 1, firstReviews: { accepted: 1, needsWork: 0 } },
    })
  } finally {
    await original.close()
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('lists repeated acceptance only for distinct current executions and the authorized reviewer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-repeat-'))
  const path = join(root, 'tasks-v3.json')
  let now = day * 40
  const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const reopened = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const otherOwner = () => 'another-owner'
  const target = 'repeatable'
  const again = startExecution(completedTask(target), 4, 'second-run')
  again.execution.sessionId = 'session-repeatable-second'
  const repeated = settleExecution(again.task, 'second-run', 'succeeded', 5, undefined)
  try {
    await first.save([repeated, completedTask('single-run')])
    await decide(first, target, 'accepted')
    await first.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await first.taskReviewStats(otherOwner, { mode: 'active', revision: 0 })
    await decide(first, target, 'accepted', 'second-run', otherOwner)
    await decide(first, target, 'accepted', 'second-run')
    await decide(first, 'single-run', 'accepted')
    expect(await first.taskReviewStats(owner)).not.toHaveProperty('stats.repeatedTasks')
    now += day
    await decide(first, target, 'needs-work')
    await decide(first, target, 'accepted')
    expect(await reopened.taskReviewStats(owner)).toMatchObject({ stats: { repeatedTasks: [{ taskId: target, accepted: 2 }] } })
    expect(await reopened.taskReviewStats(otherOwner)).not.toHaveProperty('stats.repeatedTasks')
    await reopened.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    expect(await first.taskReviewStats(owner)).toMatchObject({ stats: { mode: 'paused', repeatedTasks: [{ taskId: target, accepted: 2 }] } })
    now += day * 30
    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.repeatedTasks')
    now -= day * 30
    await decide(first, target, null, 'second-run')
    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.repeatedTasks')
    expect(await reopened.taskReviewStats(owner, { mode: 'off', revision: 2 })).not.toHaveProperty('stats.repeatedTasks')
  } finally {
    await first.close()
    await reopened.close()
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

it('recaps only unprocessed reviews with current consent and an idle allowance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-recap-'))
  const path = join(root, 'tasks-v3.json')
  let now = day * 40
  const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const other = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => now })
  const idle = () => true
  try {
    await first.save([completedTask('first'), completedTask('second')])
    expect(await first.recapTaskReviewsIfDue(owner, idle)).toBe(false)
    await first.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(first, 'first', 'accepted')
    expect(await first.recapTaskReviewsIfDue(owner, () => false)).toBe(false)
    expect(await first.taskReviewStats(owner)).not.toHaveProperty('stats.lastRecap')

    const results = await Promise.all([first.recapTaskReviewsIfDue(owner, idle), other.recapTaskReviewsIfDue(owner, idle)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await other.taskReviewStats(owner)).toMatchObject({
      stats: { lastRecap: { completedAt: now, accepted: 1, needsWork: 0 } },
    })
    await decide(first, 'second', 'needs-work')
    expect(await other.recapTaskReviewsIfDue(owner, idle)).toBe(false)
    now += day

    const checked = deferred<void>()
    const continueCheck = deferred<boolean>()
    const delayed = first.recapTaskReviewsIfDue(owner, () => {
      checked.resolve()
      return continueCheck.promise
    })
    await checked.promise
    await first.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    await first.taskReviewStats(owner, { mode: 'active', revision: 2 })
    continueCheck.resolve(true)
    expect(await delayed).toBe(false)
    await first.close()
    expect(await other.recapTaskReviewsIfDue(owner, idle)).toBe(true)
    expect(await other.taskReviewStats(owner)).toMatchObject({
      stats: { accepted: 1, needsWork: 1, lastRecap: { completedAt: now, accepted: 0, needsWork: 1 } },
    })
    now += day
    expect(await other.recapTaskReviewsIfDue(owner, idle)).toBe(false)
    await decide(other, 'second', null)
    expect(await other.taskReviewStats(owner)).toMatchObject({
      stats: { lastRecap: { accepted: 0, needsWork: 0 } },
    })
    expect(await other.taskReviewStats(owner, { mode: 'off', revision: 3 })).not.toHaveProperty('stats.lastRecap')
  } finally {
    await first.close()
    await other.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps pending recap sources in order when the wall clock moves backward', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-clock-'))
  let now = day * 40 + 60_000
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
  try {
    await store.save([completedTask('first'), completedTask('second')])
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(store, 'first', 'accepted')
    now -= 30_000
    await decide(store, 'second', 'needs-work')
    expect(await store.recapTaskReviewsIfDue(owner, () => true)).toBe(false)
    now += 31_000
    expect(await store.recapTaskReviewsIfDue(owner, () => true)).toBe(true)
    expect(await store.taskReviewStats(owner)).toMatchObject({
      stats: { lastRecap: { completedAt: now, accepted: 1, needsWork: 1 } },
    })
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('drops the recap cursor when the previous Host revokes and re-enables local review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-review-older-host-'))
  const path = join(root, 'tasks-v3.json')
  const current = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  const reopened = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => day * 40 })
  try {
    await current.save([completedTask('first'), completedTask('second')])
    await current.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await decide(current, 'first', 'accepted')
    expect(await current.recapTaskReviewsIfDue(owner, () => true)).toBe(true)
    await current.close()

    const legacy = new DatabaseSync(join(root, 'tasks-v3.sqlite'))
    try {
      const saveMode = legacy.prepare('INSERT OR REPLACE INTO task_review_mode_v1 VALUES (?, ?, ?)')
      legacy.exec('BEGIN IMMEDIATE')
      saveMode.run(owner(), 'off', 2)
      legacy.prepare('DELETE FROM task_review_sources_v1 WHERE principal_id = ?').run(owner())
      legacy.exec('COMMIT')
      saveMode.run(owner(), 'active', 3)
    } finally { legacy.close() }

    expect(await reopened.taskReviewStats(owner)).not.toHaveProperty('stats.lastRecap')
    await decide(reopened, 'second', 'needs-work')
    expect(await reopened.recapTaskReviewsIfDue(owner, () => true)).toBe(true)
    expect(await reopened.taskReviewStats(owner)).toMatchObject({
      stats: { revision: 3, lastRecap: { accepted: 0, needsWork: 1 } },
    })
  } finally {
    await current.close()
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})
