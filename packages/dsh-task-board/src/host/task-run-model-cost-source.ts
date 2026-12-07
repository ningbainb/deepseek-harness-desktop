import type { DelegatedCostEstimate } from '../core/delegated-cost.ts'
import type { RunFeedbackChange, RunFeedbackKey } from '../core/run-feedback.ts'
import type { ExecutionRecord, TaskRecord } from '../core/tasks.ts'

export interface TaskRunModelSourceIdentity extends RunFeedbackKey {
  sessionId: string
  scope: string
}

export interface TaskRunModelAnchor extends TaskRunModelSourceIdentity {
  owner: string
  messageId: string
}

export interface AcceptedTaskRunModelCost {
  sessionId: string
  messageId: string
  controller: DelegatedCostEstimate
}

export type AcceptedTaskRunModelCostProof = Pick<RunFeedbackChange, 'sourceVersion' | 'revision'>

export function executionForModelReceipt(tasks: readonly TaskRecord[], key: RunFeedbackKey): ExecutionRecord | undefined {
  const matches = tasks.filter(task => task.id === key.taskId)
  if (matches.length !== 1) return undefined
  const executions = matches[0]!.executions.filter(execution => execution.id === key.executionId)
  return executions.length === 1 ? executions[0] : undefined
}

export function modelReceiptScope(execution: ExecutionRecord): string | undefined {
  const { startedAt, workspaceId, promptDigest, turnBoundary } = execution
  if (!Number.isSafeInteger(startedAt) || !workspaceId || !promptDigest || !/^[a-f0-9]{64}$/u.test(promptDigest) || !turnBoundary) {
    return undefined
  }
  const kind = 'seq' in turnBoundary ? 'seq' : 'count'
  const position = 'seq' in turnBoundary ? turnBoundary.seq : turnBoundary.count
  if (!Number.isSafeInteger(position) || position < 0) return undefined
  return JSON.stringify([startedAt, workspaceId, promptDigest, kind, position])
}

export function isRunningModelReceiptExecution(execution: ExecutionRecord): boolean {
  return execution.result === undefined && execution.endedAt === undefined && execution.finishedAt === undefined
}
