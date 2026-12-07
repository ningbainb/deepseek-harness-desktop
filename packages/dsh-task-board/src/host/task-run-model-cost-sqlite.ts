import type { DatabaseSync } from 'node:sqlite'
import { estimateRequestCost, formatRequestCost, parseRequestTariff, type RequestCostUsage } from '../core/request-tariff.ts'
import type { TaskRunModelRequest, TaskRunModelResult } from '../core/task-run-model-meter.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { transaction } from './private-sqlite.ts'
import {
  executionForModelReceipt, isRunningModelReceiptExecution, modelReceiptScope,
  type AcceptedTaskRunModelCost, type TaskRunModelAnchor, type TaskRunModelSourceIdentity,
} from './task-run-model-cost-source.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'

function usageSnapshot(usage: RequestCostUsage | undefined): string | null {
  if (!usage) return null
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage
  for (const count of [inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens]) {
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) return null
  }
  if (inputTokens === undefined || outputTokens === undefined) return null
  return JSON.stringify({ inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens })
}

/** Additive private tables in the Host v1 ledger. Model request data never enters the browser task document. */
export function openTaskRunModelCostSqlite(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_run_model_sources (
      task_id TEXT NOT NULL, execution_id TEXT NOT NULL, owner_id TEXT NOT NULL, session_id TEXT NOT NULL,
      message_id TEXT NOT NULL, scope TEXT NOT NULL,
      PRIMARY KEY (task_id, execution_id)
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_run_model_requests (
      attempt_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, tariff TEXT,
      outcome TEXT CHECK (outcome IN ('completed', 'truncated', 'failed', 'cancelled')), usage TEXT,
      FOREIGN KEY (task_id, execution_id) REFERENCES task_run_model_sources(task_id, execution_id) ON DELETE CASCADE
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_run_model_requests_source ON task_run_model_requests (task_id, execution_id);
  `)
  const readTasks = db.prepare("SELECT payload FROM ledger_rows WHERE kind = 'tasks' AND row_key IN (?, ?)")
  const readSources = db.prepare('SELECT execution_id, session_id, scope FROM task_run_model_sources WHERE task_id = ?')
  const readSource = db.prepare('SELECT owner_id, session_id, message_id, scope FROM task_run_model_sources WHERE task_id = ? AND execution_id = ?')
  const insertSource = db.prepare('INSERT INTO task_run_model_sources VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
  const insertRequest = db.prepare(`
    INSERT INTO task_run_model_requests (attempt_id, task_id, execution_id, provider, model, tariff)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
  `)
  const settleRequest = db.prepare(`
    UPDATE task_run_model_requests SET outcome = ?, usage = ?
    WHERE attempt_id = ? AND task_id = ? AND execution_id = ? AND outcome IS NULL
  `)
  const readRequests = db.prepare(`
    SELECT provider, model, tariff, usage FROM task_run_model_requests WHERE task_id = ? AND execution_id = ?
  `)
  const deleteSource = db.prepare('DELETE FROM task_run_model_sources WHERE task_id = ? AND execution_id = ?')
  const readAttempt = db.prepare('SELECT attempt_id FROM task_run_model_requests WHERE attempt_id = ?')

  function sourceExecution(identity: TaskRunModelSourceIdentity) {
    const tasks = readTasks.all(JSON.stringify([identity.taskId, 0]), JSON.stringify([identity.taskId, 1]))
      .map(row => JSON.parse(String(row.payload)) as TaskRecord)
    const execution = executionForModelReceipt(tasks, identity)
    return execution?.sessionId === identity.sessionId && modelReceiptScope(execution) === identity.scope
      ? execution : undefined
  }

  function matchesAnchor(anchor: TaskRunModelAnchor): boolean {
    const row = readSource.get(anchor.taskId, anchor.executionId)
    return row !== undefined && row.owner_id === anchor.owner && row.session_id === anchor.sessionId &&
      row.message_id === anchor.messageId && row.scope === anchor.scope
  }

  return {
    admit(anchor: TaskRunModelAnchor, request: TaskRunModelRequest): boolean {
      const { id, provider, model } = request
      if (!id || !provider || !model) return false
      const tariff = parseRequestTariff(request.tariff)
      const pricing = tariff?.provider === provider && tariff.model === model ? JSON.stringify(tariff) : null
      return transaction(db, () => {
        const execution = sourceExecution(anchor)
        if (!execution || !isRunningModelReceiptExecution(execution) || readAttempt.get(id) !== undefined) return false
        insertSource.run(anchor.taskId, anchor.executionId, anchor.owner, anchor.sessionId, anchor.messageId, anchor.scope)
        return matchesAnchor(anchor) && insertRequest.run(id, anchor.taskId, anchor.executionId, provider, model, pricing).changes === 1
      })
    },
    settle(anchor: TaskRunModelAnchor, result: TaskRunModelResult): void {
      const { id, outcome } = result
      transaction(db, () => {
        if (!matchesAnchor(anchor)) return
        settleRequest.run(outcome, usageSnapshot(result.usage), id, anchor.taskId, anchor.executionId)
      })
    },
    /** The caller also checks the current accepted receipt in this read transaction. */
    read(source: RunFeedbackSource, owner: string): AcceptedTaskRunModelCost | null | undefined {
      const { taskId, executionId, sessionId } = source
      const row = readSource.get(taskId, executionId)
      if (row === undefined) return null
      if (row.owner_id !== owner || row.session_id !== sessionId ||
        !sourceExecution({ taskId, executionId, sessionId, scope: String(row.scope) })) return undefined

      const requests = readRequests.all(taskId, executionId)
      const totals = new Map<string, bigint>()
      let pricedRequests = 0
      for (const request of requests) {
        const tariff = request.tariff === null ? undefined : parseRequestTariff(JSON.parse(String(request.tariff)))
        if (!tariff || tariff.provider !== request.provider || tariff.model !== request.model || request.usage === null) continue
        const amount = estimateRequestCost(JSON.parse(String(request.usage)) as RequestCostUsage, tariff)
        if (amount === undefined) continue
        pricedRequests++
        totals.set(tariff.currency, (totals.get(tariff.currency) ?? 0n) + amount)
      }
      return {
        sessionId,
        messageId: String(row.message_id),
        controller: {
          requestCount: requests.length, pricedRequests, unknownRequests: requests.length - pricedRequests,
          estimates: [...totals].sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, total]) => ({ currency, amount: formatRequestCost(total) })),
        },
      }
    },
    prune(taskId: string): void {
      for (const row of readSources.all(taskId)) {
        const identity = { taskId, executionId: String(row.execution_id), sessionId: String(row.session_id), scope: String(row.scope) }
        if (sourceExecution(identity) === undefined) deleteSource.run(taskId, identity.executionId)
      }
    },
  }
}
