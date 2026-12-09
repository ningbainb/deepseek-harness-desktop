import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { GrowthReportWindow, GrowthReportSkillChange } from '../core/growth-report.ts'
import { isSkillDraftName } from '../core/skill-candidates.ts'
import { isEvaluationKey, isEvaluationModel, isEvaluationVersion, type SkillEvaluationUsage } from '../core/skill-evaluation.ts'
import type { SkillReleaseReference, SkillTrialUseEvidence, SkillTrialUseSummary } from '../core/skill-releases.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { resolveRunFeedbackSource, type RunFeedbackSource } from './run-feedback-source.ts'
import { TASK_REVIEW_RETENTION_MS } from './task-review-stats-sqlite.ts'

type Reference = Omit<SkillReleaseReference, 'description'>

const MAX_RETAINED = 256
const MAX_REFERENCES = 16
const MAX_INPUTS = 32
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const scopedId = (sessionId: string, id: string) => digest(JSON.stringify([sessionId, id]))
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function admissible(evidence: SkillTrialUseEvidence, now: number): boolean {
  return isEvaluationKey(evidence.id) && isEvaluationKey(evidence.provider) && isEvaluationModel(evidence.model)
    && timestamp(evidence.startedAt) && timestamp(evidence.finishedAt)
    && evidence.startedAt <= evidence.finishedAt && evidence.finishedAt <= now
    && ['completed', 'failed', 'cancelled'].includes(evidence.outcome)
    && evidence.inputIds.length > 0 && evidence.inputIds.length <= MAX_INPUTS && evidence.inputIds.every(isEvaluationKey)
    && evidence.inputRequestIds.length <= evidence.inputIds.length && evidence.inputRequestIds.every(isEvaluationKey)
    && evidence.references.length > 0 && evidence.references.length <= MAX_REFERENCES
    && new Set(evidence.references.map(ref => ref.name)).size === evidence.references.length
    && evidence.references.every(ref => isSkillDraftName(ref.name) && isEvaluationVersion(ref.version)
      && isEvaluationVersion(ref.revision) && /^[a-f0-9]{64}$/u.test(ref.digest))
}

function counters(usage: SkillEvaluationUsage | undefined): string | null {
  if (!usage || !timestamp(usage.inputTokens) || !timestamp(usage.outputTokens)) return null
  const { inputTokens, outputTokens, totalTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens } = usage
  return JSON.stringify({ inputTokens, outputTokens,
    ...(timestamp(totalTokens) ? { totalTokens } : {}), ...(timestamp(reasoningTokens) ? { reasoningTokens } : {}),
    ...(timestamp(cacheReadTokens) ? { cacheReadTokens } : {}), ...(timestamp(cacheWriteTokens) ? { cacheWriteTokens } : {}) })
}

export function openSkillTrialObservations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_trial_recording_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name, revision),
      FOREIGN KEY (principal_id, name, revision) REFERENCES task_skill_release_events_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_trial_observations_v1 (
      principal_id TEXT NOT NULL, id TEXT NOT NULL, session_digest TEXT NOT NULL, input_digests TEXT NOT NULL,
      task_request_digest TEXT, active_references TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'failed', 'cancelled')),
      usage TEXT, PRIMARY KEY (principal_id, id)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_trial_observations_recent
      ON task_skill_trial_observations_v1(principal_id, finished_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS task_skill_trial_observations_task
      ON task_skill_trial_observations_v1(principal_id, task_request_digest) WHERE task_request_digest IS NOT NULL;
    CREATE INDEX IF NOT EXISTS task_run_feedback_execution ON task_run_feedback(principal_id, execution_id);
    CREATE TABLE IF NOT EXISTS task_skill_trial_feedback_links_v1 (
      principal_id TEXT NOT NULL, observation_id TEXT NOT NULL, task_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      source_version TEXT NOT NULL, PRIMARY KEY (principal_id, observation_id),
      FOREIGN KEY (principal_id, observation_id) REFERENCES task_skill_trial_observations_v1 ON DELETE CASCADE,
      FOREIGN KEY (task_id, execution_id, principal_id) REFERENCES task_run_feedback ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_trial_feedback_task
      ON task_skill_trial_feedback_links_v1(principal_id, task_id, execution_id);
    CREATE TABLE IF NOT EXISTS task_skill_trial_feedback_link_times_v1 (
      principal_id TEXT NOT NULL, observation_id TEXT NOT NULL, linked_at INTEGER NOT NULL,
      PRIMARY KEY (principal_id, observation_id),
      FOREIGN KEY (principal_id, observation_id) REFERENCES task_skill_trial_feedback_links_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
  `)
  const grant = db.prepare('INSERT INTO task_skill_trial_recording_v1 VALUES (?, ?, ?)')
  const granted = db.prepare('SELECT 1 FROM task_skill_trial_recording_v1 WHERE principal_id = ? AND name = ? AND revision = ?')
  const insert = db.prepare(`INSERT INTO task_skill_trial_observations_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(principal_id, id) DO NOTHING`)
  const trim = db.prepare(`DELETE FROM task_skill_trial_observations_v1 WHERE principal_id = ? AND id IN (
    SELECT id FROM task_skill_trial_observations_v1 WHERE principal_id = ? ORDER BY finished_at DESC, id DESC LIMIT -1 OFFSET ?
  )`)
  const findTaskUses = db.prepare(`SELECT id, started_at, finished_at, outcome, active_references FROM task_skill_trial_observations_v1
    WHERE principal_id = ? AND task_request_digest = ? LIMIT 2`)
  const findReview = db.prepare(`SELECT task_id, source_version FROM task_run_feedback
    WHERE principal_id = ? AND execution_id = ? AND decision IS NOT NULL LIMIT 2`)
  const readTask = db.prepare("SELECT payload FROM ledger_rows WHERE kind = 'tasks' AND row_key IN (?, ?)")
  const unlinkReview = db.prepare('DELETE FROM task_skill_trial_feedback_links_v1 WHERE principal_id = ? AND task_id = ? AND execution_id = ?')
  const insertLink = db.prepare(`INSERT INTO task_skill_trial_feedback_links_v1
    (principal_id, observation_id, task_id, execution_id, source_version) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(principal_id, observation_id) DO NOTHING`)
  const insertLinkTime = db.prepare('INSERT INTO task_skill_trial_feedback_link_times_v1 VALUES (?, ?, ?)')
  const summarize = db.prepare(`SELECT count(*) AS calls,
      coalesce(sum(o.outcome = 'completed'), 0) AS completed, coalesce(sum(o.outcome = 'failed'), 0) AS failed,
      coalesce(sum(o.outcome = 'cancelled'), 0) AS cancelled, coalesce(sum(f.decision = 'accepted'), 0) AS accepted,
      coalesce(sum(f.decision = 'needs-work'), 0) AS needs_work
    FROM task_skill_trial_observations_v1 o JOIN json_each(o.active_references) r
    LEFT JOIN task_skill_trial_feedback_links_v1 l ON l.principal_id = o.principal_id AND l.observation_id = o.id
    LEFT JOIN task_run_feedback f ON f.principal_id = l.principal_id AND f.task_id = l.task_id
      AND f.execution_id = l.execution_id AND f.source_version = l.source_version
    WHERE o.principal_id = ? AND json_extract(r.value, '$.name') = ?
      AND json_extract(r.value, '$.version') = ? AND json_extract(r.value, '$.digest') = ?`)
  const currentDecisions = db.prepare(`SELECT coalesce(sum(decision = 'accepted'), 0) AS accepted,
      coalesce(sum(decision = 'needs-work'), 0) AS needs_work FROM (
      SELECT DISTINCT f.task_id, f.execution_id, f.decision
      FROM task_skill_trial_observations_v1 o JOIN json_each(o.active_references) r
      JOIN task_skill_trial_feedback_links_v1 l ON l.principal_id = o.principal_id AND l.observation_id = o.id
      JOIN task_run_feedback f ON f.principal_id = l.principal_id AND f.task_id = l.task_id
        AND f.execution_id = l.execution_id AND f.source_version = l.source_version
      WHERE o.principal_id = ? AND o.provider = ? AND o.model = ? AND o.started_at >= ?
        AND o.outcome = 'completed' AND f.decision IS NOT NULL
        AND json_extract(r.value, '$.name') = ? AND json_extract(r.value, '$.version') = ?
        AND json_extract(r.value, '$.digest') = ? AND json_extract(r.value, '$.revision') = ?
        AND NOT EXISTS (SELECT 1 FROM task_skill_trial_observations_v1 other
          WHERE other.principal_id = o.principal_id AND other.task_request_digest = o.task_request_digest AND other.id <> o.id)
    )`)

  // A retained review and a single unambiguous completed use must still refer
  // to the same execution, source version, and owner's decision.
  const exactGrowthVotes = `
    SELECT o.id, o.active_references, o.started_at, o.finished_at, o.provider, o.model, f.decision,
      max(t.linked_at, o.finished_at, f.reviewed_at) AS proven_at
    FROM task_review_sources_v1 s
    JOIN task_run_feedback f USING (principal_id, task_id, execution_id, source_version)
    JOIN task_skill_trial_feedback_links_v1 l USING (principal_id, task_id, execution_id, source_version)
    JOIN task_skill_trial_observations_v1 o ON o.principal_id = l.principal_id AND o.id = l.observation_id
    LEFT JOIN task_skill_trial_feedback_link_times_v1 t ON t.principal_id = l.principal_id AND t.observation_id = l.observation_id
    WHERE s.principal_id = $owner AND s.feedback_revision = f.revision AND f.decision IS NOT NULL
      AND s.reviewed_at BETWEEN $retainedSince AND $asOf AND o.finished_at <= $asOf
      AND (t.linked_at IS NULL OR t.linked_at <= $asOf)
      AND o.outcome = 'completed' AND o.task_request_digest IS NOT NULL AND json_array_length(o.active_references) = 1
      AND NOT EXISTS (SELECT 1 FROM task_skill_trial_observations_v1 other
        WHERE other.principal_id = o.principal_id AND other.task_request_digest = o.task_request_digest
          AND other.id <> o.id AND other.finished_at <= $asOf)
  `
  const reusedInWindow = db.prepare(`
    SELECT (finished_at / 86400000) AS utc_day, count(*) AS reused FROM (${exactGrowthVotes})
    WHERE decision = 'accepted' AND finished_at >= $startAt
    GROUP BY utc_day ORDER BY utc_day
  `)
  const verifiedInWindow = db.prepare(`
    WITH exact_votes AS (${exactGrowthVotes}), ranked AS (
      SELECT r.name, r.to_version AS version, v.decision, v.proven_at,
        row_number() OVER (PARTITION BY r.name, r.revision ORDER BY v.proven_at, v.id) AS vote,
        count(*) FILTER (WHERE v.decision = 'needs-work') OVER (PARTITION BY r.name, r.revision) AS needs_work
      FROM exact_votes v JOIN task_skill_release_events_v1 r ON r.principal_id = $owner
        AND r.name = json_extract(v.active_references, '$[0].name')
        AND r.revision = json_extract(v.active_references, '$[0].revision')
        AND r.to_version = json_extract(v.active_references, '$[0].version')
      JOIN task_skill_release_automatic_v1 a USING (principal_id, name, revision)
      JOIN task_skill_trial_recording_v1 g USING (principal_id, name, revision)
      WHERE a.kind = 'trial' AND r.action = 'enable' AND r.subject_version = r.to_version
        AND v.provider = a.provider AND v.model = a.model AND v.started_at >= r.created_at
        AND json_extract(v.active_references, '$[0].digest') = a.candidate_digest
    )
    SELECT name, version, proven_at FROM ranked
    WHERE vote = 2 AND decision = 'accepted' AND needs_work = 0 AND proven_at BETWEEN $startAt AND $asOf
    ORDER BY proven_at DESC, name, version DESC
  `)

  function isRecording(principal: string, name: string, revision: number): boolean {
    return granted.get(principal, name, revision) !== undefined
  }

  function linkReview(principal: string, source: RunFeedbackSource, hasDecision: boolean, now: number): Reference[] {
    const rows = findTaskUses.all(principal, scopedId(source.sessionId, source.executionId))
    unlinkReview.run(principal, source.taskId, source.executionId)
    const applicable = rows.filter(row => row.outcome === 'completed'
      && Number(row.started_at) >= source.startedAt && Number(row.finished_at) <= source.finishedAt)
    if (hasDecision && rows.length === 1 && applicable.length === 1) {
      const observationId = applicable[0]!.id
      if (insertLink.run(principal, observationId, source.taskId, source.executionId, source.sourceVersion).changes === 1) {
        insertLinkTime.run(principal, observationId, now)
      }
    }
    return applicable.flatMap(row => JSON.parse(String(row.active_references)) as Reference[])
  }

  function linkReviewedRequest(principal: string, sessionId: string, executionId: string, now: number): void {
    const existing = findReview.all(principal, executionId)
    if (existing.length !== 1) return
    const row = existing[0]!
    const taskId = String(row.task_id)
    const tasks = readTask.all(JSON.stringify([taskId, 0]), JSON.stringify([taskId, 1]))
      .map(item => JSON.parse(String(item.payload)) as TaskRecord)
    const source = resolveRunFeedbackSource(tasks, { taskId, executionId })
    if (source?.sessionId === sessionId && source.sourceVersion === row.source_version) linkReview(principal, source, true, now)
  }

  return {
    allow(principal: string, name: string, revision: number) { grant.run(principal, name, revision) },
    isRecording,
    growthReport(owner: string, { startAt, asOf }: GrowthReportWindow) {
      const bounds = { owner, startAt, asOf, retainedSince: asOf - TASK_REVIEW_RETENTION_MS }
      const changes: GrowthReportSkillChange[] = verifiedInWindow.all(bounds)
        .map(row => ({ name: String(row.name), kind: 'stable', version: Number(row.version), occurredAt: Number(row.proven_at) }))
      const dailyReuse = reusedInWindow.all(bounds).map(row => ({
        day: new Date(Number(row.utc_day) * 86_400_000).toISOString().slice(0, 10), count: Number(row.reused),
      }))
      return { reused: dailyReuse.reduce((total, day) => total + day.count, 0), changes, dailyReuse }
    },
    summary(principal: string, name: string, version: number, digestValue: string, recording: boolean): SkillTrialUseSummary {
      const row = summarize.get(principal, name, version, digestValue)!
      return { recording, calls: Number(row.calls), completed: Number(row.completed), failed: Number(row.failed),
        cancelled: Number(row.cancelled), accepted: Number(row.accepted), needsWork: Number(row.needs_work) }
    },
    decisions(principal: string, ref: Reference, provider: string, model: string, releasedAt: number) {
      const row = currentDecisions.get(principal, provider, model, releasedAt, ref.name, ref.version, ref.digest, ref.revision)!
      return { accepted: Number(row.accepted), needsWork: Number(row.needs_work) }
    },
    observe(principal: string, sessionId: string, evidence: SkillTrialUseEvidence, now: number, current: (ref: Reference) => boolean): Reference[] | undefined {
      if (!isEvaluationKey(sessionId) || !admissible(evidence, now)) return undefined
      const refs = evidence.references.filter(ref => current(ref) && isRecording(principal, ref.name, ref.revision))
        .map(({ name, version, digest, revision }) => ({ name, version, digest, revision }))
      if (!refs.length) return undefined
      // A result cannot be attributed if more than one skill or admitted input
      // could have produced it. Keep these observations for request counts only.
      const taskRequest = evidence.references.length === 1 && evidence.inputIds.length === 1 && evidence.inputRequestIds.length === 1
        ? scopedId(sessionId, evidence.inputRequestIds[0]!) : null
      const inserted = insert.run(principal, evidence.id, digest(sessionId), JSON.stringify(evidence.inputIds.map(id => scopedId(sessionId, id))),
        taskRequest, JSON.stringify(refs), evidence.startedAt, evidence.finishedAt, evidence.provider, evidence.model,
        evidence.outcome, evidence.references.length === 1 ? counters(evidence.usage) : null)
      if (inserted.changes === 0) return []
      trim.run(principal, principal, MAX_RETAINED)
      // The settled provider receipt and the explicit task review can reach
      // the worker in either order.
      if (taskRequest !== null) linkReviewedRequest(principal, sessionId, evidence.inputRequestIds[0]!, now)
      return taskRequest === null ? [] : refs
    },
    linkReview,
  }
}
