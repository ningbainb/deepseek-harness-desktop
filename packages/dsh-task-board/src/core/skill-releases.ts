import { isSkillDraftName } from './skill-candidates.ts'
import { isEvaluationKey, isEvaluationVersion } from './skill-evaluation.ts'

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
}

export interface SkillReleaseState {
  revision: number
  current: SkillReleaseReference | null
  activatedBefore: boolean
  eligibleEvaluationId: string | null
  history: SkillReleaseEvent[]
}

export type SkillReleaseCommand =
  | { kind: 'state'; name: string; version: number }
  | { kind: 'transition'; input: SkillReleaseInput }
  | { kind: 'catalog' }
  | { kind: 'resolve'; reference: Omit<SkillReleaseReference, 'description'> }

export type SkillReleaseResult =
  | { kind: 'state'; state: SkillReleaseState }
  | { kind: 'transitioned' | 'replayed'; event: SkillReleaseEvent }
  | { kind: 'catalog'; skills: SkillReleaseReference[] }
  | { kind: 'definition'; skill: SkillReleaseReference; body: string }
  | { kind: 'conflict' | 'evidence-required' | 'unavailable' }

export function parseSkillReleaseInput(value: Record<string, unknown> | undefined): SkillReleaseInput | undefined {
  if (!value || Object.keys(value).length !== 7) return undefined
  const { id, action, name, version, digest, expectedRevision, approved } = value
  if (!isEvaluationKey(id) || !isSkillDraftName(name) || !isEvaluationVersion(version) || approved !== true
    || typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)
    || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || (action !== 'enable' && action !== 'restore' && action !== 'disable')) return undefined
  return { id, action, name, version, digest, expectedRevision, approved }
}
