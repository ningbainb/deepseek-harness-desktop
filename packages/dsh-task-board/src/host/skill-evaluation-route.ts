import { createHash } from 'node:crypto'
import { parseCalendarEvaluationToolArguments, readCalendarEvaluationOutput, type CalendarEvent } from '../core/skill-calendar-evaluation.ts'
import { isSkillDraftName, type SkillCandidate } from '../core/skill-candidates.ts'
import { calendarReflectionFailure } from '../core/skill-reflection.ts'
import {
  evaluationCallCount, evaluationText, evaluationTrial, isEvaluationKey, isEvaluationModel, isEvaluationVersion,
  parseSkillEvaluationFreezeInput, parseSkillEvaluationInput,
  SKILL_EVALUATION_MAX_CASES, SKILL_EVALUATION_MAX_TEXT,
  SKILL_EVALUATION_LEASE_MS, SKILL_EVALUATION_MAX_OUTPUT_TOKENS, SKILL_EVALUATION_TRIAL_MS, TASK_SKILL_EVALUATIONS_PATH,
  type SkillEvaluationAutomaticRelease, type SkillEvaluationCase, type SkillEvaluationCaseDigest, type SkillEvaluationGrader,
  type SkillEvaluationInput, type SkillEvaluationOutcome, type SkillEvaluationPlan, type SkillEvaluationResult, type SkillEvaluationUsage,
} from '../core/skill-evaluation.ts'
import { writeJson } from './private-json-response.ts'
import { isTrustedReviewRequest, readReviewObject } from './run-feedback-route.ts'
import { gradeEpub, type SkillEvaluationEpubPreview } from './skill-epub-evaluation.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'
import type { WebRoute } from './v3-routes.ts'

export interface SkillEvaluationCompletion {
  outcome: SkillEvaluationOutcome
  text?: string
  calendarArguments?: string
  epubArguments?: string
  usage?: SkillEvaluationUsage
  controlsDigest?: string
}

export type SkillEvaluationCall = (sample: {
  prompt: string; skill?: string; signal: AbortSignal; grader?: SkillEvaluationGrader
  canDispatch?: () => boolean | Promise<boolean>
}) => Promise<SkillEvaluationCompletion>

export type SkillEvaluationCalendarPreview = (events: readonly CalendarEvent[], filename?: string) => string

export interface SkillEvaluationModel {
  artifactGraders?: readonly SkillEvaluationGrader[]
  providers(): string[]
  models(provider: string): Promise<string[]>
  authorizationKey?(provider: string, model: string): string | undefined
  prepare(provider: string, model: string, maxOutputTokens: number, signal: AbortSignal): Promise<{
    invalidated: AbortSignal
    authorizationKey?: string
    complete: SkillEvaluationCall
  }>
}

export interface SkillEvaluationAutomation {
  ready(): boolean
  changed(): void
}

type EvaluationResult = SkillEvaluationResult & { automaticRelease?: SkillEvaluationAutomaticRelease }

// An escaped JSON character can take six bytes, and each fixture has two texts.
const bodyCap = SKILL_EVALUATION_MAX_CASES * SKILL_EVALUATION_MAX_TEXT * 2 * 6 + 2048
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const validCounter = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function skillEvaluationCaseDigests(cases: SkillEvaluationCase[], grader?: SkillEvaluationGrader, freezing = false): SkillEvaluationCaseDigest[] {
  return cases.map(fixture => ({
    input: digest(fixture.input), expected: digest(fixture.expected), ...(grader ? { grader } : {}),
    ...(freezing && grader === 'calendar-ics' ? { normalizedInput: digest(evaluationText(fixture.input)) } : {}),
  }))
}

function gradeCalendar(args: string | undefined, preview: SkillEvaluationCalendarPreview | undefined) {
  if (typeof args !== 'string' || !preview) return undefined
  const input = parseCalendarEvaluationToolArguments(args)
  if (!input) return undefined
  try {
    const ics = preview(input.events, input.filename)
    const output = readCalendarEvaluationOutput(ics)
    if (output !== undefined) return { output, artifactDigest: digest(ics) }
  } catch { /* A failed preview is unmatched and cannot authorize a release. */ }
  return undefined
}

function providerUsage(usage: SkillEvaluationUsage | undefined): SkillEvaluationUsage | undefined {
  if (usage === undefined || !validCounter(usage.inputTokens) || !validCounter(usage.outputTokens)) return undefined
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage
  return { inputTokens, outputTokens, ...(validCounter(totalTokens) ? { totalTokens } : {}),
    ...(validCounter(cacheReadTokens) ? { cacheReadTokens } : {}), ...(validCounter(cacheWriteTokens) ? { cacheWriteTokens } : {}),
    ...(validCounter(reasoningTokens) ? { reasoningTokens } : {}) }
}

interface BackgroundSkillEvaluation {
  authorizationKey: string
  canDispatch(): boolean | Promise<boolean>
}

interface SkillEvaluationArtifacts {
  calendar?: SkillEvaluationCalendarPreview
  epub?: SkillEvaluationEpubPreview
}

export async function runEvaluation(
  store: Pick<HostTaskStoreV3, 'skillEvaluations' | 'skillReleases'>, model: SkillEvaluationModel, input: SkillEvaluationInput,
  principal: string, owner: () => string | undefined, candidate: SkillCandidate, baseline: SkillCandidate | undefined,
  signal: AbortSignal, automation: SkillEvaluationAutomation | undefined, artifacts: SkillEvaluationArtifacts,
  background?: BackgroundSkillEvaluation,
): Promise<EvaluationResult> {
  const authorization = background ? { optimizationId: input.id } : {}
  const plan: SkillEvaluationPlan = {
    name: candidate.name, version: candidate.version, candidateDigest: candidate.digest,
    baselineVersion: input.baselineVersion, baselineDigest: baseline?.digest ?? null,
    provider: input.provider, model: input.model, repetitions: input.repetitions,
    maxOutputTokens: SKILL_EVALUATION_MAX_OUTPUT_TOKENS,
    caseDigests: skillEvaluationCaseDigests(input.cases, input.grader),
    ...(input.grader ? { grader: input.grader } : {}),
    ...(input.automaticTrial ? { automaticTrial: input.automaticTrial } : {}),
  }
  const finish = async (result: SkillEvaluationResult, evaluated: AbortSignal): Promise<EvaluationResult> => {
    if (!input.automaticTrial || !automation || result.kind !== 'report' || result.report.status !== 'completed') return result
    if (background && !await background.canDispatch()) return { ...result, automaticRelease: { kind: 'unavailable' } }
    const releaseOwner = () => !evaluated.aborted && automation.ready() ? owner() : undefined
    const activation = await store.skillReleases(releaseOwner, { kind: 'auto-start', evaluationId: result.report.id, ...authorization })
      .catch(() => ({ kind: 'unavailable' as const }))
    const { kind } = activation
    if (kind === 'transitioned') automation.changed()
    return { ...result, automaticRelease: {
      kind: kind === 'transitioned' || kind === 'replayed' || kind === 'conflict' || kind === 'evidence-required' ? kind : 'unavailable',
    } }
  }
  const reservation = await store.skillEvaluations(owner, { kind: 'begin', id: input.id, plan, holdout: input.holdout, ...authorization })
  if (reservation.kind !== 'created') return finish(reservation, signal)

  // Recording an already admitted call survives cancellation. New calls still
  // check live access, connection state and the worker's persistent reservation.
  const ledgerOwner = () => principal
  const interrupt = () => store.skillEvaluations(ledgerOwner, { kind: 'interrupt', id: input.id })
  // Release unused capacity as soon as the run stops, even if the provider has
  // yet to return an admitted call's usage.
  const onAbort = () => { void interrupt().catch(() => {}) }
  const prepareSignal = AbortSignal.any([signal, AbortSignal.timeout(SKILL_EVALUATION_TRIAL_MS)])
  prepareSignal.addEventListener('abort', onAbort, { once: true })
  let run = signal
  try {
    if (prepareSignal.aborted || owner() === undefined) return await interrupt()
    if (input.automaticTrial) {
      const release = await store.skillReleases(
        () => !prepareSignal.aborted && automation?.ready() ? owner() : undefined,
        { kind: 'state', name: candidate.name, version: candidate.version },
      )
      if (release.kind !== 'state' || release.state.revision !== input.automaticTrial.expectedRevision
        || release.state.current?.version !== input.baselineVersion || release.state.current.digest !== baseline?.digest
        || candidate.latestVersion !== candidate.version) {
        return { ...await interrupt(), automaticRelease: { kind: release.kind === 'state' ? 'conflict' : 'unavailable' } }
      }
    }
    if (prepareSignal.aborted || owner() === undefined || (background && !await background.canDispatch())) return await interrupt()
    const prepared = await model.prepare(input.provider, input.model, plan.maxOutputTokens, prepareSignal)
    prepareSignal.removeEventListener('abort', onAbort)
    if (prepareSignal.aborted || (background && prepared.authorizationKey !== background.authorizationKey)) return await interrupt()
    run = AbortSignal.any([signal, prepared.invalidated])
    run.addEventListener('abort', onAbort, { once: true })
    const dispatchOwner = () => run.aborted ? undefined : owner()
    const canDispatch = async () => dispatchOwner() !== undefined
      && (background === undefined || await background.canDispatch()) && dispatchOwner() !== undefined
    const callCount = evaluationCallCount(input.cases.length, input.repetitions)
    for (let ordinal = 0; ordinal < callCount; ++ordinal) {
      if (!await canDispatch()) break
      const trial = evaluationTrial(plan, ordinal)
      const fixture = input.cases[trial.caseIndex]!
      const admitted = await store.skillEvaluations(dispatchOwner, { kind: 'dispatch', id: input.id, ordinal, ...authorization })
      if (admitted.kind === 'report') return await finish(admitted, run)
      if (admitted.kind !== 'admitted' || dispatchOwner() === undefined) break

      const timer = performance.now()
      const timeout = AbortSignal.timeout(SKILL_EVALUATION_TRIAL_MS)
      const attempt = AbortSignal.any([run, timeout])
      timeout.addEventListener('abort', onAbort, { once: true })
      let result: SkillEvaluationCompletion
      let artifact: { output: string; artifactDigest: string } | undefined
      try {
        try {
          result = await prepared.complete({ prompt: fixture.input, skill: trial.variant === 'candidate' ? candidate.body : baseline?.body,
            signal: attempt, canDispatch, ...(input.grader ? { grader: input.grader } : {}) })
        } catch { result = { outcome: attempt.aborted ? 'cancelled' : 'failed' } }
        if (result.outcome === 'stop' && !attempt.aborted && owner() !== undefined) {
          if (input.grader === 'calendar-ics') artifact = gradeCalendar(result.calendarArguments, artifacts.calendar)
          if (input.grader === 'book-epub') artifact = await gradeEpub(result.epubArguments, artifacts.epub, attempt, () => owner() !== undefined)
        }
      } finally { timeout.removeEventListener('abort', onAbort) }
      const output = input.grader ? artifact?.output
        : typeof result.text === 'string' ? evaluationText(result.text) : undefined
      // A frozen comparison contributes only verdicts and metering.
      const reflection = input.grader === 'calendar-ics' && artifact && !input.holdout && trial.variant === 'candidate'
        ? { inputDigest: digest(evaluationText(fixture.input)), failure: calendarReflectionFailure(artifact.output, fixture.expected) }
        : undefined
      const usage = providerUsage(result.usage)
      const observed = await store.skillEvaluations(ledgerOwner, { kind: 'observe', id: input.id, observation: {
        ...trial, outcome: result.outcome, matched: result.outcome === 'stop' && output === fixture.expected,
        ...(output === undefined ? {} : { outputDigest: digest(output) }),
        ...(artifact ? { artifactDigest: artifact.artifactDigest } : {}),
        ...(reflection ? { reflection } : {}),
        ...(result.controlsDigest === undefined ? {} : { controlsDigest: result.controlsDigest }),
        durationMs: Math.round(performance.now() - timer), ...(usage === undefined ? {} : { usage }),
      } })
      if (observed.kind !== 'report') break
      if (observed.report.status !== 'running') return await finish(observed, attempt)
      if (attempt.aborted) break
    }
  } catch { /* A committed run remains visible even when its provider cannot start. */ }
  finally {
    prepareSignal.removeEventListener('abort', onAbort)
    run.removeEventListener('abort', onAbort)
  }
  return interrupt()
}

export function makeTaskBoardSkillEvaluationRoute(
  store: HostTaskStoreV3,
  reviewOwner: () => string | undefined,
  resolveModel: () => SkillEvaluationModel | undefined,
  automation?: SkillEvaluationAutomation,
  resolveCalendarPreview?: () => SkillEvaluationCalendarPreview | undefined,
  resolveEpubPreview?: () => SkillEvaluationEpubPreview | undefined,
): WebRoute {
  return {
    kind: 'exact', path: TASK_SKILL_EVALUATIONS_PATH,
    async handler(request, response, peer): Promise<void> {
      if (peer?.principal.kind !== 'owner' || !isTrustedReviewRequest(request)) return writeJson(response, 403, { code: 'forbidden' })
      if (request.method !== 'GET' && request.method !== 'POST') return writeJson(response, 405, { code: 'method-not-allowed' })
      const principal = reviewOwner()
      if (principal === undefined) return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
      const owner = () => reviewOwner() === principal ? principal : undefined
      const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams
      if (request.method === 'GET') {
        if (query.get('holdout') === '1') {
          const name = query.get('name')
          const baselineVersion = Number(query.get('baselineVersion'))
          if (!isSkillDraftName(name) || !isEvaluationVersion(baselineVersion)) {
            return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
          }
          const result = await store.skillEvaluations(owner, { kind: 'get-holdout', name, baselineVersion })
          return result.kind === 'holdout' ? writeJson(response, 200, { holdout: result.holdout })
            : writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
        }
        const provider = query.get('provider')
        if (query.get('catalog') === 'providers' || provider !== null) {
          const model = resolveModel()
          if (model === undefined) return writeJson(response, 503, { code: 'skill-evaluation-unavailable' })
          if (provider === null) return writeJson(response, 200, { providers: model.providers().filter(isEvaluationKey) })
          if (!isEvaluationKey(provider) || !model.providers().includes(provider)) return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
          try {
            const models = (await model.models(provider)).filter(isEvaluationModel)
            return owner() === undefined ? writeJson(response, 404, { code: 'skill-evaluation-unavailable' }) : writeJson(response, 200, { models })
          } catch { return writeJson(response, 503, { code: 'skill-evaluation-unavailable' }) }
        }
        const name = query.get('name')
        const version = Number(query.get('version'))
        const offset = Number(query.get('offset') ?? 0)
        if (!isSkillDraftName(name) || !isEvaluationVersion(version) || !Number.isSafeInteger(offset) || offset < 0) {
          return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
        }
        const result = await store.skillEvaluations(owner, { kind: 'list', name, version, offset })
        if (result.kind !== 'list') return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
        const { kind: _, ...page } = result
        return writeJson(response, 200, page)
      }
      const payload = await readReviewObject(request, bodyCap)
      if (payload?.kind === 'freeze-holdout') {
        const input = parseSkillEvaluationFreezeInput(payload)
        if (!input) return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
        if (request.aborted || response.destroyed) return
        const result = await store.skillEvaluations(owner, { kind: 'freeze-holdout', name: input.name,
          baselineVersion: input.baselineVersion, baselineDigest: input.baselineDigest, caseDigests: skillEvaluationCaseDigests(input.cases, input.grader, true) })
        if (response.destroyed) return
        if (result.kind === 'holdout') return writeJson(response, 200, { holdout: result.holdout })
        if (result.kind === 'version-changed') return writeJson(response, 409, { code: 'skill-evaluation-version-changed' })
        if (result.kind === 'holdout-conflict') return writeJson(response, 409, { code: 'skill-evaluation-holdout-conflict' })
        return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
      }
      const input = parseSkillEvaluationInput(payload)
      if (input === undefined) return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
      if (input.automaticTrial && !automation?.ready()) return writeJson(response, 503, { code: 'skill-runtime-unavailable' })
      const calendarPreview = input.grader === 'calendar-ics' ? resolveCalendarPreview?.() : undefined
      const epubPreview = input.grader === 'book-epub' ? resolveEpubPreview?.() : undefined
      const model = resolveModel()
      if (model === undefined || (input.grader === 'calendar-ics' && !calendarPreview)
        || (input.grader === 'book-epub' && (!epubPreview || !model.artifactGraders?.includes('book-epub')))) {
        return writeJson(response, 503, { code: 'skill-evaluation-unavailable' })
      }
      if (!model.providers().includes(input.provider)) return writeJson(response, 400, { code: 'invalid-skill-evaluation' })
      const selected = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: input.version })
      if (selected.status !== 'detail') return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
      if (selected.candidate.digest !== input.digest) return writeJson(response, 409, { code: 'skill-evaluation-version-changed' })
      let baseline: SkillCandidate | undefined
      if (input.baselineVersion !== 0) {
        const previous = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: input.baselineVersion })
        if (previous.status !== 'detail') return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
        baseline = previous.candidate
      }
      if (request.aborted || response.destroyed) return
      const connection = new AbortController()
      const disconnect = () => connection.abort()
      request.once('aborted', disconnect)
      response.once('close', disconnect)
      try {
        const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(SKILL_EVALUATION_LEASE_MS)])
        const result = await runEvaluation(store, model, input, principal, owner, selected.candidate, baseline, signal, automation,
          { calendar: calendarPreview, epub: epubPreview })
        if (response.destroyed || connection.signal.aborted) return
        if (owner() === undefined) return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
        if (result.kind === 'report') return writeJson(response, 200, { report: result.report,
          ...(result.automaticRelease ? { automaticRelease: result.automaticRelease } : {}) })
        if (result.kind === 'busy') return writeJson(response, 409, { code: 'skill-evaluation-busy' })
        if (result.kind === 'budget-exhausted') {
          return writeJson(response, 429, { code: 'skill-evaluation-budget-exhausted', budget: result.budget })
        }
        if (result.kind === 'holdout-conflict') return writeJson(response, 409, { code: 'skill-evaluation-holdout-conflict' })
        if (result.kind === 'conflict') return writeJson(response, 409, { code: 'skill-evaluation-conflict' })
        if (result.kind === 'reflection-holdout-unverified') return writeJson(response, 409, { code: 'skill-reflection-holdout-unverified' })
        return writeJson(response, 404, { code: 'skill-evaluation-unavailable' })
      } finally {
        request.off('aborted', disconnect)
        response.off('close', disconnect)
      }
    },
  }
}
