import type { ExecutionRecord } from './tasks.ts'

export const TASK_RUN_FEEDBACK_PATH = '/api/dsh-task-board/v3/run-feedback'

export type RunFeedbackDecision = 'accepted' | 'needs-work' | null

export interface RunFeedbackKey {
  taskId: string
  executionId: string
}

export interface RunFeedbackExecution {
  sessionId: string
  startedAt: number
  finishedAt: number
}

export interface RunFeedbackChange {
  sourceVersion: string
  revision: number
  decision: RunFeedbackDecision
}

export interface RunFeedbackReceipt extends RunFeedbackChange, RunFeedbackExecution {
  reviewedAt: number | null
}

export function parseRunFeedbackChange(value: unknown): RunFeedbackChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { sourceVersion, revision, decision } = value as Partial<RunFeedbackChange>
  if (typeof sourceVersion !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceVersion)) return undefined
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return undefined
  if (decision !== null && decision !== 'accepted' && decision !== 'needs-work') return undefined
  return { sourceVersion, revision, decision }
}

export function reviewableExecution(execution: ExecutionRecord): RunFeedbackExecution | undefined {
  const { result, sessionId, startedAt } = execution
  const finishedAt = execution.finishedAt ?? execution.endedAt
  if (result !== 'succeeded' || sessionId === undefined || sessionId === '') return undefined
  if (!Number.isSafeInteger(startedAt) || finishedAt === undefined || !Number.isSafeInteger(finishedAt) || finishedAt < startedAt) return undefined
  return { sessionId, startedAt, finishedAt }
}
