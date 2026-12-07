import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { evaluationCallCount, type SkillEvaluationObservation, type SkillEvaluationPlan } from '../core/skill-evaluation.ts'
import type { SkillReleaseCommand, SkillReleaseEvent, SkillReleaseReference, SkillReleaseResult } from '../core/skill-releases.ts'
import { transaction } from './private-sqlite.ts'
import { openSkillTrialObservations } from './skill-trial-observations-sqlite.ts'

type Row = Record<string, SQLOutputValue>

function event(row: Row): SkillReleaseEvent {
  return { id: String(row.id), action: row.action as SkillReleaseEvent['action'], revision: Number(row.revision),
    version: Number(row.subject_version), fromVersion: row.from_version === null ? null : Number(row.from_version),
    toVersion: row.to_version === null ? null : Number(row.to_version),
    evaluationId: row.evaluation_id === null ? null : String(row.evaluation_id), createdAt: Number(row.created_at) }
}

function reference(row: Row): SkillReleaseReference {
  return { name: String(row.name), version: Number(row.version), digest: String(row.digest),
    revision: Number(row.revision), description: String(row.description) }
}

function qualifies(row: Row): boolean {
  const plan = JSON.parse(String(row.plan)) as SkillEvaluationPlan
  const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
  const controls = observations[0]?.controlsDigest
  return observations.length === evaluationCallCount(plan.caseDigests.length, plan.repetitions)
    && controls !== undefined && /^[a-f0-9]{64}$/u.test(controls)
    && observations.every(sample => sample.controlsDigest === controls && sample.outcome === 'stop'
      && (sample.variant === 'baseline' || sample.matched))
}

export function openSkillReleasesSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_release_events_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('enable', 'restore', 'disable')), subject_version INTEGER NOT NULL,
      from_version INTEGER, to_version INTEGER, evaluation_id TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name, revision), UNIQUE (principal_id, name, id),
      FOREIGN KEY (principal_id, name, subject_version) REFERENCES task_skill_candidates_v1
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_release_targets ON task_skill_release_events_v1(principal_id, name, to_version);
    CREATE TABLE IF NOT EXISTS task_skill_release_current_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name),
      FOREIGN KEY (principal_id, name, revision) REFERENCES task_skill_release_events_v1
    ) WITHOUT ROWID, STRICT;
  `)
  const observations = openSkillTrialObservations(db)
  const candidate = db.prepare('SELECT digest FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const previous = db.prepare('SELECT * FROM task_skill_release_events_v1 WHERE principal_id = ? AND name = ? AND id = ?')
  const recent = db.prepare('SELECT * FROM task_skill_release_events_v1 WHERE principal_id = ? AND name = ? ORDER BY revision DESC LIMIT 8')
  const seen = db.prepare('SELECT 1 FROM task_skill_release_events_v1 WHERE principal_id = ? AND name = ? AND to_version = ? LIMIT 1')
  const head = db.prepare(`SELECT h.revision, h.name, t.version, t.digest, t.description
    FROM task_skill_release_current_v1 h JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
    LEFT JOIN task_skill_candidates_v1 t ON t.principal_id = h.principal_id AND t.name = h.name AND t.version = r.to_version
    WHERE h.principal_id = ? AND h.name = ?`)
  const active = `FROM task_skill_release_current_v1 h JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
    JOIN task_skill_candidates_v1 t ON t.principal_id = h.principal_id AND t.name = h.name AND t.version = r.to_version`
  const catalog = db.prepare(`SELECT h.revision, t.name, t.version, t.digest, t.description ${active} WHERE h.principal_id = ? ORDER BY h.name`)
  const resolve = db.prepare(`SELECT h.revision, t.* ${active}
    WHERE h.principal_id = ? AND h.name = ? AND h.revision = ? AND t.version = ? AND t.digest = ?`)
  const evaluations = db.prepare(`SELECT id, plan, observations FROM task_skill_evaluations_v1
    WHERE principal_id = ? AND name = ? AND version = ? AND status = 'completed'
      AND json_extract(plan, '$.candidateDigest') = ? AND json_extract(plan, '$.baselineVersion') = ?
      AND json_extract(plan, '$.baselineDigest') IS ? ORDER BY created_at DESC, id DESC`)
  const insert = db.prepare('INSERT INTO task_skill_release_events_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
  const setHead = db.prepare(`INSERT INTO task_skill_release_current_v1 VALUES (?, ?, ?)
    ON CONFLICT (principal_id, name) DO UPDATE SET revision = excluded.revision`)

  function eligible(principal: string, name: string, version: number, digest: string, current: SkillReleaseReference | null): string | null {
    if (current && current.version >= version) return null
    for (const row of evaluations.iterate(principal, name, version, digest, current?.version ?? 0, current?.digest ?? null)) {
      if (qualifies(row)) return String(row.id)
    }
    return null
  }

  function release(principal: string, now: number, command: SkillReleaseCommand): SkillReleaseResult {
    if (command.kind === 'observe') return transaction(db, () => {
      const recorded = observations.observe(principal, command.sessionId, command.evidence, now, ref => {
        const current = head.get(principal, ref.name)
        return current?.revision === ref.revision && current.version === ref.version && current.digest === ref.digest
      })
      return { kind: recorded ? 'observed' : 'unavailable' }
    })
    if (command.kind === 'catalog') return { kind: 'catalog', skills: catalog.all(principal).map(reference) }
    if (command.kind === 'resolve') {
      const { name, revision, version, digest } = command.reference
      const row = resolve.get(principal, name, revision, version, digest)
      if (row === undefined) return { kind: 'unavailable' }
      const text = String(row.manifest)
      if (createHash('sha256').update(text).digest('hex') !== digest) return { kind: 'unavailable' }
      return { kind: 'definition', skill: reference(row), body: text.slice(Number(row.body_offset), -1) }
    }
    const { name, version } = command.kind === 'transition' ? command.input : command
    if (command.kind === 'state') {
      db.exec('BEGIN')
      try {
        const target = candidate.get(principal, name, version)
        const saved = head.get(principal, name)
        const current = saved?.version == null ? null : reference(saved)
        const result: SkillReleaseResult = target === undefined ? { kind: 'unavailable' } : { kind: 'state', state: {
          revision: Number(saved?.revision ?? 0), current,
          activatedBefore: seen.get(principal, name, version) !== undefined,
          eligibleEvaluationId: eligible(principal, name, version, String(target.digest), current),
          history: recent.all(principal, name).map(event),
          usage: observations.summary(principal, name, version, String(target.digest),
            current?.version === version && observations.isRecording(principal, name, current.revision)),
        } }
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    return transaction(db, () => {
      const { id, action, digest, expectedRevision, trackUsage } = command.input
      const target = candidate.get(principal, name, version)
      if (!target) return { kind: 'unavailable' }
      if (target.digest !== digest) return { kind: 'conflict' }
      const committed = previous.get(principal, name, id)
      if (committed) {
        const prior = event(committed)
        return prior.version === version && prior.action === action && prior.revision === expectedRevision + 1
          && observations.isRecording(principal, name, prior.revision) === (trackUsage === true)
          ? { kind: 'replayed', event: prior } : { kind: 'conflict' }
      }
      const saved = head.get(principal, name)
      if (Number(saved?.revision ?? 0) !== expectedRevision) return { kind: 'conflict' }
      const current = saved?.version == null ? null : reference(saved)
      const isActive = current?.version === version
      if (isActive !== (action === 'disable')) return { kind: 'conflict' }
      const evaluationId = action === 'enable' ? eligible(principal, name, version, digest, current) : null
      if ((action === 'enable' && evaluationId === null) || (action === 'restore' && !seen.get(principal, name, version))) {
        return { kind: 'evidence-required' }
      }
      const toVersion = action === 'disable' ? null : version
      const next = expectedRevision + 1
      const row = insert.get(principal, name, next, id, action, version, current?.version ?? null, toVersion, evaluationId, now)
      if (!row) throw new Error('Skill release was not recorded')
      if (trackUsage === true && toVersion !== null) observations.allow(principal, name, next)
      setHead.run(principal, name, next)
      return { kind: 'transitioned', event: event(row) }
    })
  }
  return Object.assign(release, { linkReview: observations.linkReview })
}
