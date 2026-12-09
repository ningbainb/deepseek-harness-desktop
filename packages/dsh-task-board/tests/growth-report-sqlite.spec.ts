import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { growthReportWindow } from '../src/core/growth-report.ts'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import { createTask, settleExecution, startExecution, withSchedule } from '../src/core/tasks.ts'
import { HostDurableScheduler } from '../src/host/durable-scheduler.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

test('projects retained review decisions within the owner’s UTC day and week', async () => {
  const monday = Date.UTC(2026, 11, 7)
  const tuesday = Date.UTC(2026, 11, 8)
  let now = monday - 1000
  const root = await mkdtemp(join(tmpdir(), 'dsh-growth-report-'))
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
  const owner = () => 'report-owner'
  const other = () => 'other-owner'
  const taskId = 'review-task'
  let task = createTask({ title: 'Review task', description: '', prompt: 'Private prompt' }, now, taskId)
  for (const [index, duration] of [10, 20, 30, 40, 50].entries()) {
    const executionId = `run-${index}`
    const startedAt = now + 100 * index
    const running = startExecution(task, startedAt, executionId)
    running.execution.sessionId = 'report-session'
    task = settleExecution(running.task, executionId, 'succeeded', startedAt + duration, undefined)
  }

  async function review(executionId: string, decision: RunFeedbackDecision, reviewOwner = owner) {
    const key = { taskId, executionId }
    const current = await store.runFeedback(key, reviewOwner)
    if (current.status !== 'ok') throw new Error('Review fixture unavailable')
    const { revision, sourceVersion } = current.receipt
    expect(await store.runFeedback(key, reviewOwner, { revision, sourceVersion, decision })).toMatchObject({ status: 'ok' })
  }

  try {
    await store.save({ tasks: [task], projects: [], evidences: [] })
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await store.taskReviewStats(other, { mode: 'active', revision: 0 })
    now = tuesday - 1
    await review('run-0', 'accepted')
    now = tuesday
    await review('run-1', 'accepted')
    await review('run-2', 'needs-work')
    await review('run-3', 'accepted', other)
    now++
    await review('run-1', 'needs-work')
    await review('run-2', 'accepted')
    now++
    await review('run-4', 'accepted')
    const day = growthReportWindow('day', tuesday + 1)
    const week = growthReportWindow('week', tuesday + 1)

    expect((await store.growthReport(owner, day))?.report).toEqual({ tasks: {
      accepted: 1, needsWork: 1, firstAccepted: 1, firstReviewed: 2, acceptedDuration: { medianMs: 30, samples: 1 },
    }, trends: [{ day: '2026-12-08', accepted: 1, needsWork: 1, confirmedMemories: 0, skillReused: 0 }] })
    expect((await store.growthReport(owner, week))?.report).toEqual({ tasks: {
      accepted: 2, needsWork: 1, firstAccepted: 2, firstReviewed: 3, acceptedDuration: { medianMs: 20, samples: 2 },
    }, trends: [
      { day: '2026-12-07', accepted: 1, needsWork: 0, confirmedMemories: 0, skillReused: 0 },
      { day: '2026-12-08', accepted: 1, needsWork: 1, confirmedMemories: 0, skillReused: 0 },
    ] })
    const otherSnapshot = await store.growthReport(other, day)
    expect(otherSnapshot?.report.tasks).toMatchObject({ accepted: 1, needsWork: 0, firstAccepted: 1 })
    expect(await store.growthReport(() => undefined, day)).toBeUndefined()

    let checks = 0
    expect(await store.growthReport(() => ++checks <= 2 ? owner() : undefined, day)).toBeUndefined()
    await store.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    const pausedSnapshot = await store.growthReport(owner, day)
    expect(pausedSnapshot?.report.tasks?.accepted).toBe(1)
    expect(pausedSnapshot?.isCurrent()).toBe(true)
    const revocation = store.taskReviewStats(owner, { mode: 'off', revision: 2 })
    expect(pausedSnapshot?.isCurrent()).toBe(false)
    expect(otherSnapshot?.isCurrent()).toBe(true)
    await revocation
    expect((await store.growthReport(owner, day))?.report).toEqual({})
    await store.taskReviewStats(owner, { mode: 'active', revision: 3 })
    expect((await store.growthReport(owner, day))?.report).toEqual({})
    expect((await store.growthReport(other, day))?.report.tasks?.accepted).toBe(1)
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('counts verified Host settlements by UTC completion period and current owner permissions', async () => {
  const monday = Date.UTC(2026, 11, 7)
  const tuesday = Date.UTC(2026, 11, 8)
  let now = monday
  const root = await mkdtemp(join(tmpdir(), 'dsh-scheduled-growth-'))
  const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
  const owner = () => 'report-owner'
  const other = () => 'other-owner'
  const deniedWorkspaces = new Set<string>()
  const scheduledGrowthOwner = ({ sessionId, workspaceId }: { sessionId: string; workspaceId: string }) => {
    if (deniedWorkspaces.has(workspaceId) || workspaceId !== sessionId.replace('session-', 'workspace-')) return undefined
    return sessionId === 'session-foreign' ? other() : owner()
  }
  const canRead = (principal: string, run: Parameters<typeof scheduledGrowthOwner>[0]) => scheduledGrowthOwner(run) === principal
  const task = (id: string) => createTask({ title: 'Private task title', description: '', prompt: 'Private prompt' }, monday - 1, id)
  const scheduled = (id: string, nextRunAt: number) => withSchedule(task(id), {
    cron: '0 0 * * *', enabled: true, nextRunAt, timezone: 'UTC',
  }, monday - 1)
  const manual = settleExecution(startExecution(task('manual'), tuesday, 'manual-run').task, 'manual-run', 'succeeded', tuesday, undefined)

  let store = new HostTaskStoreV3(options)
  const scheduler = new HostDurableScheduler({
    store, now: () => now, ownerId: 'test-scheduler', scheduledGrowthOwner,
    runner: {
      taskOwnership: { requiresProject: false, requiresPrompt: true, supportedIsolationModes: ['shared-workspace'] },
      canOwnTask: ({ task }) => task.executions.length === 0,
      async run({ task, run }) {
        const id = task.id
        const outcome = id === 'failed' ? 'failed' : id === 'cancelled' ? 'cancelled' : 'succeeded'
        const sessionId = `session-${id}`
        const workspaceId = `workspace-${id}`
        return { kind: 'settled', outcome, sessionId, workspaceId, run: {
          ...run, sessionId, workspaceId, resultStatus: outcome === 'succeeded' ? 'awaiting-review' : outcome, finishedAt: now,
          runtimeProviderEvidence: { sessionCwdVerified: id !== 'unverified' },
        } }
      },
    },
  })
  try {
    await store.save({ tasks: [scheduled('yesterday', monday), scheduled('today', tuesday), scheduled('failed', tuesday),
      scheduled('cancelled', tuesday), scheduled('unverified', tuesday), scheduled('foreign', tuesday), manual], projects: [], evidences: [] })
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    await store.taskReviewStats(other, { mode: 'active', revision: 0 })
    await scheduler.tick()
    await scheduler.drain()
    now = tuesday
    await scheduler.tick()
    await scheduler.drain()

    const day = growthReportWindow('day', now)
    const week = growthReportWindow('week', now)
    const daySnapshot = await store.growthReport(owner, day, canRead)
    expect(daySnapshot?.readAutomation?.()).toEqual({ succeeded: 1, failed: 1 })
    expect((await store.growthReport(owner, week, canRead))?.readAutomation?.()).toEqual({ succeeded: 2, failed: 1 })
    expect((await store.growthReport(other, week, canRead))?.readAutomation?.()).toEqual({ succeeded: 1, failed: 0 })
    expect((await store.growthReport(owner, day))?.readAutomation?.()).toBeUndefined()
    deniedWorkspaces.add('workspace-failed')
    expect(daySnapshot?.readAutomation?.()).toEqual({ succeeded: 1, failed: 0 })
    deniedWorkspaces.clear()

    const edited = await store.load()
    const editedRun = edited.tasks.find(task => task.id === 'failed')!
    editedRun.executions[0]!.result = 'succeeded'
    editedRun.runs![0]!.resultStatus = 'awaiting-review'
    await store.save(edited)
    expect((await store.growthReport(owner, day, canRead))?.readAutomation?.()).toEqual({ succeeded: 1, failed: 1 })

    await store.taskReviewStats(owner, { mode: 'paused', revision: 1 })
    const paused = await store.load()
    paused.tasks.push(scheduled('while-paused', tuesday))
    await store.save(paused)
    await scheduler.tick()
    await scheduler.drain()
    expect((await store.load()).tasks.find(task => task.id === 'while-paused')?.executions[0]?.result).toBe('succeeded')
    expect((await store.growthReport(owner, day, canRead))?.readAutomation?.()).toEqual({ succeeded: 1, failed: 1 })

    await scheduler.dispose()
    await store.close()
    store = new HostTaskStoreV3(options)
    const reopened = await store.growthReport(owner, week, canRead)
    expect(reopened?.readAutomation?.()).toEqual({ succeeded: 2, failed: 1 })

    // Older writers can delete a task without knowing about the private table.
    const legacyWriter = new DatabaseSync(join(root, 'tasks-v3.sqlite'))
    try {
      legacyWriter.exec('BEGIN')
      legacyWriter.prepare("DELETE FROM ledger_rows WHERE kind = 'tasks' AND row_key = ?").run(JSON.stringify(['yesterday', 0]))
      legacyWriter.exec('UPDATE ledger SET revision = revision + 1; COMMIT')
    } finally { legacyWriter.close() }
    expect((await store.growthReport(owner, week, canRead))?.readAutomation?.()).toEqual({ succeeded: 1, failed: 1 })

    const revoke = store.taskReviewStats(owner, { mode: 'off', revision: 2 })
    expect(reopened?.readAutomation?.()).toBeUndefined()
    await revoke
    await store.taskReviewStats(owner, { mode: 'active', revision: 3 })
    expect((await store.growthReport(owner, week, canRead))?.readAutomation?.()).toBeUndefined()
    expect((await store.growthReport(other, week, canRead))?.readAutomation?.()).toEqual({ succeeded: 1, failed: 0 })
  } finally {
    await scheduler.dispose()
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})
