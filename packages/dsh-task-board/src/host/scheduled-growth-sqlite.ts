import type { DatabaseSync } from 'node:sqlite'
import type { GrowthReportWindow, TaskBoardGrowthReport } from '../core/growth-report.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { TASK_REVIEW_RETENTION_MS } from './task-review-stats-sqlite.ts'

export interface ScheduledGrowthScope {
  sessionId: string
  workspaceId: string
}

interface ScheduledGrowthOutcome extends ScheduledGrowthScope {
  outcome: 'succeeded' | 'failed'
}

export interface ScheduledGrowthReceipt extends ScheduledGrowthOutcome {
  principalId: string
  taskId: string
  executionKey: string
  dispatchId: string
  finishedAt: number
}

export interface TaskBoardGrowthData extends TaskBoardGrowthReport {
  scheduledRuns?: ScheduledGrowthOutcome[]
}

const MAX_REPORT_OUTCOMES = 1024

/** Private, write-once outcomes committed alongside their Host task settlement. */
export function openScheduledGrowthSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_scheduled_growth_v1 (
      task_id TEXT NOT NULL, execution_key TEXT NOT NULL, dispatch_id TEXT NOT NULL,
      principal_id TEXT NOT NULL, session_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed')), finished_at INTEGER NOT NULL,
      PRIMARY KEY (task_id, execution_key)
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_scheduled_growth_period
      ON task_scheduled_growth_v1(principal_id, finished_at);
    CREATE TRIGGER IF NOT EXISTS task_scheduled_growth_revoked
    AFTER INSERT ON task_review_mode_v1 WHEN NEW.mode = 'off'
    BEGIN
      DELETE FROM task_scheduled_growth_v1 WHERE principal_id = NEW.principal_id;
    END;
  `)
  const insert = db.prepare(`
    INSERT INTO task_scheduled_growth_v1
    SELECT ?, ?, ?, principal_id, ?, ?, ?, ? FROM task_review_mode_v1 WHERE principal_id = ? AND mode = 'active'
    ON CONFLICT DO NOTHING
  `)
  const expire = db.prepare('DELETE FROM task_scheduled_growth_v1 WHERE principal_id = ? AND finished_at < ?')
  const list = db.prepare(`
    SELECT task_id, execution_key, dispatch_id, session_id, workspace_id, outcome FROM task_scheduled_growth_v1
    WHERE principal_id = ? AND finished_at BETWEEN ? AND ? LIMIT ?
  `)
  const ledgerTasks = db.prepare("SELECT payload FROM ledger_rows WHERE kind = 'tasks' AND row_key IN (?, ?)")
  const taskReceipts = db.prepare('SELECT execution_key, dispatch_id FROM task_scheduled_growth_v1 WHERE task_id = ?')
  const remove = db.prepare('DELETE FROM task_scheduled_growth_v1 WHERE task_id = ? AND execution_key = ?')

  function ledgerDispatches(taskId: string): Map<string, string | undefined> {
    const rows = ledgerTasks.all(JSON.stringify([taskId, 0]), JSON.stringify([taskId, 1]))
    if (rows.length !== 1) return new Map()
    const task = JSON.parse(String(rows[0]!.payload)) as TaskRecord
    return new Map(task.executions.map(execution => [execution.id, execution.hostDispatchId]))
  }

  return {
    record(receipts: readonly ScheduledGrowthReceipt[], now: number): void {
      const earliest = now - TASK_REVIEW_RETENTION_MS
      for (const principalId of new Set(receipts.map(receipt => receipt.principalId))) expire.run(principalId, earliest)
      for (const receipt of receipts) {
        if (receipt.finishedAt < earliest) continue
        insert.run(receipt.taskId, receipt.executionKey, receipt.dispatchId, receipt.sessionId, receipt.workspaceId,
          receipt.outcome, receipt.finishedAt, receipt.principalId)
      }
    },
    read(principalId: string, { startAt, asOf }: GrowthReportWindow): ScheduledGrowthOutcome[] | undefined {
      const rows = list.all(principalId, startAt, asOf, MAX_REPORT_OUTCOMES + 1)
      // Do not present totals from an incomplete period projection.
      if (rows.length === 0 || rows.length > MAX_REPORT_OUTCOMES) return undefined
      const dispatchesByTask = new Map<string, ReturnType<typeof ledgerDispatches>>()
      const outcomes: ScheduledGrowthOutcome[] = []
      for (const row of rows) {
        const taskId = String(row.task_id)
        let dispatches = dispatchesByTask.get(taskId)
        if (!dispatches) {
          dispatches = ledgerDispatches(taskId)
          dispatchesByTask.set(taskId, dispatches)
        }
        // An older writer may delete a task without pruning its private receipts.
        if (dispatches.get(String(row.execution_key)) !== row.dispatch_id) continue
        outcomes.push({ sessionId: String(row.session_id), workspaceId: String(row.workspace_id),
          outcome: row.outcome as ScheduledGrowthOutcome['outcome'] })
      }
      return outcomes.length > 0 ? outcomes : undefined
    },
    prune(taskId: string): void {
      const rows = taskReceipts.all(taskId)
      if (rows.length === 0) return
      const dispatches = ledgerDispatches(taskId)
      for (const row of rows) {
        const key = String(row.execution_key)
        if (dispatches.get(key) !== row.dispatch_id) remove.run(taskId, key)
      }
    },
  }
}
