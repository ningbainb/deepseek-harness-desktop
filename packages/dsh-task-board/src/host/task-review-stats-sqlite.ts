import type { DatabaseSync } from 'node:sqlite'
import type { RunFeedbackReceipt } from '../core/run-feedback.ts'
import {
  EMPTY_TASK_REVIEW_STATS, MAX_REPEATED_TASK_REVIEWS, isTaskReviewMode, type TaskReviewModeChange, type TaskReviewStats, type TaskReviewStatsResult,
} from '../core/task-review-stats.ts'
import { transaction } from './private-sqlite.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'

const MAX_RETAINED_REVIEWS = 128
const DAY_MS = 86_400_000
const RETENTION_MS = 30 * DAY_MS

const RECEIPT_JOIN = `
  f.task_id = s.task_id AND f.execution_id = s.execution_id AND f.principal_id = s.principal_id
    AND f.source_version = s.source_version AND f.revision = s.feedback_revision
`

export function openTaskReviewStats(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_review_mode_v1 (
      principal_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK (mode IN ('off', 'active', 'paused')),
      revision INTEGER NOT NULL CHECK (revision > 0)
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_review_sources_v1 (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, principal_id TEXT NOT NULL, task_id TEXT NOT NULL,
      execution_id TEXT NOT NULL, source_version TEXT NOT NULL,
      feedback_revision INTEGER NOT NULL, reviewed_at INTEGER NOT NULL,
      UNIQUE (principal_id, task_id, execution_id),
      FOREIGN KEY (task_id, execution_id, principal_id)
        REFERENCES task_run_feedback(task_id, execution_id, principal_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS task_review_sources_order ON task_review_sources_v1(principal_id, sequence);
    CREATE TABLE IF NOT EXISTS task_review_recap_v1 (
      principal_id TEXT PRIMARY KEY, after_sequence INTEGER NOT NULL, through_sequence INTEGER NOT NULL,
      completed_at INTEGER NOT NULL, CHECK (through_sequence > after_sequence)
    ) WITHOUT ROWID, STRICT;
    CREATE TRIGGER IF NOT EXISTS task_review_recap_revoked
    AFTER INSERT ON task_review_mode_v1 WHEN NEW.mode = 'off'
    BEGIN
      DELETE FROM task_review_recap_v1 WHERE principal_id = NEW.principal_id;
    END;
  `)

  const readStats = db.prepare(`
    SELECT m.mode, m.revision, count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work
    FROM task_review_mode_v1 m LEFT JOIN task_review_sources_v1 s
      ON s.principal_id = m.principal_id AND m.mode <> 'off' AND s.reviewed_at BETWEEN ? AND ?
    LEFT JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE m.principal_id = ?
    GROUP BY m.principal_id
  `)
  const listRepeatedTasks = db.prepare(`
    SELECT s.task_id, count(*) AS accepted
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.reviewed_at BETWEEN ? AND ? AND f.decision = 'accepted'
    GROUP BY s.task_id HAVING count(*) >= 2
    ORDER BY accepted DESC, max(s.reviewed_at) DESC, s.task_id LIMIT ?
  `)
  const saveMode = db.prepare('INSERT OR REPLACE INTO task_review_mode_v1 VALUES (?, ?, ?)')
  const clear = db.prepare('DELETE FROM task_review_sources_v1 WHERE principal_id = ?')
  const getMode = db.prepare('SELECT mode, revision FROM task_review_mode_v1 WHERE principal_id = ?')
  const getRecap = db.prepare('SELECT after_sequence, through_sequence, completed_at FROM task_review_recap_v1 WHERE principal_id = ?')
  const saveRecap = db.prepare('INSERT OR REPLACE INTO task_review_recap_v1 VALUES (?, ?, ?, ?)')
  const summarizeRange = db.prepare(`
    SELECT max(s.sequence) AS through_sequence, count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work
    FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.sequence > ? AND s.sequence <= ? AND s.reviewed_at BETWEEN ? AND ?
  `)
  const firstFutureSource = db.prepare(`
    SELECT s.sequence FROM task_review_sources_v1 s JOIN task_run_feedback f ON ${RECEIPT_JOIN}
    WHERE s.principal_id = ? AND s.sequence > ? AND s.reviewed_at > ?
    ORDER BY s.sequence LIMIT 1
  `)
  const add = db.prepare(`
    INSERT OR REPLACE INTO task_review_sources_v1 (
      principal_id, task_id, execution_id, source_version, feedback_revision, reviewed_at
    )
    SELECT principal_id, ?, ?, ?, ?, ? FROM task_review_mode_v1 WHERE principal_id = ? AND mode = 'active'
  `)
  const trim = db.prepare(`
    DELETE FROM task_review_sources_v1 WHERE principal_id = ? AND (
      reviewed_at < ? OR sequence NOT IN (
        SELECT sequence FROM task_review_sources_v1 WHERE principal_id = ? ORDER BY sequence DESC LIMIT ?
      )
    )
  `)

  function read(principalId: string, now: number): TaskReviewStats {
    const row = readStats.get(now - RETENTION_MS, now, principalId)
    if (!isTaskReviewMode(row?.mode)) return { ...EMPTY_TASK_REVIEW_STATS }
    const stats: TaskReviewStats = { mode: row.mode, revision: Number(row.revision), accepted: Number(row.accepted), needsWork: Number(row.needs_work) }
    if (stats.mode === 'off') return stats
    if (stats.accepted >= 2) {
      const repeatedTasks = listRepeatedTasks.all(principalId, now - RETENTION_MS, now, MAX_REPEATED_TASK_REVIEWS)
        .map(item => ({ taskId: String(item.task_id), accepted: Number(item.accepted) }))
      if (repeatedTasks.length > 0) stats.repeatedTasks = repeatedTasks
    }
    const recap = getRecap.get(principalId)
    if (recap === undefined) return stats
    const completedAt = Number(recap.completed_at)
    if (completedAt < now - RETENTION_MS || completedAt > now) return stats
    const range = summarizeRange.get(principalId, Number(recap.after_sequence), Number(recap.through_sequence), now - RETENTION_MS, now)
    return { ...stats, lastRecap: { completedAt, accepted: Number(range?.accepted ?? 0), needsWork: Number(range?.needs_work ?? 0) } }
  }

  function due(principalId: string, now: number) {
    const mode = getMode.get(principalId)
    if (mode?.mode !== 'active') return undefined
    const recap = getRecap.get(principalId)
    if (recap !== undefined && Math.floor(Number(recap.completed_at) / DAY_MS) >= Math.floor(now / DAY_MS)) return undefined
    const after = Number(recap?.through_sequence ?? 0)
    // A wall clock adjustment can put an earlier sequence in the future.
    // Keep that source beyond the cursor until its timestamp is eligible.
    const future = firstFutureSource.get(principalId, after, now)
    const through = future === undefined ? Number.MAX_SAFE_INTEGER : Number(future.sequence) - 1
    const range = summarizeRange.get(principalId, after, through, now - RETENTION_MS, now)
    if (range?.through_sequence == null) return undefined
    return { revision: Number(mode.revision), after, through: Number(range.through_sequence) }
  }

  return {
    resolve(principalId: string, now: number, change?: TaskReviewModeChange): TaskReviewStatsResult {
      if (change === undefined) return { status: 'ok', stats: read(principalId, now) }
      return transaction(db, () => {
        const current = read(principalId, now)
        if (current.revision !== change.revision) return { status: 'conflict', stats: current }
        if (current.mode === change.mode) return { status: 'ok', stats: current }
        saveMode.run(principalId, change.mode, current.revision + 1)
        // Local review versions that predate recaps also replace this mode
        // row. The trigger reclaims the new cursor even during a downgrade.
        if (change.mode === 'off') clear.run(principalId)
        return { status: 'ok', stats: read(principalId, now) }
      })
    },
    capture(source: RunFeedbackSource, principalId: string, receipt: RunFeedbackReceipt): void {
      if (receipt.reviewedAt === null) return
      const added = add.run(source.taskId, source.executionId, source.sourceVersion,
        receipt.revision, receipt.reviewedAt, principalId)
      if (added.changes !== 0) trim.run(principalId, receipt.reviewedAt - RETENTION_MS, principalId, MAX_RETAINED_REVIEWS)
    },
    dueRevision(principalId: string, now: number): number | undefined {
      return due(principalId, now)?.revision
    },
    recap(principalId: string, now: number, expectedRevision: number): boolean {
      return transaction(db, () => {
        const pending = due(principalId, now)
        if (pending === undefined || pending.revision !== expectedRevision) return false
        saveRecap.run(principalId, pending.after, pending.through, now)
        return true
      })
    },
  }
}
