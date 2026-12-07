import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { growthReportWindow, type GrowthReportPeriod, type TaskBoardGrowthReport } from '../src/core/growth-report.ts'
import { evaluationCallCount, evaluationTrial, SKILL_EVALUATION_LEASE_MS } from '../src/core/skill-evaluation.ts'
import type { SkillEvaluationCaseDigest, SkillEvaluationPlan, SkillEvaluationResult } from '../src/core/skill-evaluation.ts'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import type { SkillReleaseReference, SkillReleaseResult, SkillTrialUseEvidence } from '../src/core/skill-releases.ts'
import { createLedgerDocumentV3 } from '../src/core/store-v3.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { openSqliteEndpoint } from '../src/host/ledger-sqlite-endpoint.ts'
import { resolveRunFeedbackSource } from '../src/host/run-feedback-source.ts'
import { readSkillReflection } from '../src/host/skill-reflection-sqlite.ts'

const owner = 'local-owner'
const name = 'verify-report'
const provider = 'local-fixture'
const model = 'executed-model'
const evaluationId = 'approved-holdout'
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex')
const cases = [
  { input: digestOf('Verify the first report'), expected: digestOf('First result') },
  { input: digestOf('Verify the second report'), expected: digestOf('Second result') },
]
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function fixture(frozenCases: SkillEvaluationCaseDigest[] = cases) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-auto-trial-'))
  const path = join(root, 'ledger.sqlite')
  let endpoint = openSqliteEndpoint({ path })
  const db = new DatabaseSync(path)
  cleanups.push(() => { db.close(); endpoint.close(); rmSync(root, { recursive: true, force: true }) })
  let now = 100
  const release = (command: unknown, principal = owner): SkillReleaseResult =>
    endpoint.dispatch('skill-releases', [principal, now, command]) as SkillReleaseResult
  const evaluate = (command: unknown): SkillEvaluationResult =>
    endpoint.dispatch('skill-evaluations', [owner, now, command]) as SkillEvaluationResult
  const insertCandidate = db.prepare('INSERT INTO task_skill_candidates_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  function saveCandidate(version: number) {
    const description = "Verify the owner's private report"
    const header = "---\nname: 'verify-report'\ndescription: 'Verify the owner''s private report'\n---\n\n"
    const body = "Use the instructions from revision " + version + "."
    const manifest = header + body + '\n'
    const digest = digestOf(manifest)
    insertCandidate.run(owner, name, version, 'draft-source', now, description, 'Reviewed examples', manifest, header.length, digest)
    return { name, version, digest, body }
  }
  const baseline = saveCandidate(1)
  const firstPlan = { caseDigests: [cases[0]], repetitions: 1, candidateDigest: baseline.digest, baselineVersion: 0, baselineDigest: null }
  const firstSamples = ['baseline', 'candidate'].map(variant => ({ variant, controlsDigest: 'a'.repeat(64), outcome: 'stop', matched: true }))
  db.prepare("INSERT INTO task_skill_evaluations_v1 VALUES (?, ?, ?, 1, 1, 100, 'completed', ?, ?, NULL)")
    .run(owner, 'baseline-pair', name, JSON.stringify(firstPlan), JSON.stringify(firstSamples))
  const transition = (id: string, action: string, { version, digest } = baseline, expectedRevision = 0, trackUsage?: true) =>
    release({ kind: 'transition', input: { id, action, name, version, digest, expectedRevision, approved: true, trackUsage } })
  expect(transition('original-activation', 'enable')).toMatchObject({ kind: 'transitioned' })
  function freeze(target: Pick<typeof baseline, 'version' | 'digest'>, caseDigests: SkillEvaluationCaseDigest[]) {
    return evaluate({ kind: 'freeze-holdout', name, baselineVersion: target.version, baselineDigest: target.digest, caseDigests })
  }
  expect(freeze(baseline, frozenCases))
    .toMatchObject({ kind: 'holdout', holdout: { frozenAfterVersion: 1 } })
  const candidate = saveCandidate(2)
  const { version, digest } = candidate
  const state = (target = version) => release({ kind: 'state', name, version: target })
  const autoStart = (id = evaluationId, principal?: string) => release({ kind: 'auto-start', evaluationId: id }, principal)
  function complete(options: { id?: string; approved?: boolean; holdout?: boolean; expectedRevision?: number;
    baselineMatches?: boolean; target?: typeof candidate } = {}) {
    const { id = evaluationId, approved = true, holdout = true, expectedRevision = 1, baselineMatches = false, target = candidate } = options
    const grader = frozenCases[0]?.grader
    const cases = frozenCases.map(({ input, expected, grader }) => ({ input, expected, ...(grader ? { grader } : {}) }))
    const plan: SkillEvaluationPlan = { name, version: target.version, candidateDigest: target.digest,
      baselineVersion: 1, baselineDigest: baseline.digest, provider, model, repetitions: 2,
      caseDigests: cases, maxOutputTokens: 384, ...(grader ? { grader } : {}) }
    const begin = evaluate({ kind: 'begin', id, holdout: holdout || undefined, plan: {
      ...plan, ...(approved ? { automaticTrial: { expectedRevision } } : {}),
    } })
    if (begin.kind !== 'created') return begin
    let result: SkillEvaluationResult = begin
    for (let ordinal = 0; ordinal < evaluationCallCount(cases.length, plan.repetitions); ordinal++) {
      expect(evaluate({ kind: 'dispatch', id, ordinal })).toEqual({ kind: 'admitted' })
      const trial = evaluationTrial(plan, ordinal)
      const matched = trial.variant === 'candidate' || baselineMatches
      result = evaluate({ kind: 'observe', id, observation: {
        ...trial, outcome: 'stop', matched, controlsDigest: 'a'.repeat(64), durationMs: 10,
        outputDigest: matched ? cases[trial.caseIndex]!.expected : digestOf('Different result'),
        ...(grader === 'calendar-ics' ? { artifactDigest: digestOf('Calendar artifact') } : {}),
        usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
      } })
    }
    expect(result).toMatchObject({ kind: 'report', report: { status: 'completed' } })
    return result
  }
  function taskRuns(count: number) {
    let task = createTask({ title: 'Verify totals', description: '', prompt: 'Private report' }, now, 'run-task')
    for (let i = 1; i <= count; i++) {
      const running = startExecution(task, now + i * 20, "execution-" + i)
      running.execution.sessionId = 'owner-session'
      task = settleExecution(running.task, running.execution.id, 'succeeded', now + i * 20 + 10, undefined)
    }
    now += count * 20 + 15
    const document = createLedgerDocumentV3({ projects: [], tasks: [task], evidences: [], revision: 1, updatedAt: now })
    endpoint.dispatch('publish', [undefined, document])
    const sources = Array.from({ length: count }, (_, i) =>
      resolveRunFeedbackSource([task], { taskId: task.id, executionId: "execution-" + (i + 1) })!)
    return sources.map(source => ({
      observe(revision = 2, overrides: Partial<SkillTrialUseEvidence> = {}) {
        const reference: Omit<SkillReleaseReference, 'description'> = { name, version, digest, revision }
        const evidence: SkillTrialUseEvidence = {
          id: "use-" + source.executionId, inputIds: ["message-" + source.executionId], inputRequestIds: [source.executionId],
          references: [reference], startedAt: source.startedAt + 1, finishedAt: source.finishedAt - 1,
          outcome: 'completed', provider, model, ...overrides,
        }
        return release({ kind: 'observe', sessionId: source.sessionId, evidence })
      },
      review(decision: RunFeedbackDecision, revision = 0) {
        return endpoint.dispatch('run-feedback', [source, owner, { sourceVersion: source.sourceVersion, revision, decision }, now])
      },
    }))
  }
  function resolve(ref: { name: string; version: number; digest: string }, revision: number) {
    const { name, version, digest } = ref
    return release({ kind: 'resolve', reference: { name, version, digest, revision } })
  }
  return { db, baseline, candidate, state, transition, autoStart, complete, taskRuns, resolve, saveCandidate, freeze, evaluate,
    growthReport: (period: GrowthReportPeriod, principal = owner) =>
      endpoint.dispatch('growth-report', [principal, growthReportWindow(period, now)]) as TaskBoardGrowthReport,
    setReviewMode: (mode: 'active' | 'off', revision: number, principal = owner) =>
      endpoint.dispatch('task-review-stats', [principal, now, { mode, revision }]),
    advance: (ms: number) => { now += ms },
    reopen: () => { endpoint.close(); endpoint = openSqliteEndpoint({ path }) },
  }
}

it('activates one owner-approved frozen evaluation and its one observation grant across a reopen', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart(evaluationId, 'other-owner')).toEqual({ kind: 'unavailable' })
  const result = test.autoStart()
  expect(result).toMatchObject({ kind: 'transitioned', event: {
    automatic: 'trial', action: 'enable', revision: 2, fromVersion: 1, toVersion: 2, evaluationId,
  } })
  expect(test.resolve(test.candidate, 2)).toMatchObject({ kind: 'definition', body: test.candidate.body })
  test.reopen()
  test.advance(SKILL_EVALUATION_LEASE_MS)
  expect(test.autoStart()).toEqual({ ...result, kind: 'replayed' })
  expect(test.state()).toMatchObject({ kind: 'state', state: {
    automaticTrialSupported: true, current: { version: 2, revision: 2 },
    automatic: { status: 'trial', accepted: 0, needsWork: 0 }, usage: { recording: true },
    history: [{ automatic: 'trial', revision: 2 }, { revision: 1 }],
  } })
})

it('cannot use an ordinary approval or a failed exact receipt to activate with another receipt', () => {
  const test = fixture()
  test.complete({ id: 'ordinary-approval', approved: false })
  test.complete({ id: 'quality-failed', baselineMatches: true })
  test.complete()
  expect(test.autoStart('ordinary-approval')).toEqual({ kind: 'evidence-required' })
  expect(test.autoStart('quality-failed')).toEqual({ kind: 'evidence-required' })
  expect(test.state()).toMatchObject({ state: { current: { version: 1, revision: 1 }, usage: { recording: false } } })
})

it.each([
  ['a legacy holdout that cannot exclude a normalized training alias', false, 'evidence-required'],
  ['an older normalized holdout disjoint from training', true, 'transitioned'],
] as const)('checks %s before trialing a reflected v3 against active v1', (_label, normalized, expected) => {
  function calendarCases(inputs: string[], fingerprint = true): SkillEvaluationCaseDigest[] {
    return inputs.map((input, index) => ({ input: digestOf(input), expected: digestOf('Expected calendar ' + index),
      grader: 'calendar-ics', ...(fingerprint ? { normalizedInput: digestOf(input.trim()) } : {}) }))
  }
  const trainingCases = ['Review the first calendar', 'Review the second calendar']
  const originalCases = calendarCases([normalized ? 'Original independent calendar' : `  ${trainingCases[0]}\r\n`, 'Original second calendar'], normalized)
  const test = fixture(originalCases)
  expect(test.freeze(test.candidate, calendarCases(['Independent agenda', 'Independent reminders']))).toMatchObject({ kind: 'holdout' })

  const trainingId = 'calendar-training-receipt'
  const training: SkillEvaluationPlan = { name, version: 2, candidateDigest: test.candidate.digest,
    baselineVersion: 0, baselineDigest: null, provider, model, repetitions: 1,
    maxOutputTokens: 384, grader: 'calendar-ics', caseDigests: calendarCases(trainingCases, false) }
  expect(test.evaluate({ kind: 'begin', id: trainingId, plan: training })).toMatchObject({ kind: 'created' })
  for (let ordinal = 0; ordinal < evaluationCallCount(trainingCases.length, training.repetitions); ++ordinal) {
    expect(test.evaluate({ kind: 'dispatch', id: trainingId, ordinal })).toEqual({ kind: 'admitted' })
    const sample = evaluationTrial(training, ordinal)
    expect(test.evaluate({ kind: 'observe', id: trainingId, observation: {
      ...sample, outcome: 'stop', matched: false, controlsDigest: digestOf('Controls'), durationMs: 10,
      outputDigest: digestOf('Shifted event'), artifactDigest: digestOf('Training calendar'),
      ...(sample.variant === 'candidate' ? {
        reflection: { inputDigest: digestOf(trainingCases[sample.caseIndex]!), failure: 'calendar-utc-offset' },
      } : {}),
    } })).toMatchObject({ kind: 'report' })
  }
  expect(readSkillReflection(test.db, owner, name, 2, trainingId)).toEqual({
    evaluationId: trainingId, kind: 'calendar-utc-offset', supportingCases: 2,
  })

  const reflected = test.saveCandidate(3)
  // Seed a completed receipt from before the admission check to exercise the release guard itself.
  expect(test.complete({ target: reflected })).toMatchObject({ kind: 'report', report: { status: 'completed' } })
  test.db.prepare('INSERT INTO task_skill_candidate_reflections_v1 VALUES (?, ?, ?, ?, ?, ?)')
    .run(owner, name, reflected.version, trainingId, test.candidate.version, 'calendar-utc-offset')
  expect(test.autoStart().kind).toBe(expected)
  expect(test.state(reflected.version)).toMatchObject({ state: {
    current: { version: normalized ? reflected.version : 1, revision: normalized ? 2 : 1 },
    usage: { recording: normalized },
  } })
})

it('retries an activation whose observation grant failed without exposing a partial release', () => {
  const test = fixture()
  test.complete()
  test.db.exec(`CREATE TRIGGER reject_trial_tracking BEFORE INSERT ON task_skill_trial_recording_v1
    BEGIN SELECT raise(ABORT, 'fixture rejects recording grant'); END;`)
  expect(() => test.autoStart()).toThrow('fixture rejects recording grant')
  expect(test.state()).toMatchObject({ state: { current: { version: 1, revision: 1 }, history: [{ revision: 1 }] } })
  test.db.exec('DROP TRIGGER reject_trial_tracking')
  expect(test.autoStart()).toMatchObject({ kind: 'transitioned', event: { revision: 2 } })
  expect(test.state()).toMatchObject({ state: { usage: { recording: true } } })
  expect(test.db.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
})

it.each(['expired receipt', 'newer candidate', 'changed release revision', 'corrupt baseline', 'corrupt candidate'] as const)(
  'leaves the prior pointer and recording intact after detecting %s', (caseName) => {
    const test = fixture()
    test.complete()
    if (caseName === 'expired receipt') test.advance(SKILL_EVALUATION_LEASE_MS)
    if (caseName === 'newer candidate') test.saveCandidate(3)
    if (caseName === 'changed release revision') {
      expect(test.transition('manual-disable', 'disable', test.baseline, 1)).toMatchObject({ kind: 'transitioned' })
      expect(test.transition('manual-restore', 'restore', test.baseline, 2)).toMatchObject({ kind: 'transitioned' })
    }
    if (caseName === 'corrupt baseline') test.db.prepare("UPDATE task_skill_candidates_v1 SET manifest = 'mismatch' WHERE version = 1").run()
    if (caseName === 'corrupt candidate') test.db.prepare("UPDATE task_skill_candidates_v1 SET body_offset = 0 WHERE version = 2").run()
    expect(test.autoStart().kind).toMatch(/^(conflict|evidence-required)$/u)
    expect(test.state()).toMatchObject({ state: {
      current: { version: 1, revision: caseName === 'changed release revision' ? 3 : 1 }, usage: { recording: false },
    } })
  },
)

it('marks the exact generation stable from two distinct accepted runs and rechecks corrected or revoked votes', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second, unrelated, duplicate, differentModel, differentProvider] = test.taskRuns(6)
  expect(first!.observe()).toEqual({ kind: 'observed' })
  expect(first!.observe()).toEqual({ kind: 'observed' })
  expect(first!.review('accepted')).toMatchObject({ status: 'ok', receipt: { revision: 1 } })
  expect(first!.review('accepted', 1)).toMatchObject({ status: 'ok', receipt: { revision: 1 } })
  expect(unrelated!.observe(2, { inputRequestIds: ['follow-up'] })).toMatchObject({ kind: 'observed' })
  unrelated!.review('accepted')
  differentModel!.review('accepted')
  expect(differentModel!.observe(2, { model: 'unevaluated-model' })).toEqual({ kind: 'observed' })
  differentProvider!.review('accepted')
  expect(differentProvider!.observe(2, { provider: 'unevaluated-provider' })).toEqual({ kind: 'observed' })
  duplicate!.review('accepted')
  duplicate!.observe(2, { inputIds: ['message-1', 'message-2'] })
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'trial', accepted: 1, needsWork: 0 } } })
  second!.review('accepted')
  expect(second!.observe()).toEqual({ kind: 'observed' })
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'stable', accepted: 2, needsWork: 0 } } })
  second!.review('needs-work', 1)
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'trial', accepted: 1, needsWork: 1 } } })
  second!.review(null, 2)
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'trial', accepted: 1, needsWork: 0 } } })
})

it('reports verified field reuse and rollback from exact accepted runs and recorded degradation', () => {
  const tuesday = Date.UTC(2026, 11, 8)
  const test = fixture()
  test.advance(tuesday - 130)
  test.setReviewMode('active', 0)
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  expect(test.growthReport('week').skills).toBeUndefined()
  const [first, second, third, fourth] = test.taskRuns(4)
  first!.observe()
  first!.review('accepted')
  second!.review('accepted')
  second!.observe()
  expect(test.growthReport('day').skills).toEqual({
    reused: 1, verified: 1, failed: 0, rolledBack: 0,
    changes: [{ name, kind: 'stable', version: 2, occurredAt: tuesday + 65 }],
  })
  expect(test.growthReport('week').skills?.reused).toBe(2)
  test.setReviewMode('active', 0, 'other-owner')
  expect(test.growthReport('week', 'other-owner')).toEqual({})

  second!.observe(2, { id: 'ambiguous-second-observation' })
  expect(test.growthReport('day').skills).toBeUndefined()
  test.advance(1)
  for (const run of [third!, fourth!]) { run.observe(); run.review('needs-work') }
  expect(test.growthReport('day').skills).toEqual({
    reused: 0, verified: 0, failed: 0, rolledBack: 1,
    changes: [{ name, kind: 'rollback', version: 2, restoredVersion: 1, occurredAt: tuesday + 66 }],
  })
  test.setReviewMode('off', 1)
  expect(test.growthReport('day')).toEqual({})
})

it('removes an exact vote when a second distinct observation makes its task request ambiguous', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second] = test.taskRuns(2)
  for (const run of [first!, second!]) { run.observe(); run.review('accepted') }
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'stable', accepted: 2, needsWork: 0 } } })
  expect(second!.observe(2, { id: 'second-request-receipt' })).toEqual({ kind: 'observed' })
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'trial', accepted: 1, needsWork: 0 } } })
})

it('restores the exact fallback when the second linked negative arrives after review', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second, late] = test.taskRuns(3)
  first!.observe()
  first!.review('needs-work')
  second!.review('needs-work')
  expect(test.state()).toMatchObject({ state: { automatic: { status: 'trial', accepted: 0, needsWork: 1 } } })
  expect(second!.observe()).toEqual({ kind: 'observed', skillReleaseChanged: true })
  expect(test.state()).toMatchObject({ state: { current: { version: 1, revision: 3 }, usage: { recording: false },
    history: [{ action: 'restore', automatic: 'rollback', fromVersion: 2, toVersion: 1, evaluationId }, { revision: 2 }, { revision: 1 }],
  } })
  expect(test.resolve(test.baseline, 3)).toMatchObject({ kind: 'definition', body: test.baseline.body })
  expect(test.resolve(test.candidate, 2)).toEqual({ kind: 'unavailable' })
  second!.review(null, 1)
  expect(late!.observe()).toEqual({ kind: 'unavailable' })
  expect(test.autoStart()).toMatchObject({ kind: 'replayed', event: { revision: 2, automatic: 'trial' } })
  expect(test.state()).toMatchObject({ state: { revision: 3 } })
})

it('already linked positive decisions protect the trial until current evidence reaches the rollback threshold', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second, third, fourth, fifth] = test.taskRuns(5)
  for (const run of [first!, second!, third!]) { run.observe(); run.review('accepted') }
  for (const run of [fourth!, fifth!]) { run.observe(); run.review('needs-work') }
  expect(test.state()).toMatchObject({ state: { current: { version: 2 }, automatic: { accepted: 3, needsWork: 2 } } })
  expect(third!.review(null, 1)).toMatchObject({ status: 'ok', skillReleaseChanged: true })
  expect(test.state()).toMatchObject({ state: {
    current: { version: 1 }, history: [{ automatic: 'rollback' }, { revision: 2 }, { revision: 1 }],
  } })
})

it('pauses a degraded trial if the recorded fallback cannot be verified', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second] = test.taskRuns(2)
  first!.observe()
  second!.observe()
  first!.review('needs-work')
  test.db.prepare('UPDATE task_skill_candidates_v1 SET body_offset = 0 WHERE version = 1').run()
  expect(second!.review('needs-work')).toMatchObject({ status: 'ok', skillReleaseChanged: true })
  expect(test.state()).toMatchObject({ state: { current: null, history: [
    { action: 'disable', automatic: 'pause', fromVersion: 2, toVersion: null, evaluationId }, { revision: 2 }, { revision: 1 },
  ] } })
})

it('retries a negative receipt whose rollback transaction failed without committing the vote or pointer', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second] = test.taskRuns(2)
  first!.observe()
  second!.observe()
  first!.review('needs-work')
  test.db.exec(`CREATE TRIGGER reject_rollback BEFORE UPDATE ON task_skill_release_current_v1
    BEGIN SELECT raise(ABORT, 'fixture rejects pointer update'); END;`)
  expect(() => second!.review('needs-work')).toThrow('fixture rejects pointer update')
  expect(test.state()).toMatchObject({ state: {
    current: { version: 2, revision: 2 }, automatic: { status: 'trial', accepted: 0, needsWork: 1 },
  } })
  test.db.exec('DROP TRIGGER reject_rollback')
  expect(second!.review('needs-work')).toMatchObject({ status: 'ok', receipt: { revision: 1 }, skillReleaseChanged: true })
  expect(test.state()).toMatchObject({ state: { current: { version: 1, revision: 3 } } })
})

it('does not reuse votes when a fresh evaluation authorizes the same candidate after rollback', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second] = test.taskRuns(2)
  for (const run of [first!, second!]) { run.observe(); run.review('needs-work') }
  expect(test.state()).toMatchObject({ state: { current: { version: 1, revision: 3 } } })
  test.complete({ id: 'new-approval', expectedRevision: 3 })
  expect(test.autoStart('new-approval')).toMatchObject({ kind: 'transitioned', event: { revision: 4 } })
  expect(test.autoStart()).toMatchObject({ kind: 'replayed', event: { revision: 2 } })
  expect(first!.review('accepted', 1)).toMatchObject({ status: 'ok' })
  expect(test.state()).toMatchObject({ state: {
    current: { version: 2, revision: 4 }, automatic: { status: 'trial', accepted: 0, needsWork: 0 },
  } })
})

it('leaves manually restored generations and their previous votes alone on a stale automatic retry', () => {
  const test = fixture()
  test.complete()
  expect(test.autoStart().kind).toBe('transitioned')
  const [first, second] = test.taskRuns(2)
  first!.observe()
  second!.observe()
  first!.review('needs-work')
  expect(test.transition('stop-trial', 'disable', test.candidate, 2)).toMatchObject({ kind: 'transitioned' })
  expect(test.transition('manual-trial', 'restore', test.candidate, 3, true)).toMatchObject({ kind: 'transitioned' })
  expect(second!.review('needs-work')).toMatchObject({ status: 'ok', receipt: { decision: 'needs-work' } })
  expect(test.autoStart()).toMatchObject({ kind: 'replayed', event: { revision: 2 } })
  const state = test.state()
  expect(state).toMatchObject({ state: { current: { version: 2, revision: 4 }, usage: { recording: true } } })
  if (state.kind === 'state') expect(state.state.automatic).toBeUndefined()
})
