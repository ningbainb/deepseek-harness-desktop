import type { DatabaseSync } from 'node:sqlite'
import type { RunFeedbackChange, RunFeedbackDecision, RunFeedbackReceipt } from '../core/run-feedback.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { transaction } from './private-sqlite.ts'
import { emptyRunFeedback, resolveRunFeedbackSource, type RunFeedbackResult, type RunFeedbackSource } from './run-feedback-source.ts'
import { openTaskReviewStats } from './task-review-stats-sqlite.ts'

/** Private v1 extension. Browser ledger saves and legacy readers only touch ledger rows. */
export function openRunFeedbackSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_run_feedback (
      task_id TEXT NOT NULL, execution_id TEXT NOT NULL, principal_id TEXT NOT NULL,
      source_version TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
      decision TEXT CHECK (decision IN ('accepted', 'needs-work')), reviewed_at INTEGER,
      PRIMARY KEY (task_id, execution_id, principal_id),
      CHECK ((decision IS NULL) = (reviewed_at IS NULL))
    ) WITHOUT ROWID, STRICT;
  `)
  const readTasks = db.prepare("SELECT payload FROM ledger_rows WHERE kind = 'tasks' AND row_key IN (?, ?)")
  const review = openTaskReviewStats(db, tasksFor)
  const readFeedback = db.prepare(`
    SELECT revision, decision, reviewed_at FROM task_run_feedback
    WHERE task_id = ? AND execution_id = ? AND principal_id = ? AND source_version = ?
  `)
  const saveFeedback = db.prepare(`
    INSERT OR REPLACE INTO task_run_feedback
      (task_id, execution_id, principal_id, source_version, revision, decision, reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const readTaskFeedback = db.prepare('SELECT DISTINCT execution_id, source_version FROM task_run_feedback WHERE task_id = ?')
  const deleteFeedback = db.prepare('DELETE FROM task_run_feedback WHERE task_id = ? AND execution_id = ? AND source_version = ?')

  function tasksFor(id: string): TaskRecord[] {
    return readTasks.all(JSON.stringify([id, 0]), JSON.stringify([id, 1]))
      .map(row => JSON.parse(String(row.payload)) as TaskRecord)
  }

  return {
    review,
    resolve(source: RunFeedbackSource, principalId: string, change: RunFeedbackChange | undefined, now: number,
      updateSkillTrial?: (principalId: string, source: RunFeedbackSource, now: number, hasDecision: boolean) => boolean): RunFeedbackResult {
      const operation = (): RunFeedbackResult => {
        const actual = resolveRunFeedbackSource(tasksFor(source.taskId), source)
        if (actual?.sourceVersion !== source.sourceVersion) return { status: 'unavailable' }
        const row = readFeedback.get(source.taskId, source.executionId, principalId, source.sourceVersion)
        const current = emptyRunFeedback(source)
        if (row !== undefined) {
          current.revision = Number(row.revision)
          current.decision = row.decision as RunFeedbackDecision
          current.reviewedAt = row.reviewed_at as number | null
        }
        if (change === undefined) return { status: 'ok', receipt: current }
        if (change.sourceVersion !== current.sourceVersion) return { status: 'unavailable' }
        if (change.revision !== current.revision) return { status: 'conflict', receipt: current }
        if (change.decision === current.decision) return { status: 'ok', receipt: current }
        const receipt: RunFeedbackReceipt = {
          ...current, decision: change.decision, revision: current.revision + 1,
          reviewedAt: change.decision === null ? null : now,
        }
        // The existing receipt replacement cascades its local review reference.
        const firstReview = current.decision !== null && receipt.decision !== null
          ? review.readFirstReview(source, principalId, current.revision)
          : undefined
        saveFeedback.run(source.taskId, source.executionId, principalId, source.sourceVersion,
          receipt.revision, receipt.decision, receipt.reviewedAt)
        review.capture(source, principalId, receipt, firstReview)
        const skillReleaseChanged = updateSkillTrial?.(principalId, source, now, receipt.decision !== null)
        return { status: 'ok', receipt, ...(skillReleaseChanged ? { skillReleaseChanged: true } : {}) }
      }
      return change === undefined ? operation() : transaction(db, operation)
    },
    prune(taskId: string): void {
      const obsolete = readTaskFeedback.all(taskId)
      if (obsolete.length === 0) return
      const tasks = tasksFor(taskId)
      for (const row of obsolete) {
        const key = { taskId, executionId: String(row.execution_id) }
        if (resolveRunFeedbackSource(tasks, key)?.sourceVersion !== row.source_version) {
          deleteFeedback.run(key.taskId, key.executionId, String(row.source_version))
        }
      }
    },
  }
}
