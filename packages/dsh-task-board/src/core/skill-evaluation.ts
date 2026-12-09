import { isSkillDraftName } from './skill-candidates.ts'
import { expectedCalendarEvaluationOutput, parseCalendarEvaluationEvents } from './skill-calendar-evaluation.ts'
import { expectedEpubEvaluationOutput, parseEpubEvaluationBook } from './skill-epub-evaluation.ts'
import type { RoutineModelUsage } from './task-scheduler-contract.ts'

export const TASK_SKILL_EVALUATIONS_PATH = '/api/dsh-task-board/v3/skill-evaluations'
export const SKILL_EVALUATION_MAX_CASES = 4
export const SKILL_EVALUATION_MAX_REPETITIONS = 3
export const SKILL_AUTOMATIC_MIN_CASES = 2
export const SKILL_AUTOMATIC_MIN_REPETITIONS = 2
export const SKILL_EVALUATION_MAX_TEXT = 4096
export const SKILL_EVALUATION_MAX_OUTPUT_TOKENS = 384
export const SKILL_EVALUATION_PAGE_SIZE = 6
export const SKILL_EVALUATION_LEASE_MS = 15 * 60_000
export const SKILL_EVALUATION_TRIAL_MS = 35_000
export {
  BACKGROUND_MODEL_BUDGET_WINDOW_MS as SKILL_EVALUATION_BUDGET_WINDOW_MS,
  BACKGROUND_MODEL_REQUEST_LIMIT as SKILL_EVALUATION_REQUEST_LIMIT,
} from './task-scheduler-contract.ts'

export interface SkillEvaluationCase {
  input: string
  expected: string
}

export type SkillEvaluationGrader = 'calendar-ics' | 'book-epub'

export type SkillReflectionKind =
  | 'calendar-utc-offset'
  | 'calendar-exclusive-end'
  | 'missing-verification'
  | 'tool-error-recovery'
  | 'format-mismatch'

export interface SkillReflectionSuggestion {
  evaluationId: string
  kind: SkillReflectionKind
  supportingCases: number
}

export function isSkillEvaluationGrader(value: unknown): value is SkillEvaluationGrader {
  return value === 'calendar-ics' || value === 'book-epub'
}

export interface SkillEvaluationCaseDigest extends SkillEvaluationCase {
  grader?: SkillEvaluationGrader
  normalizedInput?: string
}

export interface SkillEvaluationHoldout {
  baselineVersion: number
  baselineDigest: string
  frozenAfterVersion: number
  frozenAt: number
  caseCount: number
  grader?: SkillEvaluationGrader
}

export interface SkillEvaluationFreezeInput {
  kind: 'freeze-holdout'
  name: string
  baselineVersion: number
  baselineDigest: string
  cases: SkillEvaluationCase[]
  approved: true
  grader?: SkillEvaluationGrader
}

export interface SkillEvaluationAutomaticTrial {
  expectedRevision: number
}

export type SkillEvaluationAutomaticRelease = { kind: 'transitioned' | 'replayed' | 'conflict' | 'evidence-required' | 'unavailable' }

export interface SkillEvaluationInput {
  id: string
  name: string
  version: number
  digest: string
  baselineVersion: number
  provider: string
  model: string
  repetitions: number
  cases: SkillEvaluationCase[]
  approved: true
  grader?: SkillEvaluationGrader
  holdout?: true
  automaticTrial?: SkillEvaluationAutomaticTrial
}

export interface SkillEvaluationPlan {
  name: string
  version: number
  candidateDigest: string
  baselineVersion: number
  baselineDigest: string | null
  provider: string
  model: string
  repetitions: number
  maxOutputTokens: number
  caseDigests: SkillEvaluationCaseDigest[]
  grader?: SkillEvaluationGrader
  holdout?: SkillEvaluationHoldout
  automaticTrial?: SkillEvaluationAutomaticTrial
}

export type SkillEvaluationVariant = 'baseline' | 'candidate'
export type SkillEvaluationOutcome = 'stop' | 'truncated' | 'failed' | 'cancelled'

export interface SkillEvaluationUsage extends RoutineModelUsage {}

export interface SkillEvaluationObservation {
  caseIndex: number
  repetition: number
  variant: SkillEvaluationVariant
  outcome: SkillEvaluationOutcome
  matched: boolean
  outputDigest?: string
  artifactDigest?: string
  reflection?: { inputDigest: string; failure?: SkillReflectionKind }
  controlsDigest?: string
  durationMs: number
  usage?: SkillEvaluationUsage
}

export interface SkillEvaluationReport {
  id: string
  plan: SkillEvaluationPlan
  status: 'running' | 'completed' | 'interrupted'
  createdAt: number
  observations: SkillEvaluationObservation[]
  unsettled: boolean
}

export interface SkillEvaluationBudget {
  limit: number
  remaining: number
  windowMs: number
}

export interface SkillEvaluationPage {
  reports: SkillEvaluationReport[]
  hasMore: boolean
  budget: SkillEvaluationBudget
  holdout?: SkillEvaluationHoldout
  eligibleHoldouts?: SkillEvaluationHoldout[]
  reflection?: SkillReflectionSuggestion
}

export type SkillEvaluationCommand =
  | { kind: 'list'; name: string; version: number; offset: number }
  | { kind: 'get-holdout'; name: string; baselineVersion: number }
  | { kind: 'freeze-holdout'; name: string; baselineVersion: number; baselineDigest: string; caseDigests: SkillEvaluationCaseDigest[] }
  | { kind: 'begin'; id: string; plan: SkillEvaluationPlan; holdout?: true; optimizationId?: string }
  | { kind: 'dispatch'; id: string; ordinal: number; optimizationId?: string }
  | { kind: 'observe'; id: string; observation: SkillEvaluationObservation }
  | { kind: 'interrupt'; id: string }

export type SkillEvaluationResult =
  | ({ kind: 'list' } & SkillEvaluationPage)
  | { kind: 'holdout'; holdout: SkillEvaluationHoldout | null }
  | { kind: 'created' | 'report'; report: SkillEvaluationReport }
  | { kind: 'budget-exhausted'; budget: SkillEvaluationBudget & { requested: number } }
  | { kind: 'admitted' | 'busy' | 'conflict' | 'holdout-conflict' | 'reflection-holdout-unverified' | 'version-changed' | 'unavailable' }

const keyPattern = /^[A-Za-z0-9._:-]{1,128}$/u
const digestPattern = /^[0-9a-f]{64}$/u

export function isEvaluationDigest(value: unknown): value is string {
  return typeof value === 'string' && digestPattern.test(value)
}

export function isEvaluationKey(value: unknown): value is string {
  return typeof value === 'string' && keyPattern.test(value)
}

export function isEvaluationModel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 && !/[\s\p{C}]/u.test(value)
}

export function isEvaluationVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function evaluationText(value: string): string {
  return value.replace(/\r\n?/gu, '\n').trim()
}

function isCaseText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= SKILL_EVALUATION_MAX_TEXT && value.trim() !== ''
    && !/[\u0000\p{Cs}]/u.test(value)
}

function evaluationCases(cases: unknown, grader: SkillEvaluationGrader | undefined): SkillEvaluationCase[] | undefined {
  if (!Array.isArray(cases) || cases.length < 1 || cases.length > SKILL_EVALUATION_MAX_CASES) return undefined
  const fixtures: SkillEvaluationCase[] = []
  for (const entry of cases as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Object.keys(entry).length !== 2) return undefined
    const { input, expected } = entry as Partial<SkillEvaluationCase>
    if (!isCaseText(input) || !isCaseText(expected)) return undefined
    if (grader === 'calendar-ics') {
      const events = parseCalendarEvaluationEvents(expected)
      if (events === undefined) return undefined
      fixtures.push({ input, expected: expectedCalendarEvaluationOutput(events) })
    } else if (grader === 'book-epub') {
      const book = parseEpubEvaluationBook(expected)
      if (book === undefined) return undefined
      fixtures.push({ input, expected: expectedEpubEvaluationOutput(book) })
    } else {
      fixtures.push({ input, expected: evaluationText(expected) })
    }
  }
  return fixtures
}

export function parseSkillEvaluationFreezeInput(value: Record<string, unknown>): SkillEvaluationFreezeInput | undefined {
  const { kind, name, baselineVersion, baselineDigest, approved, grader } = value
  if ((grader !== undefined && !isSkillEvaluationGrader(grader)) || Object.keys(value).length !== 6 + Number(grader !== undefined)
    || kind !== 'freeze-holdout' || !isSkillDraftName(name) || !isEvaluationVersion(baselineVersion)
    || !isEvaluationDigest(baselineDigest) || approved !== true) return undefined
  const cases = evaluationCases(value.cases, grader)
  return cases && { kind, name, baselineVersion, baselineDigest, cases, approved, ...(grader ? { grader } : {}) }
}

export function parseSkillEvaluationInput(value: Record<string, unknown> | undefined): SkillEvaluationInput | undefined {
  if (!value) return undefined
  const { id, name, version, digest, baselineVersion, provider, model, repetitions, approved, holdout, automaticTrial, grader } = value
  const hasAutomaticTrial = automaticTrial !== undefined
  if ((holdout !== undefined && holdout !== true)
    || (grader !== undefined && !isSkillEvaluationGrader(grader))
    || Object.keys(value).length !== 10 + Number(holdout === true) + Number(hasAutomaticTrial) + Number(grader !== undefined)) return undefined
  if (!isEvaluationKey(id) || !isSkillDraftName(name) || !isEvaluationVersion(version)
    || !isEvaluationDigest(digest)
    || (baselineVersion !== 0 && (!isEvaluationVersion(baselineVersion) || baselineVersion >= version))
    || (holdout && baselineVersion === 0)
    || !isEvaluationKey(provider) || !isEvaluationModel(model) || approved !== true
    || !isEvaluationVersion(repetitions) || repetitions > SKILL_EVALUATION_MAX_REPETITIONS) return undefined
  const cases = evaluationCases(value.cases, grader)
  if (!cases) return undefined
  let granted: SkillEvaluationAutomaticTrial | undefined
  if (hasAutomaticTrial) {
    if (!holdout || !automaticTrial || typeof automaticTrial !== 'object' || Object.keys(automaticTrial).length !== 1
      || !('expectedRevision' in automaticTrial) || !isEvaluationVersion(automaticTrial.expectedRevision)
      || new Set(cases.map(({ input }) => evaluationText(input))).size !== cases.length
      || cases.length < SKILL_AUTOMATIC_MIN_CASES
      || repetitions < SKILL_AUTOMATIC_MIN_REPETITIONS) return undefined
    granted = { expectedRevision: automaticTrial.expectedRevision }
  }
  return { id, name, version, digest, baselineVersion: baselineVersion as number, provider, model, repetitions, cases, approved,
    ...(holdout ? { holdout } : {}), ...(granted ? { automaticTrial: granted } : {}), ...(grader ? { grader } : {}) }
}

export function evaluationTrial(plan: SkillEvaluationPlan, ordinal: number): Pick<SkillEvaluationObservation, 'caseIndex' | 'repetition' | 'variant'> {
  const pair = Math.floor(ordinal / 2)
  return {
    caseIndex: pair % plan.caseDigests.length,
    repetition: Math.floor(pair / plan.caseDigests.length),
    variant: (pair + ordinal) % 2 === 0 ? 'baseline' : 'candidate',
  }
}

export function evaluationCallCount(caseCount: number, repetitions: number): number {
  return caseCount * repetitions * 2
}
