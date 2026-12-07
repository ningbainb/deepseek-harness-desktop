import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  evaluationCallCount, evaluationTrial, SKILL_EVALUATION_LEASE_MS, SKILL_EVALUATION_PAGE_SIZE, type SkillEvaluationCommand,
  type SkillEvaluationObservation, type SkillEvaluationPlan, type SkillEvaluationReport, type SkillEvaluationResult,
} from '../core/skill-evaluation.ts'
import { transaction } from './private-sqlite.ts'

function report(row: Record<string, SQLOutputValue>, now: number): SkillEvaluationReport {
  const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
  const status = row.status === 'running' && Number(row.expires_at) <= now ? 'interrupted' : row.status as SkillEvaluationReport['status']
  return { id: String(row.id), plan: JSON.parse(String(row.plan)) as SkillEvaluationPlan, createdAt: Number(row.created_at), status,
    observations, unsettled: (status === 'interrupted' && row.in_flight !== null) || observations.some(sample => !sample.usage) }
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
  `)
  const recent = db.prepare(`SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND name = ? AND version = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
  const get = db.prepare('SELECT * FROM task_skill_evaluations_v1 WHERE principal_id = ? AND id = ?')
  const expire = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted'
    WHERE principal_id = ? AND status = 'running' AND expires_at <= ?`)
  const busy = db.prepare(`SELECT 1 FROM task_skill_evaluations_v1 WHERE principal_id = ? AND status = 'running'`)
  const insert = db.prepare(`INSERT INTO task_skill_evaluations_v1
    (principal_id, id, name, version, created_at, expires_at, status, plan, observations)
    VALUES (?, ?, ?, ?, ?, ?, 'running', ?, '[]')`)
  const admit = db.prepare('UPDATE task_skill_evaluations_v1 SET in_flight = ? WHERE principal_id = ? AND id = ?')
  const save = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = ?, observations = ?, in_flight = NULL
    WHERE principal_id = ? AND id = ?`)
  const interrupt = db.prepare(`UPDATE task_skill_evaluations_v1 SET status = 'interrupted' WHERE principal_id = ? AND id = ?`)

  return (principal: string, now: number, command: SkillEvaluationCommand): SkillEvaluationResult => {
    if (command.kind === 'list') {
      const rows = recent.all(principal, command.name, command.version, SKILL_EVALUATION_PAGE_SIZE + 1, command.offset)
      return { kind: 'list', reports: rows.slice(0, SKILL_EVALUATION_PAGE_SIZE).map(row => report(row, now)),
        hasMore: rows.length > SKILL_EVALUATION_PAGE_SIZE }
    }
    return transaction(db, () => {
      const { id } = command
      const row = get.get(principal, id)
      if (command.kind === 'begin') {
        const plan = JSON.stringify(command.plan)
        if (row !== undefined) return row.plan === plan ? { kind: 'report', report: report(row, now) } : { kind: 'conflict' }
        expire.run(principal, now)
        if (busy.get(principal) !== undefined) return { kind: 'busy' }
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
      const count = evaluationCallCount(current.plan.caseDigests.length, current.plan.repetitions)
      if (command.kind === 'dispatch') {
        if (current.status !== 'running' || command.ordinal !== ordinal || row.in_flight !== null || ordinal >= count) return { kind: 'conflict' }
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
