import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  MAX_PENDING_SKILL_DRAFTS, MAX_SKILL_AUTOMATION_ATTEMPTS_PER_DAY,
  type SkillAutomationCommand, type SkillAutomationJob, type SkillAutomationResult, type SkillAutomationState,
} from '../core/skill-automation.ts'
import { parseSkillDistillationReply } from '../core/skill-distillation.ts'
import { transaction } from './private-sqlite.ts'
import type { ReadSkillDistillation } from './skill-opportunities-sqlite.ts'
import { TASK_REVIEW_RETENTION_MS } from './task-review-stats-sqlite.ts'

const DAY_MS = 86_400_000
const ATTEMPT_RETENTION_DAYS = TASK_REVIEW_RETENTION_MS / DAY_MS
const LEASE_MS = 2 * 60_000
const RETRY_MS = 15 * 60_000
const SCAN_PAGE_SIZE = 8

const CURRENT_RECEIPT = `task_review_sources_v1 s JOIN task_run_feedback f
  ON f.task_id = s.task_id AND f.execution_id = s.execution_id AND f.principal_id = s.principal_id
  AND f.source_version = s.source_version AND f.revision = s.feedback_revision`

type Row = Record<string, SQLOutputValue>
type Settings = Omit<SkillAutomationState, 'drafts'>

export function openSkillAutomationSqlite(db: DatabaseSync, readEvidence: ReadSkillDistillation) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_automation_settings_v1 (
      principal_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      revision INTEGER NOT NULL CHECK (revision > 0), locale TEXT NOT NULL CHECK (locale IN ('zh', 'en'))
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_automation_queue_v1 (
      principal_id TEXT NOT NULL, task_id TEXT NOT NULL, review_sequence INTEGER NOT NULL, available_at INTEGER NOT NULL,
      PRIMARY KEY (principal_id, task_id)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_automation_queue_due
      ON task_skill_automation_queue_v1(principal_id, available_at);
    CREATE TABLE IF NOT EXISTS task_skill_automation_decisions_v1 (
      principal_id TEXT NOT NULL, task_id TEXT NOT NULL, evidence_key TEXT NOT NULL,
      expires_at INTEGER NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('ready', 'skipped', 'dismissed', 'defer')),
      retry_at INTEGER, PRIMARY KEY (principal_id, task_id, evidence_key),
      CHECK ((outcome = 'defer') = (retry_at IS NOT NULL))
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_automation_drafts_v1 (
      principal_id TEXT NOT NULL, task_id TEXT NOT NULL, evidence_key TEXT NOT NULL,
      created_at INTEGER NOT NULL, base_version INTEGER NOT NULL CHECK (base_version >= 0), name TEXT NOT NULL,
      description TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (principal_id, task_id),
      FOREIGN KEY (principal_id, task_id, evidence_key) REFERENCES task_skill_automation_decisions_v1 ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_automation_leases_v1 (
      principal_id TEXT PRIMARY KEY, lease_id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL, source_proof TEXT NOT NULL, policy_revision INTEGER NOT NULL,
      review_revision INTEGER NOT NULL, expires_at INTEGER NOT NULL
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_automation_attempts_v1 (
      lease_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, utc_day INTEGER NOT NULL
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_automation_attempts_day
      ON task_skill_automation_attempts_v1(principal_id, utc_day);

    CREATE TRIGGER IF NOT EXISTS task_skill_automation_revoked
    AFTER INSERT ON task_review_mode_v1 WHEN NEW.mode = 'off'
    BEGIN
      UPDATE task_skill_automation_settings_v1 SET enabled = 0, revision = revision + 1
        WHERE principal_id = NEW.principal_id AND enabled = 1;
      DELETE FROM task_skill_automation_queue_v1 WHERE principal_id = NEW.principal_id;
      DELETE FROM task_skill_automation_drafts_v1 WHERE principal_id = NEW.principal_id;
      DELETE FROM task_skill_automation_decisions_v1 WHERE principal_id = NEW.principal_id;
      DELETE FROM task_skill_automation_leases_v1 WHERE principal_id = NEW.principal_id;
    END;
    CREATE TRIGGER IF NOT EXISTS task_skill_automation_receipt_added
    AFTER INSERT ON task_review_sources_v1
    WHEN EXISTS (SELECT 1 FROM task_skill_automation_settings_v1 WHERE principal_id = NEW.principal_id AND enabled = 1)
    BEGIN
      INSERT INTO task_skill_automation_queue_v1 VALUES (NEW.principal_id, NEW.task_id, NEW.sequence, 0)
      ON CONFLICT (principal_id, task_id) DO UPDATE SET
        review_sequence = max(review_sequence, excluded.review_sequence), available_at = 0;
    END;
    CREATE TRIGGER IF NOT EXISTS task_skill_automation_receipt_removed
    AFTER DELETE ON task_review_sources_v1
    BEGIN
      DELETE FROM task_skill_automation_queue_v1 WHERE principal_id = OLD.principal_id AND task_id = OLD.task_id
        AND NOT EXISTS (SELECT 1 FROM task_review_sources_v1 WHERE principal_id = OLD.principal_id AND task_id = OLD.task_id);
      INSERT INTO task_skill_automation_queue_v1
        SELECT OLD.principal_id, OLD.task_id, OLD.sequence, 0
        WHERE EXISTS (SELECT 1 FROM task_skill_automation_settings_v1 WHERE principal_id = OLD.principal_id AND enabled = 1)
          AND EXISTS (SELECT 1 FROM task_review_sources_v1 WHERE principal_id = OLD.principal_id AND task_id = OLD.task_id)
      ON CONFLICT (principal_id, task_id) DO UPDATE SET
        review_sequence = max(review_sequence, excluded.review_sequence), available_at = 0;
    END;
  `)

  const readSettings = db.prepare('SELECT enabled, revision, locale FROM task_skill_automation_settings_v1 WHERE principal_id = ?')
  const writeSettings = db.prepare('INSERT OR REPLACE INTO task_skill_automation_settings_v1 VALUES (?, ?, ?, ?)')
  const activeReview = db.prepare("SELECT revision FROM task_review_mode_v1 WHERE principal_id = ? AND mode = 'active'")
  const seedQueue = db.prepare(`
    INSERT INTO task_skill_automation_queue_v1
      SELECT s.principal_id, s.task_id, max(s.sequence), 0 FROM ${CURRENT_RECEIPT}
      WHERE s.principal_id = ? AND s.reviewed_at >= ? AND f.decision = 'accepted'
      GROUP BY s.principal_id, s.task_id HAVING count(*) >= 2
    ON CONFLICT (principal_id, task_id) DO UPDATE SET
      review_sequence = excluded.review_sequence, available_at = 0
  `)
  const exactReceipts = db.prepare(`
    SELECT s.sequence, s.execution_id, s.reviewed_at FROM ${CURRENT_RECEIPT}
    WHERE s.principal_id = ? AND s.task_id = ? AND s.sequence IN (?, ?)
      AND s.reviewed_at BETWEEN ? AND ? AND f.decision = 'accepted'
    ORDER BY s.sequence
  `)
  const futureReview = db.prepare(`
    SELECT min(s.reviewed_at) AS next_at FROM ${CURRENT_RECEIPT}
    WHERE s.principal_id = ? AND s.task_id = ? AND s.reviewed_at > ? AND f.decision IS NOT NULL
  `)
  const queueDue = db.prepare('SELECT 1 FROM task_skill_automation_queue_v1 WHERE principal_id = ? AND available_at <= ? LIMIT 1')
  const scanQueue = db.prepare(`
    SELECT task_id FROM task_skill_automation_queue_v1 WHERE principal_id = ? AND available_at <= ?
    ORDER BY review_sequence DESC, task_id LIMIT ?
  `)
  const postponeQueueItem = db.prepare('UPDATE task_skill_automation_queue_v1 SET available_at = ? WHERE principal_id = ? AND task_id = ?')
  const removeQueueItem = db.prepare('DELETE FROM task_skill_automation_queue_v1 WHERE principal_id = ? AND task_id = ?')
  const expireDecisions = db.prepare('DELETE FROM task_skill_automation_decisions_v1 WHERE principal_id = ? AND expires_at < ?')
  const readDecision = db.prepare(`
    SELECT outcome, retry_at FROM task_skill_automation_decisions_v1
    WHERE principal_id = ? AND task_id = ? AND evidence_key = ?
  `)
  const writeDecision = db.prepare(`
    INSERT INTO task_skill_automation_decisions_v1 VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (principal_id, task_id, evidence_key) DO UPDATE SET
      expires_at = excluded.expires_at, outcome = excluded.outcome, retry_at = excluded.retry_at
  `)
  const readDrafts = db.prepare(`
    SELECT task_id, evidence_key, created_at, base_version, name FROM task_skill_automation_drafts_v1
    WHERE principal_id = ? ORDER BY created_at DESC, task_id LIMIT ?
  `)
  const readDraft = db.prepare('SELECT * FROM task_skill_automation_drafts_v1 WHERE principal_id = ? AND task_id = ?')
  const writeDraft = db.prepare('INSERT OR REPLACE INTO task_skill_automation_drafts_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  const removeDraft = db.prepare('DELETE FROM task_skill_automation_drafts_v1 WHERE principal_id = ? AND task_id = ? AND evidence_key = ?')
  const readLease = db.prepare('SELECT * FROM task_skill_automation_leases_v1 WHERE principal_id = ? AND expires_at > ?')
  const writeLease = db.prepare('INSERT OR REPLACE INTO task_skill_automation_leases_v1 VALUES (?, ?, ?, ?, ?, ?, ?)')
  const removeLease = db.prepare('DELETE FROM task_skill_automation_leases_v1 WHERE principal_id = ? AND lease_id = ?')
  const attempts = db.prepare(`
    SELECT count(*) FILTER (WHERE utc_day = $day) AS used, max(utc_day) AS newest
    FROM task_skill_automation_attempts_v1 WHERE principal_id = $owner AND utc_day >= $day
  `)
  const issuedToken = db.prepare('SELECT 1 FROM task_skill_automation_attempts_v1 WHERE lease_id = ?')
  const recordAttempt = db.prepare('INSERT INTO task_skill_automation_attempts_v1 VALUES (?, ?, ?)')
  const expireAttempts = db.prepare('DELETE FROM task_skill_automation_attempts_v1 WHERE principal_id = ? AND utc_day < ?')

  function read<T>(operation: () => T): T {
    db.exec('BEGIN')
    try {
      const result = operation()
      db.exec('COMMIT')
      return result
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  function settings(principal: string): Settings {
    const row = readSettings.get(principal)
    return { enabled: row?.enabled === 1, revision: Number(row?.revision ?? 0), locale: row?.locale === 'en' ? 'en' : 'zh' }
  }

  function currentEvidence(principal: string, taskId: string, revision: number, now: number) {
    const evidence = readEvidence(principal, taskId, revision, now)
    if (evidence?.runs.length !== 2 || evidence.sequences.length !== 2) return undefined
    const rows = exactReceipts.all(principal, taskId, evidence.sequences[0]!, evidence.sequences[1]!, now - TASK_REVIEW_RETENTION_MS, now)
    if (rows.length !== 2 || rows.some((row, index) => row.sequence !== evidence.sequences[index]
      || row.execution_id !== evidence.runs[index]?.requestId)) return undefined
    // Review revisions fence work in progress. A pause and resume can retain
    // decisions about an unchanged pair, with a proof from the new revision.
    const key = createHash('sha256').update(JSON.stringify([evidence.sequences, evidence.runs, evidence.candidate])).digest('hex')
    const expiresAt = Math.min(...rows.map(row => Number(row.reviewed_at))) + TASK_REVIEW_RETENTION_MS
    return { key, expiresAt, proof: evidence.proof, candidate: evidence.candidate }
  }

  function matchesDraft(row: Row, key: string, now: number): boolean {
    const createdAt = Number(row.created_at)
    return row.evidence_key === key && createdAt >= now - TASK_REVIEW_RETENTION_MS && createdAt <= now
  }

  function currentSummary(principal: string, row: Row, revision: number, now: number) {
    const taskId = String(row.task_id)
    const evidence = currentEvidence(principal, taskId, revision, now)
    if (evidence === undefined || !matchesDraft(row, evidence.key, now)) return undefined
    return { taskId, name: String(row.name), baseVersion: Number(row.base_version),
      createdAt: Number(row.created_at), sourceProof: evidence.proof }
  }

  function state(principal: string, now: number): SkillAutomationState {
    const policy = settings(principal)
    const revision = activeReview.get(principal)?.revision
    if (typeof revision !== 'number') return { ...policy, drafts: [] }
    const drafts = readDrafts.all(principal, MAX_PENDING_SKILL_DRAFTS).flatMap(row => {
      const draft = currentSummary(principal, row, revision, now)
      return draft === undefined ? [] : [draft]
    })
    return { ...policy, drafts }
  }

  function changeSettings(principal: string, now: number, command: Extract<SkillAutomationCommand, { kind: 'settings' }>): SkillAutomationResult {
    const policy = settings(principal)
    if (policy.revision !== command.revision) return { kind: 'conflict', state: state(principal, now) }
    if (policy.enabled === command.enabled && policy.locale === command.locale) return { kind: 'state', state: state(principal, now) }
    if (command.enabled && activeReview.get(principal) === undefined) return { kind: 'unavailable' }
    writeSettings.run(principal, Number(command.enabled), policy.revision + 1, command.locale)
    if (command.enabled && !policy.enabled) seedQueue.run(principal, now - TASK_REVIEW_RETENTION_MS)
    return { kind: 'state', state: state(principal, now) }
  }

  function accessDraft(principal: string, taskId: string, proof: string, now: number, dismiss: boolean): SkillAutomationResult {
    const revision = activeReview.get(principal)?.revision
    if (typeof revision !== 'number') return { kind: 'unavailable' }
    const evidence = currentEvidence(principal, taskId, revision, now)
    if (evidence?.proof !== proof) return { kind: 'unavailable' }
    if (dismiss && readDecision.get(principal, taskId, evidence.key)?.outcome === 'dismissed') return { kind: 'finished' }
    const row = readDraft.get(principal, taskId)
    if (row === undefined || !matchesDraft(row, evidence.key, now)) return { kind: 'unavailable' }
    if (!dismiss) {
      const reply = parseSkillDistillationReply({ sources: 2, draft: { name: row.name, description: row.description,
        body: row.body, baseVersion: row.base_version, sourceProof: evidence.proof } })
      return reply === undefined ? { kind: 'unavailable' } : { kind: 'preview', reply, reviewRevision: revision }
    }
    removeDraft.run(principal, taskId, evidence.key)
    writeDecision.run(principal, taskId, evidence.key, evidence.expiresAt, 'dismissed', null)
    return { kind: 'finished' }
  }

  function scanPolicy(principal: string, now: number) {
    const policy = settings(principal)
    if (!policy.enabled) return undefined
    const reviewRevision = activeReview.get(principal)?.revision
    if (typeof reviewRevision !== 'number') return undefined
    const held = readLease.get(principal, now)
    if (held?.policy_revision === policy.revision && held.review_revision === reviewRevision) return undefined
    const utcDay = Math.floor(now / DAY_MS)
    const budget = attempts.get({ $owner: principal, $day: utcDay })
    if (Number(budget?.used) >= MAX_SKILL_AUTOMATION_ATTEMPTS_PER_DAY) return undefined
    // A large clock rollback could revisit a day whose budget was already reaped.
    if (typeof budget?.newest === 'number' && budget.newest - utcDay >= ATTEMPT_RETENTION_DAYS) return undefined
    return { policy, reviewRevision, utcDay }
  }

  function canStoreDraft(principal: string, reviewRevision: number, now: number, reclaim: boolean): boolean {
    const rows = readDrafts.all(principal, MAX_PENDING_SKILL_DRAFTS)
    if (rows.length < MAX_PENDING_SKILL_DRAFTS) return true
    const stale = rows.find(row => currentSummary(principal, row, reviewRevision, now) === undefined)
    if (stale === undefined) return false
    if (reclaim) removeDraft.run(principal, stale.task_id, stale.evidence_key)
    return true
  }

  function advanceQueue(principal: string, taskId: string, now: number, retryAt?: number): void {
    const future = futureReview.get(principal, taskId, now)?.next_at
    const next = Math.min(retryAt ?? Infinity, typeof future === 'number' ? future : Infinity)
    if (Number.isFinite(next)) postponeQueueItem.run(next, principal, taskId)
    else removeQueueItem.run(principal, taskId)
  }

  function claim(principal: string, now: number, leaseId: string): SkillAutomationResult {
    const admission = scanPolicy(principal, now)
    if (admission === undefined || issuedToken.get(leaseId) !== undefined) return { kind: 'idle' }
    const { policy, reviewRevision, utcDay } = admission
    if (!canStoreDraft(principal, reviewRevision, now, false)) return { kind: 'idle' }
    expireDecisions.run(principal, now)
    for (const row of scanQueue.all(principal, now, SCAN_PAGE_SIZE)) {
      const taskId = String(row.task_id)
      const evidence = currentEvidence(principal, taskId, reviewRevision, now)
      if (evidence !== undefined) {
        const decision = readDecision.get(principal, taskId, evidence.key)
        if (decision === undefined || (decision.outcome === 'defer' && Number(decision.retry_at) <= now)) {
          const job: SkillAutomationJob = { leaseId, taskId, reviewRevision, locale: policy.locale, sourceProof: evidence.proof }
          recordAttempt.run(leaseId, principal, utcDay)
          writeLease.run(principal, leaseId, taskId, evidence.proof, policy.revision, reviewRevision, now + LEASE_MS)
          expireAttempts.run(principal, utcDay - ATTEMPT_RETENTION_DAYS + 1)
          return { kind: 'job', job }
        }
        advanceQueue(principal, taskId, now, typeof decision.retry_at === 'number' ? decision.retry_at : undefined)
      } else {
        advanceQueue(principal, taskId, now)
      }
    }
    return { kind: 'idle' }
  }

  function checkedLease(principal: string, now: number, leaseId: string) {
    const policy = settings(principal)
    if (!policy.enabled) return undefined
    const lease = readLease.get(principal, now)
    if (lease?.lease_id !== leaseId || lease.policy_revision !== policy.revision) return undefined
    const reviewRevision = activeReview.get(principal)?.revision
    if (typeof reviewRevision !== 'number' || lease.review_revision !== reviewRevision) return undefined
    const taskId = String(lease.task_id)
    const evidence = currentEvidence(principal, taskId, reviewRevision, now)
    if (evidence === undefined || evidence.proof !== lease.source_proof) return undefined
    const job: SkillAutomationJob = { leaseId, taskId, reviewRevision, locale: policy.locale, sourceProof: evidence.proof }
    return { job, evidence }
  }

  function finish(principal: string, now: number, command: Extract<SkillAutomationCommand, { kind: 'finish' }>): SkillAutomationResult {
    const checked = checkedLease(principal, now, command.leaseId)
    if (checked === undefined) return { kind: 'idle' }
    const { job: { taskId, reviewRevision, leaseId }, evidence } = checked
    const reply = command.outcome === 'ready' ? parseSkillDistillationReply(command.draft) : undefined
    if (command.outcome === 'ready') {
      if (reply === undefined || reply.draft.sourceProof !== evidence.proof
        || reply.draft.baseVersion !== (evidence.candidate?.version ?? 0)
        || (evidence.candidate !== undefined && reply.draft.name !== evidence.candidate.name)) return { kind: 'unavailable' }
      if (!canStoreDraft(principal, reviewRevision, now, true)) return { kind: 'idle' }
    }
    const retryAt = command.outcome === 'defer' ? now + RETRY_MS : undefined
    writeDecision.run(principal, taskId, evidence.key, evidence.expiresAt, command.outcome, retryAt ?? null)
    if (reply !== undefined) {
      const { baseVersion, name, description, body } = reply.draft
      writeDraft.run(principal, taskId, evidence.key, now, baseVersion, name, description, body)
    }
    advanceQueue(principal, taskId, now, retryAt)
    removeLease.run(principal, leaseId)
    return { kind: 'finished' }
  }

  return (principal: string, now: number, command: SkillAutomationCommand): SkillAutomationResult => {
    switch (command.kind) {
      case 'state': return read(() => ({ kind: 'state', state: state(principal, now) }))
      case 'settings': return transaction(db, () => changeSettings(principal, now, command))
      case 'preview': return read(() => accessDraft(principal, command.taskId, command.sourceProof, now, false))
      case 'dismiss': return transaction(db, () => accessDraft(principal, command.taskId, command.sourceProof, now, true))
      case 'due': return read(() => {
        const admission = scanPolicy(principal, now)
        return { kind: admission !== undefined && queueDue.get(principal, now) !== undefined
          && canStoreDraft(principal, admission.reviewRevision, now, false) ? 'due' : 'idle' }
      })
      case 'claim': return transaction(db, () => claim(principal, now, command.leaseId))
      case 'validate': return read(() => {
        const checked = checkedLease(principal, now, command.leaseId)
        return checked === undefined ? { kind: 'idle' } : { kind: 'job', job: checked.job }
      })
      case 'finish': return transaction(db, () => finish(principal, now, command))
    }
  }
}
