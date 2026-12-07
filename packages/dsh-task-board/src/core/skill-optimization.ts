import {
  evaluationText, isEvaluationKey, isEvaluationModel, parseSkillEvaluationFreezeInput, SKILL_AUTOMATIC_MIN_CASES,
  type SkillEvaluationAutomaticRelease, type SkillEvaluationCase, type SkillEvaluationCaseDigest,
} from './skill-evaluation.ts'

export const TASK_SKILL_OPTIMIZATION_PATH = '/api/dsh-task-board/v3/skill-optimization'
export const SKILL_OPTIMIZATION_REPETITIONS = 2

export interface SkillOptimizationInput {
  id: string
  name: string
  version: number
  digest: string
  provider: string
  model: string
  cases: SkillEvaluationCase[]
  approved: true
}

export interface SkillOptimizationPlan extends SkillOptimizationInput {
  caseDigests: SkillEvaluationCaseDigest[]
  expectedReleaseRevision: number
  reviewRevision: number
  reflectionEvaluationId: string
  authorizationKey: string
}

export interface SkillOptimizationStatus {
  id: string
  name: string
  version: number
  provider: string
  model: string
  state: 'queued' | 'running' | 'completed' | 'interrupted' | 'cancelled'
  maxRequests: number
  createdAt: number
  expiresAt: number
  candidateVersion?: number
  release?: SkillEvaluationAutomaticRelease['kind']
}

export type SkillOptimizationCommand =
  | { kind: 'status'; name: string; version: number }
  | { kind: 'arm'; plan: SkillOptimizationPlan }
  | { kind: 'due' | 'claim' }
  | { kind: 'check' | 'cancel'; id: string }
  | { kind: 'finish'; id: string; state: 'completed' | 'interrupted';
      candidateVersion?: number; release?: SkillEvaluationAutomaticRelease['kind'] }

export type SkillOptimizationResult =
  | { kind: 'status'; status: SkillOptimizationStatus | null }
  | { kind: 'claimed'; plan: SkillOptimizationPlan }
  | { kind: 'due' | 'allowed' | 'not-ready' | 'conflict' | 'unavailable' }

export function parseSkillOptimizationInput(value: Record<string, unknown> | undefined): SkillOptimizationInput | undefined {
  if (value === undefined) return undefined
  const tagged = Object.hasOwn(value, 'kind')
  if (Object.keys(value).length !== 8 + Number(tagged) || (tagged && value.kind !== 'arm')) return undefined
  const { id, name, version, digest, provider, model, cases, approved } = value
  if (!isEvaluationKey(id) || !isEvaluationKey(provider) || !isEvaluationModel(model)) return undefined
  const frozen = parseSkillEvaluationFreezeInput({
    kind: 'freeze-holdout', name, baselineVersion: version, baselineDigest: digest, cases, approved, grader: 'calendar-ics',
  })
  if (!frozen || frozen.cases.length < SKILL_AUTOMATIC_MIN_CASES ||
    new Set(frozen.cases.map(fixture => evaluationText(fixture.input))).size !== frozen.cases.length) return undefined
  return {
    id, name: frozen.name, version: frozen.baselineVersion, digest: frozen.baselineDigest, provider, model,
    cases: frozen.cases, approved: true,
  }
}
