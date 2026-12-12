import { isSkillDraftName, type SkillCandidateSummary } from './skill-candidates.ts'
import { parseRhythm, type WorkRhythm } from './work-rhythm.ts'

export const TASK_REVIEW_STATS_PATH = '/api/dsh-task-board/v3/review-stats'
export const TASK_REVIEW_OPPORTUNITIES_PATH = `${TASK_REVIEW_STATS_PATH}?opportunities=1`
export const TASK_SKILL_DRAFT_PATH = '/api/dsh-task-board/v3/skill-draft'
export const MAX_REPEATED_TASK_REVIEWS = 10

export type TaskReviewMode = 'off' | 'active' | 'paused'

export interface TaskReviewModeChange {
  mode: TaskReviewMode
  revision: number
}

export interface TaskReviewCounts {
  accepted: number
  needsWork: number
}

export interface TaskReviewRecap extends TaskReviewCounts {
  completedAt: number
}

export interface RepeatedTaskReview {
  taskId: string
  accepted: number
  skillOpportunity?: SkillOpportunity
}

export interface SkillOpportunity {
  accepted: number
  candidate?: Pick<SkillCandidateSummary, 'name' | 'version' | 'digest'>
}

export interface TaskReviewStats extends TaskReviewModeChange, TaskReviewCounts {
  rhythms?: WorkRhythm[]
  followUpTasks?: string[]
  followUpRuns?: Array<{ taskId: string; eventId: string }>
  reassessed?: number
  firstReviews?: TaskReviewCounts
  acceptedDuration?: { medianMs: number; samples: number }
  lastRecap?: TaskReviewRecap
  repeatedTasks?: RepeatedTaskReview[]
  canExportSkillDraft?: boolean
  hasSkillCandidates?: boolean
  canSaveSkillCandidate?: boolean
  canDistillSkill?: boolean
  supportsSkillAutomation?: boolean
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
  const { accepted, needsWork, firstReviews, acceptedDuration, lastRecap, repeatedTasks, canExportSkillDraft, hasSkillCandidates,
    canSaveSkillCandidate, canDistillSkill, supportsSkillAutomation } = value as Partial<TaskReviewStats>
  if (!isCount(accepted) || !isCount(needsWork)) return undefined
  const first = settings.mode !== 'off' && firstReviews && isCount(firstReviews.accepted) && isCount(firstReviews.needsWork)
    && isCount(firstReviews.accepted + firstReviews.needsWork) && firstReviews.accepted + firstReviews.needsWork > 0
    ? { accepted: firstReviews.accepted, needsWork: firstReviews.needsWork }
    : undefined
  const duration = settings.mode !== 'off' && acceptedDuration && isCount(acceptedDuration.medianMs)
    && isCount(acceptedDuration.samples) && acceptedDuration.samples > 0 && acceptedDuration.samples <= accepted
    ? { medianMs: acceptedDuration.medianMs, samples: acceptedDuration.samples }
    : undefined
  const recap = lastRecap && isCount(lastRecap.completedAt) && isCount(lastRecap.accepted) && isCount(lastRecap.needsWork)
    ? { completedAt: lastRecap.completedAt, accepted: lastRecap.accepted, needsWork: lastRecap.needsWork }
    : undefined
  const repeats = Array.isArray(repeatedTasks) && repeatedTasks.length <= MAX_REPEATED_TASK_REVIEWS
    ? repeatedTasks.flatMap(row => {
      const taskId = row?.taskId
      const count = row?.accepted
      if (typeof taskId !== 'string' || taskId.length === 0 || taskId.length > 128 || !isCount(count) || count < 2) return []
      const skillOpportunity = settings.mode === 'active' ? parseSkillOpportunity(row.skillOpportunity, count) : undefined
      return [{ taskId, accepted: count, ...(skillOpportunity === undefined ? {} : { skillOpportunity }) }]
    })
    : []
  const rawRhythms = (value as Partial<TaskReviewStats>).rhythms
  const { followUpTasks: rawFollowUps, followUpRuns: rawRuns, reassessed } = value as Partial<TaskReviewStats>
  const followUps = settings.mode === 'active' && Array.isArray(rawFollowUps)
    ? [...new Set(rawFollowUps.slice(0, Math.min(10, needsWork)).filter(id => typeof id === 'string' && id.length && id.length <= 128))]
    : []
  const followUpRuns = settings.mode === 'active' && Array.isArray(rawRuns)
    ? rawRuns.slice(0, 10).flatMap(row => row && followUps.includes(row.taskId)
      && typeof row.eventId === 'string' && row.eventId.length > 0 && row.eventId.length <= 128
      ? [{ taskId: row.taskId, eventId: row.eventId }] : []) : undefined
  const rhythms = settings.mode === 'active' && Array.isArray(rawRhythms)
    ? rawRhythms.slice(0, 3).flatMap(item => parseRhythm(item) ?? []).filter(item => item.days <= accepted)
    : []
  return {
    ...settings, accepted, needsWork,
    ...(followUps.length ? { followUpTasks: followUps } : {}),
    ...(followUpRuns !== undefined ? { followUpRuns } : {}),
    ...(first && isCount(reassessed) && reassessed && reassessed <= Math.min(first.needsWork, accepted) ? { reassessed } : {}),
    ...(rhythms.length ? { rhythms } : {}),
    ...(first === undefined ? {} : { firstReviews: first }),
    ...(duration === undefined ? {} : { acceptedDuration: duration }),
    ...(recap === undefined ? {} : { lastRecap: recap }),
    ...(hasSkillCandidates === true ? { hasSkillCandidates: true } : {}),
    ...(canSaveSkillCandidate === true ? { canSaveSkillCandidate: true } : {}),
    ...(settings.mode === 'active' && canDistillSkill === true ? { canDistillSkill: true } : {}),
    ...(supportsSkillAutomation === true ? { supportsSkillAutomation: true } : {}),
    ...(settings.mode === 'off' || repeats.length === 0 ? {} : { repeatedTasks: repeats, ...(canExportSkillDraft === true ? { canExportSkillDraft } : {}) }),
  }
}

function parseSkillOpportunity(value: SkillOpportunity | undefined, accepted: number): SkillOpportunity | undefined {
  if (!isCount(value?.accepted) || value.accepted < 2 || value.accepted > accepted) return undefined
  if (value.candidate === undefined) return { accepted: value.accepted }
  const candidate = value.candidate
  if (!isSkillDraftName(candidate?.name) || !isCount(candidate.version) || candidate.version === 0
    || typeof candidate.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(candidate.digest)) return undefined
  return { accepted: value.accepted, candidate: { name: candidate.name, version: candidate.version, digest: candidate.digest } }
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
