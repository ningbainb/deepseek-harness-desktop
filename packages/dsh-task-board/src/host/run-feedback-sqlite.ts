import { createHmac } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { RunFeedbackChange, RunFeedbackDecision, RunFeedbackReceipt } from '../core/run-feedback.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { parseDeliveryChecklist, type DeliveryChecklist } from '../core/delivery.ts'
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
    CREATE TABLE IF NOT EXISTS task_delivery_checks_v1 (
      task_id TEXT NOT NULL, principal_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, revision INTEGER NOT NULL, rules TEXT,
      PRIMARY KEY (task_id, principal_id, workspace_id)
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
  const readChecks = db.prepare(`SELECT revision, rules FROM task_delivery_checks_v1
    WHERE task_id = ? AND principal_id = ? AND workspace_id = ? AND created_at = ?`)
  const currentRevision = () => db.prepare('SELECT revision FROM ledger WHERE id = 1').get()?.revision
  const savedRevision = db.prepare(`SELECT revision FROM task_delivery_checks_v1
    WHERE task_id = ? AND principal_id = ? AND workspace_id = ? AND created_at = ? AND rules IS NOT NULL`)
  const forgetChecks = db.prepare(`UPDATE task_delivery_checks_v1 SET revision = revision + 1, rules = NULL
    WHERE task_id = ? AND principal_id = ? AND workspace_id = ? AND created_at = ? AND revision = ?`)
  const writeChecks = db.prepare('INSERT OR REPLACE INTO task_delivery_checks_v1 VALUES (?, ?, ?, ?, ?, ?)')
  const checkedWorkspaces = db.prepare('SELECT DISTINCT workspace_id, created_at FROM task_delivery_checks_v1 WHERE task_id = ?')
  const removeChecks = db.prepare('DELETE FROM task_delivery_checks_v1 WHERE task_id = ? AND workspace_id = ? AND created_at = ?')

  function tasksFor(id: string): TaskRecord[] {
    return readTasks.all(JSON.stringify([id, 0]), JSON.stringify([id, 1]))
      .map(row => JSON.parse(String(row.payload)) as TaskRecord)
  }

  return {
    review,
    forgetChecklist(key: [string, string, string, number], ledgerRevision: number, generation: string, token?: string) {
      const resolve = () => {
        if (currentRevision() !== ledgerRevision) return 'conflict'
        const revision = savedRevision.get(...key)?.revision
        if (typeof revision !== 'number') return
        const proof = createHmac('sha256', generation).update(JSON.stringify([...key, revision])).digest('hex')
        if (token === undefined) return proof
        if (token !== proof) return 'conflict'
        return forgetChecks.run(...key, revision).changes === 1 ? 'forgotten' : 'conflict'
      }
      return token === undefined ? resolve() : transaction(db, resolve)
    },
    checklist(source: RunFeedbackSource, principal: string, change: DeliveryChecklist | undefined, ledgerRevision: number): DeliveryChecklist | 'conflict' | undefined {
      const resolve = () => {
        if (currentRevision() !== ledgerRevision) return change ? 'conflict' as const : undefined
        const tasks = tasksFor(source.taskId)
        const task = tasks[0]
        const live = resolveRunFeedbackSource(tasks, source)
        const workspace = live?.workspaceId
        if (!task || !workspace || workspace === 'shared' || workspace === 'legacy'
          || task.executions.at(-1)?.id !== source.executionId || workspace !== source.workspaceId
          || live.sourceVersion !== source.sourceVersion || live.promptDigest !== source.promptDigest
          || live.afterSeq !== source.afterSeq) return
        const key = [source.taskId, principal, workspace, task.createdAt] as const
        const row = readChecks.get(...key)
        const revision = Number(row?.revision ?? 0)
        if (!change) return parseDeliveryChecklist({ revision, rules: row?.rules ? JSON.parse(String(row.rules)) : null })
        if (change.revision !== revision) return 'conflict' as const
        const next = parseDeliveryChecklist({ revision: revision + 1, rules: change.rules })
        if (!next) return
        writeChecks.run(...key, next.revision, next.rules ? JSON.stringify(next.rules) : null)
        return next
      }
      return change ? transaction(db, resolve) : resolve()
    },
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
      const checklists = checkedWorkspaces.all(taskId)
      if (!obsolete.length && !checklists.length) return
      const tasks = tasksFor(taskId)
      if (checklists.length) {
        const task = tasks.length === 1 ? tasks[0] : undefined
        const workspaces = new Set(task?.executions.map(run => run.workspaceId))
        for (const row of checklists) {
          if (task?.createdAt !== row.created_at || !workspaces.has(String(row.workspace_id))) {
            removeChecks.run(taskId, row.workspace_id, row.created_at)
          }
        }
      }
      for (const row of obsolete) {
        const key = { taskId, executionId: String(row.execution_id) }
        if (resolveRunFeedbackSource(tasks, key)?.sourceVersion !== row.source_version) {
          deleteFeedback.run(key.taskId, key.executionId, String(row.source_version))
        }
      }
    },
  }
}
