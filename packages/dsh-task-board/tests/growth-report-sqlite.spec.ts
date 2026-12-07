import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { growthReportWindow } from '../src/core/growth-report.ts'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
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
    } })
    expect((await store.growthReport(owner, week))?.report).toEqual({ tasks: {
      accepted: 2, needsWork: 1, firstAccepted: 2, firstReviewed: 3, acceptedDuration: { medianMs: 20, samples: 2 },
    } })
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
