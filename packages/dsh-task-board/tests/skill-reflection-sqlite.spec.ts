import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { growthReportWindow, type TaskBoardGrowthReport } from '../src/core/growth-report.ts'
import type { SkillCandidateRequest, SkillCandidateResult } from '../src/core/skill-candidates.ts'
import {
  evaluationCallCount, evaluationTrial, type SkillEvaluationCaseDigest, type SkillEvaluationCommand,
  type SkillEvaluationPlan, type SkillEvaluationResult,
} from '../src/core/skill-evaluation.ts'
import { createLedgerDocumentV3 } from '../src/core/store-v3.ts'
import type { SkillOptimizationCommand, SkillOptimizationPlan, SkillOptimizationResult } from '../src/core/skill-optimization.ts'
import { applySkillReflection } from '../src/core/skill-reflection.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { openSqliteEndpoint } from '../src/host/ledger-sqlite-endpoint.ts'
import { resolveRunFeedbackSource } from '../src/host/run-feedback-source.ts'

const owner = 'local-owner'
const taskId = 'draft-source'
const otherTaskId = 'other-draft-source'
const name = 'export-calendar'
const description = 'Export reviewed events'
const header = `---\nname: '${name}'\ndescription: '${description}'\n---\n\n`
const FIXTURE_NOW = 100
const kind = 'calendar-utc-offset'
const id = 'training-calendar'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const training = [
  { input: digest('  Repeat the first example.\r\n'), expected: digest('First expected output'), grader: 'calendar-ics',
    normalizedInput: digest('Repeat the first example.') },
  { input: digest('Repeat the second example.'), expected: digest('Second expected output'), grader: 'calendar-ics',
    normalizedInput: digest('Repeat the second example.') },
] satisfies SkillEvaluationCaseDigest[]
const holdout = ['Hold out a first event', 'Hold out a second event'].map((input): SkillEvaluationCaseDigest => ({
  input: digest(input), expected: digest(`${input} expected output`), grader: 'calendar-ics', normalizedInput: digest(input),
}))
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function fixture(now = FIXTURE_NOW) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-skill-reflection-'))
  const path = join(root, 'ledger.sqlite')
  let endpoint = openSqliteEndpoint({ path })
  const db = new DatabaseSync(path)
  cleanups.push(() => { db.close(); endpoint.close(); rmSync(root, { recursive: true, force: true }) })
  const tasks = [taskId, otherTaskId].map(taskKey => {
    let task = createTask({ title: 'Export events', description: '', prompt: 'Calendar export' }, 1, taskKey)
    for (let index = 1; index <= 2; ++index) {
      const running = startExecution(task, index * 3, `${taskKey}-execution-${index}`)
      running.execution.sessionId = `${taskKey}-session-${index}`
      task = settleExecution(running.task, running.execution.id, 'succeeded', index * 3 + 1, undefined)
    }
    return task
  })
  endpoint.dispatch('publish', [undefined, createLedgerDocumentV3({ projects: [], tasks, evidences: [], revision: 1, updatedAt: now })])

  function seed(principal = owner) {
    endpoint.dispatch('task-review-stats', [principal, now, { mode: 'active', revision: 0 }])
    for (const task of tasks) {
      for (const execution of task.executions) {
        const source = resolveRunFeedbackSource(tasks, { taskId: task.id, executionId: execution.id })!
        expect(endpoint.dispatch('run-feedback', [source, principal, {
          sourceVersion: source.sourceVersion, revision: 0, decision: 'accepted',
        }, now])).toMatchObject({ status: 'ok' })
      }
    }
    expect(save(0, 'Export the events as entered.', {}, principal)).toEqual({ status: 'saved', version: 1 })
  }

  function candidate(request: SkillCandidateRequest, principal = owner) {
    return endpoint.dispatch('skill-candidates', [principal, now, request]) as SkillCandidateResult
  }

  function save(baseVersion: number, body: string, extra: { taskId?: string; reflectionEvaluationId?: string; sourceProof?: string; optimizationId?: string } = {},
    principal = owner) {
    return candidate({ kind: 'save', taskId, revision: 1, baseVersion, name, description, manifest: `${header}${body}\n`,
      bodyOffset: header.length, reason: 'Amend the reviewed calendar procedure', ...extra }, principal)
  }

  function evaluate(command: SkillEvaluationCommand, principal = owner, at = now) {
    return endpoint.dispatch('skill-evaluations', [principal, at, command]) as SkillEvaluationResult
  }

  function candidateDigest(version: number, principal: string) {
    const result = candidate({ kind: 'read', name, version }, principal)
    if (result.status !== 'detail') throw new Error('Missing calendar candidate fixture')
    return result.candidate.digest
  }

  function freeze(caseDigests = holdout, baselineVersion = 1, principal = owner) {
    expect(evaluate({ kind: 'freeze-holdout', name, baselineVersion,
      baselineDigest: candidateDigest(baselineVersion, principal), caseDigests }, principal).kind).toBe('holdout')
  }

  function complete(version = 1, receiptId = id, principal = owner,
    plannedDigest = candidateDigest(version, principal), pass = false) {
    const plan: SkillEvaluationPlan = { name, version, candidateDigest: plannedDigest, baselineVersion: 0, baselineDigest: null,
      provider: 'fixture', model: 'fixture-model', maxOutputTokens: 384, repetitions: 2, grader: 'calendar-ics',
      caseDigests: training.map(({ input, expected, grader }) => ({ input, expected, grader })),
    }
    expect(evaluate({ kind: 'begin', id: receiptId, plan }, principal).kind).toBe('created')
    let result: SkillEvaluationResult | undefined
    for (let ordinal = 0; ordinal < evaluationCallCount(plan.caseDigests.length, plan.repetitions); ordinal++) {
      expect(evaluate({ kind: 'dispatch', id: receiptId, ordinal }, principal).kind).toBe('admitted')
      const trial = evaluationTrial(plan, ordinal)
      result = evaluate({ kind: 'observe', id: receiptId, observation: {
        ...trial, outcome: 'stop', matched: pass && trial.variant === 'candidate', controlsDigest: digest('Same provider settings'), durationMs: 1,
        usage: { inputTokens: 3, outputTokens: 2 },
        ...(trial.variant === 'candidate' ? {
          artifactDigest: digest('Calendar artifact'), outputDigest: digest('Calendar output with UTC offset error'),
          ...(!pass && { reflection: { inputDigest: training[trial.caseIndex]!.normalizedInput, failure: kind } }),
        } : {}),
      } }, principal)
    }
    expect(result).toMatchObject({ kind: 'report', report: { status: 'completed' } })
  }

  function page(version = 1, principal = owner) {
    const result = evaluate({ kind: 'list', name, version, offset: 0 }, principal)
    if (result.kind !== 'list') throw new Error('Missing evaluation page')
    return result
  }

  function release(command: import('../src/core/skill-releases.ts').SkillReleaseCommand, principal = owner) {
    return endpoint.dispatch('skill-releases', [principal, now, command])
  }

  function optimize(command: SkillOptimizationCommand, principal = owner, at = now): SkillOptimizationResult {
    return endpoint.dispatch('skill-optimization', [principal, at, command]) as SkillOptimizationResult
  }

  function prepareOptimization(): SkillOptimizationPlan {
    const bodyDigest = candidateDigest(1, owner)
    complete(1, 'qualification', owner, bodyDigest, true)
    expect(release({ kind: 'transition', input: {
      id: 'publish-baseline', action: 'enable', name, version: 1, digest: bodyDigest,
      expectedRevision: 0, approved: true,
    } })).toMatchObject({ kind: 'transitioned' })
    complete()
    const cases = ['Held-out event one', 'Held-out event two'].map(input => ({
      input, expected: JSON.stringify([{ summary: input, start: '2027-02-01' }]),
    }))
    const caseDigests = cases.map((fixture): SkillEvaluationCaseDigest => ({
      input: digest(fixture.input), expected: digest(fixture.expected), grader: 'calendar-ics',
      normalizedInput: digest(fixture.input),
    }))
    freeze(caseDigests)
    return {
      id: 'idle-calendar-1', name, version: 1, digest: bodyDigest, provider: 'fixture', model: 'fixture-model',
      cases, caseDigests, expectedReleaseRevision: 1, reviewRevision: 1, approved: true,
      reflectionEvaluationId: id, authorizationKey: 'test-route-authorization',
    }
  }

  seed()
  return { db, candidate, save, seed, freeze, complete, page, evaluate, release, optimize, prepareOptimization,
    growthReport: (asOf: number, principal = owner) =>
      endpoint.dispatch('growth-report', [principal, growthReportWindow('day', asOf)]) as TaskBoardGrowthReport,
    setReviewMode: (mode: 'active' | 'off' | 'paused', revision: number) =>
      endpoint.dispatch('task-review-stats', [owner, now, { mode, revision }]),
    reopen: () => { endpoint.close(); endpoint = openSqliteEndpoint({ path }) },
  }
}

it('rejects a reflection save when that evaluation receipt is unavailable', () => {
  const { candidate, complete, freeze, save } = fixture()
  complete()
  freeze()
  expect(save(1, 'Use the reported offset.', { reflectionEvaluationId: 'missing-evaluation' })).toEqual({ status: 'review-changed' })
  expect(candidate({ kind: 'read', name, version: 2 })).toEqual({ status: 'unavailable' })
})

it('meters only observed background optimization requests inside the report window', () => {
  const tuesday = Date.UTC(2026, 11, 8)
  const { optimize, prepareOptimization, evaluate, candidate, save, growthReport, reopen, db } = fixture(tuesday + 10)
  db.exec(`DROP INDEX task_skill_evaluation_observations_recent;
    ALTER TABLE task_skill_evaluation_admissions_v1 DROP COLUMN observed_at;
    DROP INDEX task_skill_optimization_rejections;
    ALTER TABLE task_skill_optimizations_v1 DROP COLUMN settled_at;`)
  reopen()
  const plan = prepareOptimization()
  const optimizationId = plan.id
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'claim' })).toMatchObject({ kind: 'claimed' })
  const rewrite = applySkillReflection('Export the events as entered.', kind, 'en')!
  expect(save(1, rewrite, { reflectionEvaluationId: id, optimizationId })).toEqual({ status: 'saved', version: 2 })
  const revision = candidate({ kind: 'read', name, version: 2 })
  if (revision.status !== 'detail') throw new Error('Missing optimized calendar candidate')
  const trial: SkillEvaluationPlan = {
    name, version: 2, candidateDigest: revision.candidate.digest, baselineVersion: 1, baselineDigest: plan.digest,
    model: plan.model, provider: plan.provider, repetitions: 2, maxOutputTokens: 384, grader: 'calendar-ics',
    caseDigests: plan.caseDigests.map(({ input, expected, grader }) => ({ input, expected, grader })),
    automaticTrial: { expectedRevision: 1 },
  }
  expect(evaluate({ kind: 'begin', id: optimizationId, plan: trial, holdout: true, optimizationId })).toMatchObject({ kind: 'created' })
  function dispatch(ordinal: number, at: number) {
    expect(evaluate({ kind: 'dispatch', id: optimizationId, ordinal, optimizationId }, owner, at)).toEqual({ kind: 'admitted' })
  }
  dispatch(0, tuesday + 12)
  expect(growthReport(tuesday + 12).evaluation).toBeUndefined()
  evaluate({ kind: 'observe', id: optimizationId, observation: {
    ...evaluationTrial(trial, 0), outcome: 'stop', matched: false, durationMs: 1,
    usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
  } }, owner, tuesday + 13)
  dispatch(1, tuesday + 14)
  evaluate({ kind: 'observe', id: optimizationId, observation: {
    ...evaluationTrial(trial, 1), outcome: 'stop', matched: true, durationMs: 1,
  } }, owner, tuesday + 15)
  dispatch(2, tuesday + 16)
  evaluate({ kind: 'observe', id: optimizationId, observation: {
    ...evaluationTrial(trial, 2), outcome: 'failed', matched: false, durationMs: 1,
    usage: { inputTokens: 5, outputTokens: 0 },
  } }, owner, tuesday + 17)
  expect(growthReport(tuesday + 12).evaluation).toBeUndefined()
  expect(growthReport(tuesday + 16).evaluation).toEqual({
    requests: 2, meteredRequests: 1, inputTokens: 3, outputTokens: 2, totalTokens: 5,
  })
  expect(growthReport(tuesday + 17).evaluation).toEqual({
    requests: 3, meteredRequests: 2, inputTokens: 8, outputTokens: 2,
  })
  expect(growthReport(tuesday + 17).skills).toMatchObject({ failed: 1 })
  expect(growthReport(tuesday + 17, 'other-owner')).toEqual({})
})

it('retains the exact evidence for the new candidate and replays it across a reopen', () => {
  const { complete, freeze, save, db, page, seed, reopen } = fixture()
  complete()
  expect(page().reflection).toBeUndefined()
  freeze()
  expect(page().reflection).toEqual({ evaluationId: id, kind, supportingCases: 2 })
  const other = 'other-owner'
  seed(other)
  freeze(holdout, 1, other)
  expect(page(1, other).reflection).toBeUndefined()
  const body = 'Convert each endpoint using its UTC offset.'
  expect(save(1, body, { reflectionEvaluationId: id }, other)).toEqual({ status: 'review-changed' })
  expect(save(1, body, { reflectionEvaluationId: id, sourceProof: digest('distilled evidence') })).toEqual({ status: 'review-changed' })
  expect(save(1, body, { reflectionEvaluationId: id })).toEqual({ status: 'saved', version: 2 })
  reopen()
  expect(page(1).reflection).toBeUndefined()
  expect(save(1, body, { reflectionEvaluationId: id })).toEqual({ status: 'saved', version: 2 })
  expect(save(1, body, { reflectionEvaluationId: 'another-training-receipt' })).toEqual({ status: 'conflict', currentVersion: 2 })
  expect(save(1, body)).toEqual({ status: 'conflict', currentVersion: 2 })
  expect(db.prepare('SELECT * FROM task_skill_candidate_reflections_v1').all()).toEqual([{
    principal_id: owner, name, version: 2, evaluation_id: id, base_version: 1, kind,
  }])
})

it('requires a changed manifest and the reviewed task of the evaluated candidate', () => {
  const { complete, freeze, save } = fixture()
  complete()
  freeze()
  expect(save(1, 'Export the events as entered.', { reflectionEvaluationId: id })).toEqual({ status: 'review-changed' })
  const body = 'Convert each endpoint using its UTC offset.'
  expect(save(1, body, { taskId: otherTaskId, reflectionEvaluationId: id })).toEqual({ status: 'review-changed' })
  expect(save(1, body, { taskId: otherTaskId })).toEqual({ status: 'saved', version: 2 })
})

it.each([
  ['a raw input in an older exact-match holdout', { input: training[0]!.input, expected: digest('Old expected') }],
  ['a normalized input in an older calendar holdout', { ...holdout[0]!, normalizedInput: training[0]!.normalizedInput }],
] as const)('excludes training that overlaps %s', (_label, oldCase) => {
  const { complete, freeze, page, save } = fixture()
  freeze([oldCase])
  expect(save(1, 'Use a new set of calendar instructions.')).toEqual({ status: 'saved', version: 2 })
  freeze(holdout, 2)
  complete(2)
  expect(page(2).reflection).toBeUndefined()
  expect(save(2, 'Convert each endpoint using its UTC offset.', { reflectionEvaluationId: id })).toEqual({ status: 'review-changed' })
})

it.each([
  ['a legacy holdout without normalized inputs', holdout.map(({ input, expected, grader }) => ({ input, expected, grader }))],
  ['a holdout with duplicate normalized inputs', holdout.map(entry => ({ ...entry, normalizedInput: holdout[0]!.normalizedInput }))],
] as const)('requires at least two distinct normalized inputs in the current calendar holdout, even with %s', (_label, cases) => {
  const { complete, freeze, page } = fixture()
  complete()
  freeze(cases)
  expect(page()).toMatchObject({ holdout: { grader: 'calendar-ics', caseCount: 2 } })
  expect(page().reflection).toBeUndefined()
})

it('rejects a completed receipt whose plan names a different candidate digest', () => {
  const { complete, freeze, page, save } = fixture()
  freeze()
  complete(1, id, owner, digest('different manifest'))
  expect(page().reports[0]?.status).toBe('completed')
  expect(page().reflection).toBeUndefined()
  expect(save(1, 'Convert each endpoint using its UTC offset.', { reflectionEvaluationId: id })).toEqual({ status: 'review-changed' })
})

it('rolls back candidate and source rows when writing the reflection provenance fails', () => {
  const { candidate, complete, db, freeze, save } = fixture()
  complete()
  freeze()
  db.exec(`CREATE TRIGGER fail_reflection_provenance BEFORE INSERT ON task_skill_candidate_reflections_v1
    BEGIN SELECT raise(ABORT, 'fixture rejects reflection provenance'); END;`)
  const body = 'Convert each endpoint using its UTC offset.'
  expect(() => save(1, body, { reflectionEvaluationId: id })).toThrow('fixture rejects reflection provenance')
  expect(candidate({ kind: 'read', name, version: 2 })).toEqual({ status: 'unavailable' })
  expect(db.prepare('SELECT version FROM task_skill_candidate_sources_v1 WHERE version = 2').all()).toEqual([])
  db.exec('DROP TRIGGER fail_reflection_provenance')
  expect(save(1, body, { reflectionEvaluationId: id })).toEqual({ status: 'saved', version: 2 })
})


it('persists one consented idle optimization without exposing its cases through the owner status', () => {
  const { optimize, prepareOptimization, reopen, db } = fixture()
  const plan = prepareOptimization()
  expect(optimize({ kind: 'status', name, version: 1 })).toEqual({ kind: 'status', status: null })
  expect(optimize({ kind: 'due' })).toEqual({ kind: 'not-ready' })
  const armed = optimize({ kind: 'arm', plan })
  expect(armed).toMatchObject({ kind: 'status', status: {
    id: plan.id, name, version: 1, state: 'queued', provider: plan.provider, model: plan.model, maxRequests: 8,
  } })
  expect(JSON.stringify(armed)).not.toMatch(/Held-out|test-route-authorization/u)
  expect(optimize({ kind: 'arm', plan })).toEqual(armed)
  expect(optimize({ kind: 'arm', plan: { ...plan, model: 'changed-model' } })).toEqual({ kind: 'conflict' })
  expect(optimize({ kind: 'status', name, version: 1 }, 'other-owner')).toEqual({ kind: 'status', status: null })
  expect(optimize({ kind: 'due' })).toEqual({ kind: 'due' })
  reopen()
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'claimed', plan })
  reopen()
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'not-ready' })
  expect(optimize({ kind: 'check', id: plan.id })).toEqual({ kind: 'allowed' })
  expect(optimize({ kind: 'cancel', id: plan.id }, 'other-owner')).toEqual({ kind: 'unavailable' })
  expect(optimize({ kind: 'cancel', id: plan.id })).toMatchObject({ kind: 'status', status: { state: 'cancelled' } })
  expect(optimize({ kind: 'check', id: plan.id })).toEqual({ kind: 'unavailable' })
  expect(db.prepare('SELECT plan FROM task_skill_optimizations_v1').get()?.plan).toBeNull()
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'cancelled' } })
})

it('rejects changed or falsely digested cases and invalidates the original consent on revocation', () => {
  const { optimize, prepareOptimization, setReviewMode, db } = fixture()
  const plan = prepareOptimization()
  const cases = plan.cases.map((entry, index) => index === 0 ? { ...entry, input: 'Changed evaluation input' } : entry)
  expect(optimize({ kind: 'arm', plan: { ...plan, cases } })).toEqual({ kind: 'unavailable' })
  expect(optimize({ kind: 'arm', plan: { ...plan, caseDigests: plan.caseDigests.slice().reverse() } })).toEqual({ kind: 'unavailable' })
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  setReviewMode('paused', 1)
  expect(db.prepare('SELECT plan FROM task_skill_optimizations_v1').get()?.plan).toBeNull()
  expect(optimize({ kind: 'due' })).toEqual({ kind: 'not-ready' })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'not-ready' })
})

it('interrupts expired queued and claimed work without consenting to another attempt', () => {
  const { optimize, prepareOptimization, reopen, db } = fixture()
  const plan = prepareOptimization()
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'due' }, owner, FIXTURE_NOW + 24 * 60 * 60_000)).toEqual({ kind: 'not-ready' })
  expect(optimize({ kind: 'status', name, version: 1 })).toMatchObject({ kind: 'status', status: { state: 'interrupted' } })
  const next = { ...plan, id: 'idle-calendar-2' }
  expect(optimize({ kind: 'arm', plan: next })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'claimed', plan: next })
  reopen()
  expect(optimize({ kind: 'claim' }, owner, FIXTURE_NOW + 15 * 60_000)).toEqual({ kind: 'not-ready' })
  expect(optimize({ kind: 'check', id: next.id })).toEqual({ kind: 'unavailable' })
  expect(db.prepare('SELECT plan FROM task_skill_optimizations_v1 WHERE plan IS NOT NULL').all()).toEqual([])
})

it('requires the same running consent at candidate save, evaluation admission, and trial activation', () => {
  const { optimize, prepareOptimization, evaluate, release, candidate, save, db, reopen } = fixture()
  const plan = prepareOptimization()
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'claimed', plan })
  const rewrite = applySkillReflection('Export the events as entered.', kind, 'en')!
  const proof = { reflectionEvaluationId: id, optimizationId: plan.id }
  expect(save(1, 'Replace the entire task.', proof)).toEqual({ status: 'review-changed' })
  expect(save(1, rewrite, proof)).toEqual({ status: 'saved', version: 2 })
  const revision = candidate({ kind: 'read', name, version: 2 })
  if (revision.status !== 'detail') throw new Error('Missing optimized calendar candidate')
  const trial: SkillEvaluationPlan = {
    name, version: 2, candidateDigest: revision.candidate.digest, baselineVersion: 1, baselineDigest: plan.digest,
    model: plan.model, provider: plan.provider, repetitions: 2, maxOutputTokens: 384, grader: 'calendar-ics',
    caseDigests: plan.caseDigests.map(({ input, expected, grader }) => ({ input, expected, grader })),
    automaticTrial: { expectedRevision: 1 },
  }
  const begin = { kind: 'begin', id: plan.id, plan: trial, holdout: true } as const
  expect(evaluate(begin)).toEqual({ kind: 'unavailable' })
  expect(evaluate({ ...begin, plan: { ...trial, model: 'different-model' }, optimizationId: plan.id }))
    .toEqual({ kind: 'unavailable' })
  expect(evaluate({ ...begin, optimizationId: plan.id })).toMatchObject({ kind: 'created' })
  const first = { kind: 'dispatch', id: plan.id, ordinal: 0 } as const
  expect(evaluate(first)).toEqual({ kind: 'unavailable' })
  expect(evaluate({ ...first, optimizationId: plan.id })).toEqual({ kind: 'admitted' })
  reopen()
  expect(evaluate({ ...first, optimizationId: plan.id })).toEqual({ kind: 'conflict' })
  expect(optimize({ kind: 'cancel', id: plan.id })).toMatchObject({ kind: 'status', status: { state: 'cancelled' } })
  expect(evaluate({ ...first, ordinal: 1, optimizationId: plan.id })).toEqual({ kind: 'unavailable' })
  expect(release({ kind: 'auto-start', evaluationId: plan.id, optimizationId: plan.id })).toEqual({ kind: 'unavailable' })
  const recorded = db.prepare('SELECT status, in_flight FROM task_skill_evaluations_v1 WHERE id = ?').get(plan.id)
  expect(recorded).toEqual({ status: 'interrupted', in_flight: 0 })
})


it('commits the optimized trial and scrubs the authorized cases in one release transaction', () => {
  const { optimize, prepareOptimization, evaluate, release, candidate, save, db } = fixture()
  const plan = prepareOptimization()
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'claimed', plan })
  const rewrite = applySkillReflection('Export the events as entered.', kind, 'zh')!
  expect(save(1, rewrite, { reflectionEvaluationId: id, optimizationId: plan.id })).toEqual({ status: 'saved', version: 2 })
  const revision = candidate({ kind: 'read', name, version: 2 })
  if (revision.status !== 'detail') throw new Error('Missing optimized calendar candidate')
  const trial: SkillEvaluationPlan = {
    name, version: 2, candidateDigest: revision.candidate.digest, baselineVersion: 1, baselineDigest: plan.digest,
    provider: plan.provider, model: plan.model, repetitions: 2, maxOutputTokens: 384, grader: 'calendar-ics',
    caseDigests: plan.caseDigests.map(({ input, expected, grader }) => ({ input, expected, grader })),
    automaticTrial: { expectedRevision: 1 },
  }
  const optimizationId = plan.id
  expect(evaluate({ kind: 'begin', id: optimizationId, plan: trial, holdout: true, optimizationId })).toMatchObject({ kind: 'created' })
  for (let ordinal = 0; ordinal < 8; ordinal++) {
    expect(evaluate({ kind: 'dispatch', id: optimizationId, ordinal, optimizationId })).toEqual({ kind: 'admitted' })
    const sample = evaluationTrial(trial, ordinal)
    const matched = sample.variant === 'candidate' || sample.caseIndex === 1
    const result = evaluate({ kind: 'observe', id: optimizationId, observation: {
      ...sample, outcome: 'stop', matched, durationMs: 20, controlsDigest: digest('Frozen controls'),
      artifactDigest: digest('Calendar artifact'), outputDigest: matched ? trial.caseDigests[sample.caseIndex]!.expected : digest('Expected mismatch'),
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
    } })
    expect(result).toMatchObject({ kind: 'report', report: { status: ordinal === 7 ? 'completed' : 'running' } })
  }
  expect(release({ kind: 'auto-start', evaluationId: optimizationId })).toEqual({ kind: 'unavailable' })
  const activate = { kind: 'auto-start', evaluationId: optimizationId, optimizationId } as const
  expect(release(activate)).toMatchObject({ kind: 'transitioned', event: { automatic: 'trial', toVersion: 2 } })
  expect(optimize({ kind: 'status', name, version: 1 })).toMatchObject({
    kind: 'status', status: { state: 'completed', candidateVersion: 2, release: 'transitioned' },
  })
  expect(release(activate)).toMatchObject({ kind: 'replayed', event: { toVersion: 2 } })
  expect(db.prepare('SELECT plan FROM task_skill_optimizations_v1').get()?.plan).toBeNull()
  expect(optimize({ kind: 'finish', id: optimizationId, state: 'completed', candidateVersion: 2, release: 'transitioned' }))
    .toMatchObject({ kind: 'status', status: { state: 'completed' } })
})


it('defers the idle authorization while the owner has a competing evaluation reservation', () => {
  const { optimize, prepareOptimization, evaluate } = fixture()
  const plan = prepareOptimization()
  const manual: SkillEvaluationPlan = {
    name, version: 1, candidateDigest: plan.digest, baselineVersion: 0, baselineDigest: null,
    provider: plan.provider, model: plan.model, repetitions: 1, maxOutputTokens: 384, caseDigests: training.slice(0, 1),
  }
  expect(evaluate({ kind: 'begin', id: 'manual-evaluation', plan: manual })).toMatchObject({ kind: 'created' })
  expect(optimize({ kind: 'arm', plan })).toMatchObject({ kind: 'status', status: { state: 'queued' } })
  expect(optimize({ kind: 'due' })).toEqual({ kind: 'not-ready' })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'not-ready' })
  expect(evaluate({ kind: 'interrupt', id: 'manual-evaluation' })).toMatchObject({ kind: 'report', report: { status: 'interrupted' } })
  expect(optimize({ kind: 'due' })).toEqual({ kind: 'due' })
  expect(optimize({ kind: 'claim' })).toEqual({ kind: 'claimed', plan })
})
