import type { DatabaseSync } from 'node:sqlite'
import type { RunFeedbackReceipt } from '../core/run-feedback.ts'
import {
  EMPTY_TASK_REVIEW_STATS, isTaskReviewMode, type TaskReviewModeChange, type TaskReviewStats, type TaskReviewStatsResult,
} from '../core/task-review-stats.ts'
import { transaction } from './private-sqlite.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'

const MAX_RETAINED_REVIEWS = 128
const RETENTION_MS = 30 * 86_400_000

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
  `)

  const readStats = db.prepare(`
    SELECT m.mode, m.revision, count(*) FILTER (WHERE f.decision = 'accepted') AS accepted,
      count(*) FILTER (WHERE f.decision = 'needs-work') AS needs_work
    FROM task_review_mode_v1 m LEFT JOIN task_review_sources_v1 s
      ON s.principal_id = m.principal_id AND m.mode <> 'off' AND s.reviewed_at BETWEEN ? AND ?
    LEFT JOIN task_run_feedback f
      ON f.task_id = s.task_id AND f.execution_id = s.execution_id AND f.principal_id = s.principal_id
        AND f.source_version = s.source_version AND f.revision = s.feedback_revision
    WHERE m.principal_id = ?
    GROUP BY m.principal_id
  `)
  const saveMode = db.prepare('INSERT OR REPLACE INTO task_review_mode_v1 VALUES (?, ?, ?)')
  const clear = db.prepare('DELETE FROM task_review_sources_v1 WHERE principal_id = ?')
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
    return { mode: row.mode, revision: Number(row.revision), accepted: Number(row.accepted), needsWork: Number(row.needs_work) }
  }

  return {
    resolve(principalId: string, now: number, change?: TaskReviewModeChange): TaskReviewStatsResult {
      if (change === undefined) return { status: 'ok', stats: read(principalId, now) }
      return transaction(db, () => {
        const current = read(principalId, now)
        if (current.revision !== change.revision) return { status: 'conflict', stats: current }
        if (current.mode === change.mode) return { status: 'ok', stats: current }
        saveMode.run(principalId, change.mode, current.revision + 1)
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
  }
}
