import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { parseSkillReleaseInput, type SkillReleaseCommand, type SkillTrialUseEvidence } from '../src/core/skill-releases.ts'
import { openRunFeedbackSqlite } from '../src/host/run-feedback-sqlite.ts'
import { openSkillCandidatesSqlite } from '../src/host/skill-candidates-sqlite.ts'
import { openSkillEvaluationsSqlite } from '../src/host/skill-evaluation-sqlite.ts'
import { openSkillReleasesSqlite } from '../src/host/skill-releases-sqlite.ts'
import { resolveRunFeedbackSource } from '../src/host/run-feedback-source.ts'
import type { TaskRecord } from '../src/core/tasks.ts'

const manifest = 'Verify the private worksheet.'
const digest = createHash('sha256').update(manifest).digest('hex')
const name = 'check-totals'
const change = { id: 'enable-1', action: 'enable', name, version: 1, digest, expectedRevision: 0, approved: true } as const
const reference = { name, version: 1, digest, revision: 1 }
const evidence: SkillTrialUseEvidence = {
  id: 'first-stream', references: [reference], inputIds: ['session-message-1'], inputRequestIds: ['local-request-1'],
  startedAt: 50, finishedAt: 70, outcome: 'completed', provider: 'fixture-provider', model: 'fixture-model',
  usage: { inputTokens: 10, outputTokens: 5 },
}

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE ledger_rows(kind TEXT, row_key TEXT, payload TEXT)')
  const feedback = openRunFeedbackSqlite(db)
  openSkillCandidatesSqlite(db, feedback.review)
  openSkillEvaluationsSqlite(db)
  const release = openSkillReleasesSqlite(db)
  const seedCandidate = db.prepare('INSERT INTO task_skill_candidates_v1 VALUES (?, ?, 1, ?, 1, ?, ?, ?, 0, ?)')
  const seedEvaluation = db.prepare("INSERT INTO task_skill_evaluations_v1 VALUES (?, ?, ?, 1, 1, 100, 'completed', ?, ?, NULL)")
  const plan = { caseDigests: [{ input: 'a', expected: 'b' }], repetitions: 1, candidateDigest: digest, baselineVersion: 0, baselineDigest: null }
  const samples = ['baseline', 'candidate'].map(variant => ({ variant, outcome: 'stop', matched: true, controlsDigest: 'a'.repeat(64) }))
  for (const owner of ['first-owner', 'second-owner']) {
    seedCandidate.run(owner, name, 'task', 'Check totals', 'Reviewed worksheet', manifest, digest)
    seedEvaluation.run(owner, 'approved-pair', name, JSON.stringify(plan), JSON.stringify(samples))
  }
  const apply = (command: SkillReleaseCommand, owner = 'first-owner') => release(owner, 100, command)
  return { db, apply, feedback, linkReview: release.linkReview, state: (owner?: string) => apply({ kind: 'state', name, version: 1 }, owner),
    observe: (sample = evidence, owner?: string) => apply({ kind: 'observe', sessionId: 'private-session-1', evidence: sample }, owner) }
}

it('keeps observation opt-in separate from older manual release confirmation', () => {
  const { db, apply, observe, state } = fixture()
  try {
    expect(parseSkillReleaseInput({ ...change, trackUsage: true })).toEqual({ ...change, trackUsage: true })
    expect(parseSkillReleaseInput({ ...change, action: 'disable', trackUsage: true })).toBeUndefined()
    expect(apply({ kind: 'transition', input: change })).toMatchObject({ kind: 'transitioned' })
    expect(observe()).toEqual({ kind: 'unavailable' })
    expect(state()).toMatchObject({ state: { usage: { recording: false, calls: 0 } } })
  } finally { db.close() }
})

it('keeps distinct metadata only for the opted-in exact active release and owner', () => {
  const { db, apply, observe, state } = fixture()
  try {
    const tracked = { ...change, trackUsage: true as const }
    expect(apply({ kind: 'transition', input: tracked })).toMatchObject({ kind: 'transitioned' })
    expect(apply({ kind: 'transition', input: change })).toEqual({ kind: 'conflict' })
    expect(apply({ kind: 'transition', input: tracked })).toMatchObject({ kind: 'replayed' })
    expect(apply({ kind: 'transition', input: change }, 'second-owner')).toMatchObject({ kind: 'transitioned' })
    expect(observe(evidence, 'second-owner')).toEqual({ kind: 'unavailable' })
    expect(observe({ ...evidence, finishedAt: 110 })).toEqual({ kind: 'unavailable' })
    expect(observe({ ...evidence, references: [{ ...reference, revision: 2 }] })).toEqual({ kind: 'unavailable' })
    expect(observe({ ...evidence, startedAt: 100, finishedAt: 100 })).toEqual({ kind: 'observed' })
    expect(observe({ ...evidence, startedAt: 100, finishedAt: 100 })).toEqual({ kind: 'observed' })
    expect(state()).toMatchObject({ state: { usage: { recording: true, calls: 1, completed: 1, failed: 0, cancelled: 0 } } })
    expect(state('second-owner')).toMatchObject({ state: { usage: { recording: false, calls: 0 } } })
    const rows = db.prepare('SELECT * FROM task_skill_trial_observations_v1').all()
    expect(rows).toHaveLength(1)
    for (const data of [manifest, 'private-session-1', ...evidence.inputIds, ...evidence.inputRequestIds]) {
      expect(JSON.stringify(rows)).not.toContain(data)
    }
    expect(apply({ kind: 'transition', input: { ...change, id: 'disable-1', action: 'disable', expectedRevision: 1 } }))
      .toMatchObject({ kind: 'transitioned' })
    expect(observe({ ...evidence, id: 'late-stream' })).toEqual({ kind: 'unavailable' })
    expect(state()).toMatchObject({ state: { usage: { recording: false, calls: 1 } } })
  } finally { db.close() }
})

it('attributes only the exact unambiguous task request and applies corrected reviews', () => {
  const { db, apply, observe, state, feedback, linkReview } = fixture()
  try {
    expect(apply({ kind: 'transition', input: { ...change, trackUsage: true } })).toMatchObject({ kind: 'transitioned' })
    const execution = { id: 'run-1', sessionId: 'private-session-1', startedAt: 90, endedAt: 110, result: 'succeeded' }
    const task = { id: 'tracked-task', executions: [execution] } as TaskRecord
    db.prepare('INSERT INTO ledger_rows VALUES (?, ?, ?)').run('tasks', JSON.stringify([task.id, 0]), JSON.stringify(task))
    const source = resolveRunFeedbackSource([task], { taskId: task.id, executionId: execution.id })!
    const review = (revision: number, decision: 'accepted' | 'needs-work' | null) =>
      feedback.resolve(source, 'first-owner', { sourceVersion: source.sourceVersion, revision, decision }, 120, linkReview)
    const sample = { ...evidence, startedAt: 100, finishedAt: 100, inputRequestIds: [execution.id] }
    expect(review(0, 'needs-work')).toMatchObject({ receipt: { revision: 1 } })
    expect(observe({ ...sample, id: 'unrelated-follow-up', inputRequestIds: ['different-request'] })).toEqual({ kind: 'observed' })
    expect(state()).toMatchObject({ state: { usage: { calls: 1, needsWork: 0 } } })
    expect(observe(sample)).toEqual({ kind: 'observed' })
    expect(state()).toMatchObject({ state: { usage: { calls: 2, needsWork: 1, accepted: 0 } } })
    expect(review(1, 'accepted')).toMatchObject({ receipt: { revision: 2 } })
    expect(state()).toMatchObject({ state: { usage: { calls: 2, needsWork: 0, accepted: 1 } } })
    expect(review(2, null)).toMatchObject({ receipt: { revision: 3 } })
    expect(state()).toMatchObject({ state: { usage: { calls: 2, needsWork: 0, accepted: 0 } } })
  } finally { db.close() }
})
