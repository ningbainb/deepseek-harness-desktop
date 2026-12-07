import { isSkillDraftName } from './skill-candidates.ts'
import { isEvaluationKey, isEvaluationVersion, type SkillEvaluationUsage } from './skill-evaluation.ts'

export const TASK_SKILL_RELEASES_PATH = '/api/dsh-task-board/v3/skill-releases'
export type SkillReleaseAction = 'enable' | 'restore' | 'disable'

export interface SkillReleaseInput {
  id: string
  action: SkillReleaseAction
  name: string
  version: number
  digest: string
  expectedRevision: number
  approved: true
  trackUsage?: true
}

export interface SkillReleaseReference {
  name: string
  version: number
  digest: string
  revision: number
  description: string
}

export interface SkillReleaseEvent {
  id: string
  action: SkillReleaseAction
  revision: number
  version: number
  fromVersion: number | null
  toVersion: number | null
  evaluationId: string | null
  createdAt: number
  automatic?: 'trial' | 'rollback' | 'pause'
}

export interface SkillTrialUseEvidence {
  id: string
  references: Omit<SkillReleaseReference, 'description'>[]
  inputIds: string[]
  inputRequestIds: string[]
  startedAt: number
  finishedAt: number
  outcome: 'completed' | 'failed' | 'cancelled'
  provider: string
  model: string
  usage?: SkillEvaluationUsage
}

export interface SkillTrialUseSummary {
  recording: boolean
  calls: number
  completed: number
  failed: number
  cancelled: number
  accepted: number
  needsWork: number
}

export interface SkillReleaseState {
  revision: number
  current: SkillReleaseReference | null
  activatedBefore: boolean
  eligibleEvaluationId: string | null
  history: SkillReleaseEvent[]
  usage?: SkillTrialUseSummary
  automaticTrialSupported?: true
  automatic?: { status: 'trial' | 'stable'; accepted: number; needsWork: number }
}

export interface SkillReleaseGrowth {
  current: { name: string; version: number; status: 'trial' | 'stable'; accepted?: number; needsWork?: number }[]
  recovery: { name: string; fromVersion: number; toVersion: number | null; occurredAt: number }[]
}

export type SkillReleaseCommand =
  | { kind: 'state'; name: string; version: number }
  | { kind: 'growth' }
  | { kind: 'transition'; input: SkillReleaseInput }
  | { kind: 'auto-start'; evaluationId: string; optimizationId?: string }
  | { kind: 'observe'; sessionId: string; evidence: SkillTrialUseEvidence }
  | { kind: 'catalog' }
  | { kind: 'resolve'; reference: Omit<SkillReleaseReference, 'description'> }

export type SkillReleaseResult =
  | { kind: 'state'; state: SkillReleaseState }
  | { kind: 'growth'; growth: SkillReleaseGrowth }
  | { kind: 'transitioned' | 'replayed'; event: SkillReleaseEvent }
  | { kind: 'catalog'; skills: SkillReleaseReference[] }
  | { kind: 'definition'; skill: SkillReleaseReference; body: string }
  | { kind: 'observed'; skillReleaseChanged?: true }
  | { kind: 'conflict' | 'evidence-required' | 'unavailable' }

export function parseSkillReleaseInput(value: Record<string, unknown> | undefined): SkillReleaseInput | undefined {
  if (!value) return undefined
  const recordsUsage = Object.hasOwn(value, 'trackUsage')
  if (Object.keys(value).length !== (recordsUsage ? 8 : 7)) return undefined
  const { id, action, name, version, digest, expectedRevision, approved, trackUsage } = value
  if (recordsUsage && (trackUsage !== true || action === 'disable')) return undefined
  if (!isEvaluationKey(id) || !isSkillDraftName(name) || !isEvaluationVersion(version) || approved !== true
    || typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)
    || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || (action !== 'enable' && action !== 'restore' && action !== 'disable')) return undefined
  return { id, action, name, version, digest, expectedRevision, approved, ...(trackUsage === true ? { trackUsage } : {}) }
}
