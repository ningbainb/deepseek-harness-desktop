export const TASK_SKILL_CANDIDATES_PATH = '/api/dsh-task-board/v3/skill-candidates'
export const SKILL_CANDIDATE_PAGE_SIZE = 20

export interface SkillDraftInput {
  name: string
  description: string
  body: string
}

export interface SkillCandidateSummary {
  taskId: string
  name: string
  version: number
  createdAt: number
  description: string
  reason: string
  digest: string
  sourceCount: number
}

export interface SkillCandidateSource {
  executionId: string
  sourceVersion: string
  reviewRevision: number
}

export interface SkillCandidate extends SkillCandidateSummary {
  latestVersion: number
  manifest: string
  body: string
  sources: SkillCandidateSource[]
}

export interface SkillCandidatePage {
  versions: SkillCandidateSummary[]
  hasMore: boolean
}

export type SkillCandidateRequest =
  | { kind: 'list'; offset: number }
  | { kind: 'read'; name: string; version: number }
  | { kind: 'save'; taskId: string; revision: number; baseVersion: number; name: string;
      description: string; manifest: string; bodyOffset: number; reason: string; sourceProof?: string; reflectionEvaluationId?: string; optimizationId?: string }

export type SkillCandidateResult =
  | { status: 'page'; page: SkillCandidatePage }
  | { status: 'detail'; candidate: SkillCandidate }
  | { status: 'saved'; version: number }
  | { status: 'conflict'; currentVersion: number }
  | { status: 'review-changed' | 'unavailable' }

export function isSkillDraftName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value)
}
