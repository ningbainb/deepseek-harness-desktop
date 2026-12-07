import { isSkillDraftName } from './skill-candidates.ts'
import type { SkillDistillationReply } from './skill-distillation.ts'

export const TASK_SKILL_AUTOMATION_PATH = '/api/dsh-task-board/v3/skill-automation'
export const MAX_PENDING_SKILL_DRAFTS = 8
export const MAX_SKILL_AUTOMATION_ATTEMPTS_PER_DAY = 2

export interface SkillAutomationSummary {
  taskId: string
  name: string
  baseVersion: number
  sourceProof: string
  createdAt: number
}

export interface SkillAutomationState {
  enabled: boolean
  revision: number
  locale: 'zh' | 'en'
  drafts: SkillAutomationSummary[]
}

export interface SkillAutomationJob {
  leaseId: string
  taskId: string
  reviewRevision: number
  locale: 'zh' | 'en'
  sourceProof: string
}

export type SkillAutomationCommand =
  | { kind: 'state' | 'due' }
  | { kind: 'settings'; enabled: boolean; revision: number; locale: 'zh' | 'en' }
  | { kind: 'preview' | 'dismiss'; taskId: string; sourceProof: string }
  | { kind: 'claim' | 'validate'; leaseId: string }
  | { kind: 'finish'; leaseId: string; outcome: 'ready' | 'skipped' | 'defer'; draft?: SkillDistillationReply }

export type SkillAutomationResult =
  | { kind: 'state' | 'conflict'; state: SkillAutomationState }
  | { kind: 'preview'; reply: SkillDistillationReply; reviewRevision: number }
  | { kind: 'job'; job: SkillAutomationJob }
  | { kind: 'due' | 'idle' | 'unavailable' | 'finished' }

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseSkillAutomationState(value: unknown): (SkillAutomationState & { available: boolean }) | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { available, enabled, revision, locale, drafts } = value as Partial<SkillAutomationState & { available: boolean }>
  if (typeof available !== 'boolean' || typeof enabled !== 'boolean' || !count(revision) || (locale !== 'zh' && locale !== 'en')
    || !Array.isArray(drafts) || drafts.length > MAX_PENDING_SKILL_DRAFTS) return undefined
  const parsed: SkillAutomationSummary[] = []
  for (const row of drafts) {
    if (row === null || typeof row !== 'object') return undefined
    const { taskId, name, baseVersion, sourceProof, createdAt } = row
    if (typeof taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(taskId) || !isSkillDraftName(name)
      || !count(baseVersion) || !count(createdAt) || typeof sourceProof !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceProof)) return undefined
    parsed.push({ taskId, name, baseVersion, sourceProof, createdAt })
  }
  return { available, enabled, revision, locale, drafts: parsed }
}
