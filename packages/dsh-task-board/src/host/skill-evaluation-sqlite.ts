import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  evaluationCallCount, evaluationTrial, SKILL_EVALUATION_BUDGET_WINDOW_MS, SKILL_EVALUATION_LEASE_MS, SKILL_EVALUATION_PAGE_SIZE,
  SKILL_EVALUATION_REQUEST_LIMIT, type SkillEvaluationBudget, type SkillEvaluationCommand,
  type SkillEvaluationObservation, type SkillEvaluationPlan, type SkillEvaluationReport, type SkillEvaluationResult,
} from '../core/skill-evaluation.ts'
import { transaction } from './private-sqlite.ts'

type EvaluationRow = Record<string, SQLOutputValue>

function report(row: EvaluationRow, now: number): SkillEvaluationReport {
  const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
  const status = row.status === 'running' && Number(row.expires_at) <= now ? 'interrupted' : row.status as SkillEvaluationReport['status']
  return { id: String(row.id), plan: JSON.parse(String(row.plan)) as SkillEvaluationPlan, createdAt: Number(row.created_at), status,
    observations, unsettled: (status === 'interrupted' && row.in_flight !== null) || observations.some(sample => !sample.usage) }
}

function plannedCalls(plan: SkillEvaluationPlan): number {
  return evaluationCallCount(plan.caseDigests.length, plan.repetitions)
}

export function openSkillEvaluationsSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_evaluations_v1 (
      principal_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'interrupted')),
      plan TEXT NOT NULL, observations TEXT NOT NULL, in_flight INTEGER,
      PRIMARY KEY (principal_id, id),
      FOREIGN KEY (principal_id, name, version) REFERENCES task_skill_candidates_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS task_skill_evaluations_running ON task_skill_evaluations_v1(principal_id) WHERE status = 'running';
    CREATE INDEX IF NOT EXISTS task_skill_evaluations_recent
      ON task_skill_evaluations_v1(principal_id, name, version, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS task_skill_evaluations_lease_end ON task_skill_evaluations_v1(principal_id, expires_at);
    CREATE TABLE IF NOT EXISTS task_skill_evaluation_admissions_v1 (
      principal_id TEXT NOT NULL, evaluation_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      admitted_at INTEGER NOT NULL, PRIMARY KEY (principal_id, evaluation_id, ordinal)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_evaluation_admissions_recent
      ON task_skill_evaluation_admissions_v1(principal_id, admitted_at);
  `)
  const recent = db.prepare(`SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND name = ? AND version = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
  const get = db.prepare('SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND id = ?')
  const expire = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
    WHERE principal_id = ? AND status = 'running' AND expires_at <= ?`)
  const running = db.prepare(`SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND status = 'running'`)
  const insert = db.prepare(`INSERT INTO task_skill_evaluations_v1
    (principal_id, id, name, version, created_at, expires_at, status, plan, observations)
    VALUES (?, ?, ?, ?, ?, ?, 'running', ?, '[]')`)
  const admit = db.prepare('UPDATE task_skill_evaluations_v1 SET in_flight = ? WHERE principal_id = ? AND id = ?')
  const recordAdmission = db.prepare(`INSERT INTO task_skill_evaluation_admissions_v1
    (principal_id, evaluation_id, ordinal, admitted_at) VALUES (?, ?, ?, ?)`)
  // Old hosts recorded the number of attempted requests in the receipt. Use
  // their lease end as the latest possible admission time for those requests.
  const committed = db.prepare(`SELECT
    (SELECT count(*) FROM task_skill_evaluation_admissions_v1 WHERE principal_id = :principal AND admitted_at > :since)
    + (SELECT coalesce(sum(max(0, json_array_length(e.observations) + (e.in_flight IS NOT NULL) -
        (SELECT count(*) FROM task_skill_evaluation_admissions_v1 a
          WHERE a.principal_id = e.principal_id AND a.evaluation_id = e.id))), 0)
      FROM task_skill_evaluations_v1 e WHERE e.principal_id = :principal AND e.expires_at > :since) AS requests`)
  const save = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = ?, observations = ?, in_flight = NULL
    WHERE principal_id = ? AND id = ?`)
  const interrupt = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted' WHERE principal_id = ? AND id = ?`)

  function committedCalls(principal: string, now: number): number {
    return Number(committed.get({ principal, since: now - SKILL_EVALUATION_BUDGET_WINDOW_MS })!.requests)
  }

  function budget(principal: string, now: number, active?: EvaluationRow): SkillEvaluationBudget {
    let reserved = 0
    // The single active lease reserves every call that has yet to be admitted.
    if (active !== undefined && Number(active.expires_at) > now) {
      const { plan, observations } = report(active, now)
      reserved = Math.max(0, plannedCalls(plan) - observations.length - Number(active.in_flight !== null))
    }
    const remaining = Math.max(0, SKILL_EVALUATION_REQUEST_LIMIT - committedCalls(principal, now) - reserved)
    return { limit: SKILL_EVALUATION_REQUEST_LIMIT, remaining, windowMs: SKILL_EVALUATION_BUDGET_WINDOW_MS }
  }

  return (principal: string, now: number, command: SkillEvaluationCommand): SkillEvaluationResult => {
    if (command.kind === 'list') {
      db.exec('BEGIN')
      try {
        const rows = recent.all(principal, command.name, command.version, SKILL_EVALUATION_PAGE_SIZE + 1, command.offset)
        const balance = budget(principal, now, running.get(principal))
        const result = { kind: 'list' as const, reports: rows.slice(0, SKILL_EVALUATION_PAGE_SIZE).map(row => report(row, now)),
          hasMore: rows.length > SKILL_EVALUATION_PAGE_SIZE, budget: balance }
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    return transaction(db, () => {
      const { id } = command
      const row = get.get(principal, id)
      if (command.kind === 'begin') {
        const plan = JSON.stringify(command.plan)
        if (row !== undefined) return row.plan === plan ? { kind: 'report', report: report(row, now) } : { kind: 'conflict' }
        expire.run(principal, now)
        if (running.get(principal) !== undefined) return { kind: 'busy' }
        const balance = budget(principal, now)
        const requested = plannedCalls(command.plan)
        if (requested > balance.remaining) return { kind: 'budget-exhausted', budget: { ...balance, requested } }
        const { name, version } = command.plan
        insert.run(principal, id, name, version, now, now + SKILL_EVALUATION_LEASE_MS, plan)
        return { kind: 'created', report: { id, plan: command.plan, status: 'running', createdAt: now, observations: [], unsettled: false } }
      }
      if (row === undefined) return { kind: 'unavailable' }
      const current = report(row, now)
      if (row.status !== 'running' && (command.kind !== 'observe' || row.in_flight === null)) return { kind: 'report', report: current }
      if (command.kind === 'interrupt') {
        interrupt.run(principal, id)
        return { kind: 'report', report: { ...current, status: 'interrupted', unsettled: current.unsettled || row.in_flight !== null } }
      }
      const ordinal = current.observations.length
      const count = plannedCalls(current.plan)
      if (command.kind === 'dispatch') {
        if (current.status !== 'running' || command.ordinal !== ordinal || row.in_flight !== null || ordinal >= count) return { kind: 'conflict' }
        // A clock correction can return earlier admissions to the rolling window.
        if (committedCalls(principal, now) >= SKILL_EVALUATION_REQUEST_LIMIT) {
          interrupt.run(principal, id)
          return { kind: 'report', report: { ...current, status: 'interrupted' } }
        }
        recordAdmission.run(principal, id, ordinal, now)
        admit.run(ordinal, principal, id)
        return { kind: 'admitted' }
      }
      const expected = evaluationTrial(current.plan, ordinal)
      const sample = command.observation
      if (row.in_flight !== ordinal || sample.caseIndex !== expected.caseIndex
        || sample.repetition !== expected.repetition || sample.variant !== expected.variant) return { kind: 'conflict' }
      const observations = [...current.observations, sample]
      const status = sample.outcome === 'cancelled' || sample.outcome === 'failed' || current.status !== 'running'
        ? 'interrupted' : observations.length === count ? 'completed' : 'running'
      save.run(status, JSON.stringify(observations), principal, id)
      return { kind: 'report', report: { ...current, status, observations, unsettled: observations.some(item => !item.usage) } }
    })
  }
}
