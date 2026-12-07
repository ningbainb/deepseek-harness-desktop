import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import type { SkillCandidateRequest, SkillCandidateResult } from '../src/core/skill-candidates.ts'
import {
  evaluationCallCount, evaluationTrial, type SkillEvaluationCaseDigest, type SkillEvaluationCommand,
  type SkillEvaluationPlan, type SkillEvaluationResult,
} from '../src/core/skill-evaluation.ts'
import { createLedgerDocumentV3 } from '../src/core/store-v3.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { openSqliteEndpoint } from '../src/host/ledger-sqlite-endpoint.ts'
import { resolveRunFeedbackSource } from '../src/host/run-feedback-source.ts'

const owner = 'local-owner'
const taskId = 'draft-source'
const otherTaskId = 'other-draft-source'
const name = 'export-calendar'
const description = 'Export reviewed events'
const header = `---\nname: '${name}'\ndescription: '${description}'\n---\n\n`
const now = 100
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

function fixture() {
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

  function save(baseVersion: number, body: string, extra: { taskId?: string; reflectionEvaluationId?: string; sourceProof?: string } = {},
    principal = owner) {
    return candidate({ kind: 'save', taskId, revision: 1, baseVersion, name, description, manifest: `${header}${body}\n`,
      bodyOffset: header.length, reason: 'Amend the reviewed calendar procedure', ...extra }, principal)
  }

  function evaluate(command: SkillEvaluationCommand, principal = owner) {
    return endpoint.dispatch('skill-evaluations', [principal, now, command]) as SkillEvaluationResult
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

  function complete(version = 1, receiptId = id, principal = owner, plannedDigest = candidateDigest(version, principal)) {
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
        ...trial, outcome: 'stop', matched: false, controlsDigest: digest('Same provider settings'), durationMs: 1,
        usage: { inputTokens: 3, outputTokens: 2 },
        ...(trial.variant === 'candidate' ? {
          artifactDigest: digest('Calendar artifact'), outputDigest: digest('Calendar output with UTC offset error'),
          reflection: { inputDigest: training[trial.caseIndex]!.normalizedInput, failure: kind },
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

  seed()
  return { db, candidate, save, seed, freeze, complete, page,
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
