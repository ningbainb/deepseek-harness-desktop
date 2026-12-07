import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { isSubagentRequestLimit } from './core/config.ts'
import {
  estimateRequestCost, formatRequestCost, parseRequestTariff, type DelegatedCostEstimate, type ModelRequestTariff,
} from './core/request-tariff.ts'
import { openPrivateSqlite, transaction } from './private-sqlite.ts'

export interface SubagentBudgetScope {
  readonly controllerId: string
  readonly taskId: string
  readonly turn: number
  readonly limit: number
}

export interface SubagentBudgetRequest {
  readonly id: string
  readonly childId: string
  readonly workerTurn: number
  readonly step: number
  readonly provider: string
  readonly model: string
  readonly tariff?: ModelRequestTariff
}

export interface SubagentBudgetUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly reasoningTokens?: number
}

export type SubagentBudgetOutcome = 'completed' | 'truncated' | 'failed' | 'cancelled'

export interface SubagentBudgetCostSummary extends DelegatedCostEstimate {
  readonly taskId: string
}

export interface SubagentBudgetLedger {
  openTask(controllerId: string, turn: number, taskId: string, limit: number | undefined): SubagentBudgetScope | undefined
  currentTask(controllerId: string): SubagentBudgetScope | undefined
  bindRelay(childId: string, relayId: string, parentId: string, task: SubagentBudgetScope): void
  readRelay(childId: string, relayId: string, parentId: string): SubagentBudgetScope | undefined
  remaining(task: SubagentBudgetScope): number
  admit(task: SubagentBudgetScope, request: SubagentBudgetRequest): 'admitted' | 'exhausted' | 'replayed'
  settle(task: SubagentBudgetScope, requestId: string, outcome: SubagentBudgetOutcome, usage?: SubagentBudgetUsage): void
  latestCostSummary(controllerId: string): SubagentBudgetCostSummary | undefined
  taskCostSummary(controllerId: string, taskId: string): DelegatedCostEstimate | undefined
  costSummary(controllerIds: ReadonlySet<string>): DelegatedCostEstimate | undefined
  close(): void
}

export function openSubagentBudgetLedger(path: string): SubagentBudgetLedger {
  const db = openPrivateSqlite(path)
  try {
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 1) {
        // Older Hosts accept version 1 and preserve columns outside their named writes.
        const columns = db.prepare('PRAGMA table_info(subagent_budget_requests)').all().map(column => column.name)
        if (!columns.includes('tariff_json')) {
          db.exec('ALTER TABLE subagent_budget_requests ADD COLUMN tariff_json TEXT')
        }
        if (!columns.includes('pricing_usage_valid')) {
          db.exec('ALTER TABLE subagent_budget_requests ADD COLUMN pricing_usage_valid INTEGER CHECK (pricing_usage_valid = 1)')
        }
        return
      }
      if (version !== 0) throw new Error('Unsupported Value Mode budget database')
      db.exec(`
        CREATE TABLE subagent_budget_tasks (
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          turn INTEGER NOT NULL CHECK (turn >= 0),
          request_limit INTEGER CHECK (request_limit >= 0),
          PRIMARY KEY (controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_current (
          controller_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_relays (
          child_id TEXT NOT NULL,
          relay_id TEXT NOT NULL,
          parent_id TEXT NOT NULL,
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          PRIMARY KEY (child_id, relay_id),
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_requests (
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          child_id TEXT NOT NULL,
          worker_turn INTEGER NOT NULL CHECK (worker_turn >= 0),
          step INTEGER NOT NULL CHECK (step >= 0),
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          outcome TEXT CHECK (outcome IN ('completed', 'truncated', 'failed', 'cancelled')),
          input_tokens INTEGER,
          output_tokens INTEGER,
          total_tokens INTEGER,
          cache_read_tokens INTEGER,
          cache_write_tokens INTEGER,
          reasoning_tokens INTEGER,
          tariff_json TEXT,
          pricing_usage_valid INTEGER CHECK (pricing_usage_valid = 1),
          PRIMARY KEY (controller_id, task_id, request_id),
          UNIQUE (request_id),
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        PRAGMA user_version = 1;
      `)
    })
    return prepareLedger(db)
  } catch (error) {
    db.close()
    throw error
  }
}

function scopeFrom(row: Record<string, SQLOutputValue> | undefined): SubagentBudgetScope | undefined {
  if (typeof row?.request_limit !== 'number') return undefined
  return { controllerId: String(row.controller_id), taskId: String(row.task_id), turn: Number(row.turn), limit: row.request_limit }
}

function tokenCount(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function tariffForRoute(value: unknown, provider: unknown, model: unknown): ModelRequestTariff | undefined {
  const tariff = parseRequestTariff(value)
  if (tariff && tariff.provider === provider && tariff.model === model) return tariff
}

function readTariff(row: Record<string, SQLOutputValue>): ModelRequestTariff | undefined {
  if (typeof row.tariff_json !== 'string') return undefined
  try {
    return tariffForRoute(JSON.parse(row.tariff_json), row.provider, row.model)
  } catch {
    return undefined
  }
}

function readTokens(value: SQLOutputValue): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function summarizeCost(rows: Iterable<Record<string, SQLOutputValue>>): DelegatedCostEstimate {
  const totals = new Map<string, bigint>()
  let requestCount = 0
  let pricedRequests = 0
  for (const row of rows) {
    requestCount++
    if (row.pricing_usage_valid !== 1) continue
    const tariff = readTariff(row)
    const inputTokens = readTokens(row.input_tokens)
    const outputTokens = readTokens(row.output_tokens)
    if (!tariff || inputTokens === undefined || outputTokens === undefined) continue
    const amount = estimateRequestCost({
      inputTokens, outputTokens, totalTokens: readTokens(row.total_tokens),
      cacheReadTokens: readTokens(row.cache_read_tokens), cacheWriteTokens: readTokens(row.cache_write_tokens),
      reasoningTokens: readTokens(row.reasoning_tokens),
    }, tariff)
    if (amount === undefined) continue
    pricedRequests++
    totals.set(tariff.currency, (totals.get(tariff.currency) ?? 0n) + amount)
  }
  return {
    requestCount, pricedRequests, unknownRequests: requestCount - pricedRequests,
    estimates: [...totals].sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([currency, amount]) => ({ currency, amount: formatRequestCost(amount) })),
  }
}

function prepareLedger(db: DatabaseSync): SubagentBudgetLedger {
  const findTask = db.prepare('SELECT * FROM subagent_budget_tasks WHERE controller_id = ? AND task_id = ?')
  const findCurrent = db.prepare(`
    SELECT task.* FROM subagent_budget_current AS current
    JOIN subagent_budget_tasks AS task USING (controller_id, task_id)
    WHERE current.controller_id = ?
  `)
  const insertTask = db.prepare(`
    INSERT INTO subagent_budget_tasks (controller_id, task_id, turn, request_limit) VALUES (?, ?, ?, ?)
  `)
  const setCurrent = db.prepare(`
    INSERT INTO subagent_budget_current (controller_id, task_id) VALUES (?, ?)
    ON CONFLICT(controller_id) DO UPDATE SET task_id = excluded.task_id
  `)
  const insertRelay = db.prepare(`
    INSERT INTO subagent_budget_relays (child_id, relay_id, parent_id, controller_id, task_id)
    SELECT ?, ?, ?, controller_id, task_id FROM subagent_budget_tasks
    WHERE controller_id = ? AND task_id = ? AND turn = ? AND request_limit = ?
    ON CONFLICT(child_id, relay_id) DO NOTHING
  `)
  const findRelay = db.prepare(`
    SELECT task.* FROM subagent_budget_relays AS relay
    JOIN subagent_budget_tasks AS task USING (controller_id, task_id)
    WHERE relay.child_id = ? AND relay.relay_id = ? AND relay.parent_id = ?
  `)
  const findCapacity = db.prepare(`
    SELECT task.request_limit - (
      SELECT count(*) FROM subagent_budget_requests AS request
      WHERE request.controller_id = task.controller_id AND request.task_id = task.task_id
    ) AS remaining
    FROM subagent_budget_tasks AS task
    WHERE task.controller_id = ? AND task.task_id = ? AND task.turn = ? AND task.request_limit = ?
  `)
  const hasRequest = db.prepare(`
    SELECT 1 FROM subagent_budget_requests WHERE request_id = ?
  `)
  const insertRequest = db.prepare(`
    INSERT INTO subagent_budget_requests (
      controller_id, task_id, request_id, child_id, worker_turn, step, provider, model, tariff_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const settleRequest = db.prepare(`
    UPDATE subagent_budget_requests
    SET outcome = coalesce(outcome, $outcome), input_tokens = $input, output_tokens = $output,
        total_tokens = $total, cache_read_tokens = $cacheRead, cache_write_tokens = $cacheWrite,
        reasoning_tokens = $reasoning, pricing_usage_valid = $pricingUsageValid
    WHERE controller_id = $controllerId AND task_id = $taskId AND request_id = $requestId
      AND (outcome IS NULL OR (input_tokens IS NULL AND $input IS NOT NULL))
  `)
  const requestCostColumns = `provider, model, tariff_json, input_tokens, output_tokens, total_tokens,
    cache_read_tokens, cache_write_tokens, reasoning_tokens, pricing_usage_valid`
  const taskDelegatedRequests = db.prepare(`
    SELECT ${requestCostColumns} FROM subagent_budget_requests WHERE controller_id = ? AND task_id = ?
  `)
  const latestDelegatedRequests = db.prepare(`
    SELECT task_id, ${requestCostColumns}
    FROM subagent_budget_requests
    WHERE controller_id = $controllerId AND task_id = (
      SELECT task.task_id FROM subagent_budget_tasks AS task
      WHERE task.controller_id = $controllerId AND EXISTS (
        SELECT 1 FROM subagent_budget_requests AS request
        WHERE request.controller_id = task.controller_id AND request.task_id = task.task_id
      )
      ORDER BY task.turn DESC, task.task_id DESC LIMIT 1
    )
  `)
  // Start with the selected IDs so SQLite seeks by the controller prefix of the request primary key.
  const selectedDelegatedRequests = db.prepare(`
    SELECT ${requestCostColumns}
    FROM json_each(?) AS selected CROSS JOIN subagent_budget_requests AS request
    WHERE request.controller_id = selected.value
  `)

  return {
    openTask(controllerId, turn, taskId, limit) {
      return transaction(db, () => {
        const existing = findTask.get(controllerId, taskId)
        if (existing) return scopeFrom(existing)
        if (limit !== undefined && !isSubagentRequestLimit(limit)) throw new RangeError('Invalid Value Mode budget limit')

        // A Standard task still advances the durable turn, so restoring an older Value task cannot re-enable it.
        insertTask.run(controllerId, taskId, turn, limit ?? null)
        const current = findCurrent.get(controllerId)
        if (!current || turn > Number(current.turn)) setCurrent.run(controllerId, taskId)
        return limit === undefined ? undefined : { controllerId, taskId, turn, limit }
      })
    },
    currentTask(controllerId) {
      return scopeFrom(findCurrent.get(controllerId))
    },
    bindRelay(childId, relayId, parentId, task) {
      insertRelay.run(childId, relayId, parentId, task.controllerId, task.taskId, task.turn, task.limit)
    },
    readRelay(childId, relayId, parentId) {
      return scopeFrom(findRelay.get(childId, relayId, parentId))
    },
    remaining(task) {
      return Number(findCapacity.get(task.controllerId, task.taskId, task.turn, task.limit)?.remaining ?? 0)
    },
    admit(task, request) {
      // Take the writer lock before checking for a replay or reading the remaining slots.
      return transaction(db, () => {
        const capacity = findCapacity.get(task.controllerId, task.taskId, task.turn, task.limit)
        if (!capacity) return 'exhausted'
        if (hasRequest.get(request.id)) return 'replayed'
        if (Number(capacity.remaining) <= 0) return 'exhausted'
        const tariff = tariffForRoute(request.tariff, request.provider, request.model)
        insertRequest.run(task.controllerId, task.taskId, request.id, request.childId, request.workerTurn,
          request.step, request.provider, request.model, tariff ? JSON.stringify(tariff) : null)
        return 'admitted'
      })
    },
    settle(task, requestId, outcome, usage) {
      // A later provider receipt can supply missing usage without replacing the first terminal status.
      const input = tokenCount(usage?.inputTokens)
      const output = tokenCount(usage?.outputTokens)
      const knownUsage = input === null || output === null ? undefined : usage
      // The stored counters use NULL for both missing and malformed optional values.
      const optionalCounts = [knownUsage?.totalTokens, knownUsage?.cacheReadTokens,
        knownUsage?.cacheWriteTokens, knownUsage?.reasoningTokens]
      const pricingUsageValid = knownUsage !== undefined
        && optionalCounts.every(count => count === undefined || tokenCount(count) !== null)
      settleRequest.run({
        $controllerId: task.controllerId, $taskId: task.taskId, $requestId: requestId, $outcome: outcome,
        $input: knownUsage ? input : null, $output: knownUsage ? output : null,
        $total: tokenCount(knownUsage?.totalTokens), $cacheRead: tokenCount(knownUsage?.cacheReadTokens),
        $cacheWrite: tokenCount(knownUsage?.cacheWriteTokens), $reasoning: tokenCount(knownUsage?.reasoningTokens),
        $pricingUsageValid: pricingUsageValid ? 1 : null,
      })
    },
    latestCostSummary(controllerId) {
      const rows = latestDelegatedRequests.all({ $controllerId: controllerId })
      if (!rows.length) return undefined
      return { taskId: String(rows[0].task_id), ...summarizeCost(rows) }
    },
    taskCostSummary(controllerId, taskId) {
      const summary = summarizeCost(taskDelegatedRequests.iterate(controllerId, taskId))
      if (summary.requestCount > 0) return summary
    },
    costSummary(controllerIds) {
      if (controllerIds.size === 0) return undefined
      const rows = selectedDelegatedRequests.iterate(JSON.stringify([...controllerIds]))
      const summary = summarizeCost(rows)
      if (summary.requestCount > 0) return summary
    },
    close() { db.close() },
  }
}
