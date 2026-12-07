export const TASK_REVIEW_STATS_PATH = '/api/dsh-task-board/v3/review-stats'

export type TaskReviewMode = 'off' | 'active' | 'paused'

export interface TaskReviewModeChange {
  mode: TaskReviewMode
  revision: number
}

export interface TaskReviewStats extends TaskReviewModeChange {
  accepted: number
  needsWork: number
}

export type TaskReviewStatsResult =
  | { status: 'unavailable' }
  | { status: 'ok' | 'conflict'; stats: TaskReviewStats }

export const EMPTY_TASK_REVIEW_STATS: Readonly<TaskReviewStats> = { mode: 'off', revision: 0, accepted: 0, needsWork: 0 }

export function isTaskReviewMode(value: unknown): value is TaskReviewMode {
  return value === 'off' || value === 'active' || value === 'paused'
}

export function parseTaskReviewModeChange(value: unknown): TaskReviewModeChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { mode, revision } = value as Partial<TaskReviewModeChange>
  return isTaskReviewMode(mode) && isCount(revision) ? { mode, revision } : undefined
}

export function parseTaskReviewStats(value: unknown): TaskReviewStats | undefined {
  const settings = parseTaskReviewModeChange(value)
  if (settings === undefined) return undefined
  const { accepted, needsWork } = value as Partial<TaskReviewStats>
  return isCount(accepted) && isCount(needsWork) ? { ...settings, accepted, needsWork } : undefined
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
