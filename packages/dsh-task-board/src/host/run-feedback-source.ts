import { createHash } from 'node:crypto'
import { reviewableExecution, type RunFeedbackExecution, type RunFeedbackKey, type RunFeedbackReceipt } from '../core/run-feedback.ts'
import type { TaskRecord } from '../core/tasks.ts'

export interface RunFeedbackSource extends RunFeedbackKey, RunFeedbackExecution {
  sourceVersion: string
  workspaceId?: string
  promptDigest?: string
}

export type RunFeedbackResult =
  | { status: 'unavailable' }
  | { status: 'ok'; receipt: RunFeedbackReceipt; skillReleaseChanged?: true }
  | { status: 'conflict'; receipt: RunFeedbackReceipt }

export function resolveRunFeedbackSource(tasks: readonly TaskRecord[], key: RunFeedbackKey): RunFeedbackSource | undefined {
  const matches = tasks.filter(task => task.id === key.taskId)
  if (matches.length !== 1) return undefined
  const executions = matches[0]!.executions.filter(execution => execution.id === key.executionId)
  if (executions.length !== 1) return undefined
  const execution = executions[0]!
  const settled = reviewableExecution(execution)
  if (settled === undefined) return undefined
  const { sessionId, startedAt, finishedAt } = settled
  const sourceVersion = createHash('sha256')
    .update(JSON.stringify([key.taskId, key.executionId, sessionId, startedAt, finishedAt]))
    .digest('hex')
  return { taskId: key.taskId, executionId: key.executionId, sessionId, startedAt, finishedAt, sourceVersion,
    workspaceId: execution.workspaceId, promptDigest: execution.promptDigest }
}

export function emptyRunFeedback(source: RunFeedbackSource): RunFeedbackReceipt {
  const { sourceVersion, sessionId, startedAt, finishedAt } = source
  return { sourceVersion, sessionId, startedAt, finishedAt, revision: 0, decision: null, reviewedAt: null }
}
