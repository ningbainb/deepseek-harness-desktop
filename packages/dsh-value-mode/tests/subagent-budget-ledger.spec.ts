import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { expect, it, onTestFinished } from 'vitest'
import {
  openSubagentBudgetLedger, type SubagentBudgetLedger, type SubagentBudgetRequest,
} from '../src/subagent-budget-ledger.ts'

const moduleUrl = new URL('../src/subagent-budget-ledger.ts', import.meta.url).href

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-value-budget-'))
  const path = join(directory, 'budget.sqlite')
  const handles = new Set<SubagentBudgetLedger>()
  onTestFinished(() => {
    for (const handle of handles) handle.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return {
    path,
    open() {
      const handle = openSubagentBudgetLedger(path)
      handles.add(handle)
      return handle
    },
    close(handle: SubagentBudgetLedger) {
      handles.delete(handle)
      handle.close()
    },
  }
}

function request(id: string): SubagentBudgetRequest {
  return { id, childId: 'worker', workerTurn: 4, step: 0, provider: 'fixture', model: 'economy' }
}

const tariff = {
  provider: 'fixture', model: 'economy', currency: 'USD',
  uncachedInputPerMillion: '2', cacheReadPerMillion: '1', cacheWritePerMillion: '3', outputPerMillion: '4',
}
const receipt = {
  inputTokens: 10, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 2, totalTokens: 19, reasoningTokens: 1,
}

function createVersionOneLedger(path: string): void {
  using database = new DatabaseSync(path)
  database.exec(`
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
      PRIMARY KEY (controller_id, task_id, request_id),
      UNIQUE (request_id),
      FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
    ) WITHOUT ROWID, STRICT;
    INSERT INTO subagent_budget_tasks VALUES ('controller', 'legacy-task', 1, 2);
    INSERT INTO subagent_budget_current VALUES ('controller', 'legacy-task');
    INSERT INTO subagent_budget_relays VALUES ('worker', 'relay', 'controller', 'controller', 'legacy-task');
    INSERT INTO subagent_budget_requests VALUES (
      'controller', 'legacy-task', 'legacy-request', 'worker', 4, 0, 'fixture', 'economy',
      'completed', 10, 3, 19, 4, 2, 1
    );
    PRAGMA user_version = 1;
  `)
}

it('upgrades an existing v1 ledger without assigning a tariff to its receipts', () => {
  const f = fixture()
  createVersionOneLedger(f.path)
  const ledger = f.open()
  const task = ledger.currentTask('controller')!

  expect(ledger.readRelay('worker', 'relay', 'controller')).toEqual(task)
  expect(ledger.remaining(task)).toBe(1)
  expect(ledger.admit(task, { ...request('legacy-request'), tariff })).toBe('replayed')
  expect(ledger.latestCostSummary('controller')).toEqual({
    taskId: 'legacy-task', requestCount: 1, pricedRequests: 0, unknownRequests: 1, estimates: [],
  })
  expect(ledger.taskCostSummary('controller', 'legacy-task')).toEqual({
    requestCount: 1, pricedRequests: 0, unknownRequests: 1, estimates: [],
  })
  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
  expect(database.prepare(`
    SELECT outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
           reasoning_tokens, tariff_json FROM subagent_budget_requests
  `).get()).toEqual({
    outcome: 'completed', input_tokens: 10, output_tokens: 3, cache_read_tokens: 4, cache_write_tokens: 2,
    total_tokens: 19, reasoning_tokens: 1, tariff_json: null,
  })
})

it('summarizes all stored requests for exactly the selected controllers after restart', () => {
  const f = fixture()
  createVersionOneLedger(f.path)
  const ledger = f.open()
  const first = ledger.openTask('controller', 2, 'delegated', 3)!
  const second = ledger.openTask('second-controller', 2, 'delegated', 2)!
  const other = ledger.openTask('other-controller', 2, 'delegated', 1)!
  const smallTariff = { ...tariff, currency: 'CNY', uncachedInputPerMillion: '0.000001' }

  for (const [prefix, task] of [['first', first], ['second', second]] as const) {
    expect(ledger.admit(task, { ...request(`${prefix}-usd`), tariff })).toBe('admitted')
    ledger.settle(task, `${prefix}-usd`, 'completed', receipt)
    expect(ledger.admit(task, { ...request(`${prefix}-cny`), tariff: smallTariff })).toBe('admitted')
    ledger.settle(task, `${prefix}-cny`, 'completed', {
      inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    })
  }
  expect(ledger.admit(first, { ...request('interrupted'), tariff })).toBe('admitted')
  expect(ledger.admit(other, { ...request('other'), tariff })).toBe('admitted')
  ledger.settle(other, 'other', 'completed', receipt)
  f.close(ledger)

  const reopened = f.open()
  expect(reopened.costSummary(new Set())).toBeUndefined()
  expect(reopened.costSummary(new Set(['unknown-controller']))).toBeUndefined()
  expect(reopened.costSummary(new Set(['controller', 'second-controller']))).toEqual({
    requestCount: 6, pricedRequests: 4, unknownRequests: 2,
    estimates: [{ currency: 'CNY', amount: '0.000000000002' }, { currency: 'USD', amount: '0.000084' }],
  })
  expect(reopened.latestCostSummary('controller')).toEqual({
    taskId: 'delegated', requestCount: 3, pricedRequests: 2, unknownRequests: 1,
    estimates: [{ currency: 'CNY', amount: '0.000000000001' }, { currency: 'USD', amount: '0.000042' }],
  })
})

it('settles requests at their original tariffs after restart and replay', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 2)!
  expect(ledger.admit(task, { ...request('original'), tariff })).toBe('admitted')
  f.close(ledger)

  const reopened = f.open()
  const revisedTariff = { ...tariff, uncachedInputPerMillion: '20', cacheReadPerMillion: '10',
    cacheWritePerMillion: '30', outputPerMillion: '40' }
  expect(reopened.admit(task, { ...request('original'), tariff: revisedTariff })).toBe('replayed')
  expect(reopened.admit(task, { ...request('revised'), tariff: revisedTariff })).toBe('admitted')
  reopened.settle(task, 'original', 'failed')
  reopened.settle(task, 'original', 'completed', receipt)
  reopened.settle(task, 'revised', 'truncated', receipt)
  f.close(reopened)

  expect(f.open().latestCostSummary('controller')).toEqual({
    taskId: 'input', requestCount: 2, pricedRequests: 2, unknownRequests: 0,
    estimates: [{ currency: 'USD', amount: '0.000462' }],
  })
})

it('leaves admissions with invalid or mismatched tariffs unpriced', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 3)!
  for (const [id, candidate] of [
    ['provider', { ...tariff, provider: 'other' }],
    ['model', { ...tariff, model: 'Economy' }],
    ['negative', { ...tariff, outputPerMillion: '-4' }],
  ] as const) {
    expect(ledger.admit(task, { ...request(id), tariff: candidate })).toBe('admitted')
    ledger.settle(task, id, 'completed', receipt)
  }
  expect(ledger.latestCostSummary('controller')).toEqual({
    taskId: 'input', requestCount: 3, pricedRequests: 0, unknownRequests: 3, estimates: [],
  })
  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare('SELECT count(*) AS snapshots FROM subagent_budget_requests WHERE tariff_json IS NOT NULL').get())
    .toEqual({ snapshots: 0 })
})

it('preserves known counters from malformed provider receipts without pricing them', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 4)!
  const complete = { inputTokens: 10, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 13 }

  for (const [id, invalid] of [
    ['read', { cacheReadTokens: -1 }],
    ['write', { cacheWriteTokens: 0.5 }],
    ['reasoning', { reasoningTokens: NaN }],
    ['total', { totalTokens: Number.MAX_SAFE_INTEGER + 1 }],
  ] as const) {
    expect(ledger.admit(task, { ...request(id), tariff })).toBe('admitted')
    ledger.settle(task, id, 'failed', { ...complete, ...invalid })
  }

  expect(ledger.latestCostSummary('controller')).toEqual({
    taskId: 'input', requestCount: 4, pricedRequests: 0, unknownRequests: 4, estimates: [],
  })
  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare(`
    SELECT count(*) AS retained FROM subagent_budget_requests
    WHERE outcome = 'failed' AND input_tokens = 10 AND output_tokens = 3
  `).get()).toEqual({ retained: 4 })
})

it('keeps a snapshot but leaves usage written by a downgraded Host unpriced', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 1)!
  expect(ledger.admit(task, { ...request('original'), tariff })).toBe('admitted')
  f.close(ledger)

  using database = new DatabaseSync(f.path)
  database.exec(`
    UPDATE subagent_budget_requests
    SET outcome = 'completed', input_tokens = 10, output_tokens = 3,
        cache_read_tokens = 4, cache_write_tokens = 2, total_tokens = 19, reasoning_tokens = 1
    WHERE controller_id = 'controller' AND task_id = 'input' AND request_id = 'original'
  `)
  const reopened = f.open()
  expect(reopened.remaining(task)).toBe(0)
  expect(reopened.latestCostSummary('controller')).toEqual({
    taskId: 'input', requestCount: 1, pricedRequests: 0, unknownRequests: 1, estimates: [],
  })
  expect(JSON.parse(String(database.prepare('SELECT tariff_json FROM subagent_budget_requests').get()?.tariff_json)))
    .toEqual(tariff)
})

it('summarizes the latest delegated task per controller with separate exact currency totals', () => {
  const f = fixture()
  const ledger = f.open()
  const older = ledger.openTask('controller', 1, 'older', 1)!
  const task = ledger.openTask('controller', 2, 'delegated', 5)!
  ledger.openTask('controller', 3, 'value-chat', 2)
  ledger.openTask('controller', 4, 'standard-chat', undefined)
  const other = ledger.openTask('other-controller', 9, 'delegated', 1)!
  expect(ledger.latestCostSummary('controller')).toBeUndefined()

  expect(ledger.admit(task, { ...request('usd'), tariff })).toBe('admitted')
  ledger.settle(task, 'usd', 'completed', receipt)
  for (const id of ['cny-first', 'cny-second']) {
    expect(ledger.admit(task, { ...request(id), tariff: { ...tariff, currency: 'CNY', uncachedInputPerMillion: '0.000001' } }))
      .toBe('admitted')
    ledger.settle(task, id, 'completed', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
  }
  expect(ledger.admit(task, { ...request('interrupted'), tariff })).toBe('admitted')
  expect(ledger.admit(task, { ...request('partial'), tariff })).toBe('admitted')
  ledger.settle(task, 'partial', 'failed', { inputTokens: 10, outputTokens: 3, totalTokens: 19 })
  expect(ledger.admit(other, { ...request('other'), tariff })).toBe('admitted')
  ledger.settle(other, 'other', 'completed', receipt)
  expect(ledger.admit(older, { ...request('older'), tariff })).toBe('admitted')
  ledger.settle(older, 'older', 'completed', receipt)

  expect(ledger.latestCostSummary('controller')).toEqual({
    taskId: 'delegated', requestCount: 5, pricedRequests: 3, unknownRequests: 2,
    estimates: [{ currency: 'CNY', amount: '0.000000000002' }, { currency: 'USD', amount: '0.000042' }],
  })
  expect(ledger.latestCostSummary('other-controller')).toEqual({
    taskId: 'delegated', requestCount: 1, pricedRequests: 1, unknownRequests: 0,
    estimates: [{ currency: 'USD', amount: '0.000042' }],
  })
})

it('sums only the requested controller and user input after newer turns and restart', () => {
  const f = fixture()
  const ledger = f.open()
  const first = ledger.openTask('controller', 1, 'accepted-input', 2)!
  const later = ledger.openTask('controller', 2, 'later-input', 1)!
  const other = ledger.openTask('other-controller', 1, 'accepted-input', 1)!
  ledger.openTask('controller', 3, 'empty', 2)
  ledger.openTask('controller', 4, 'standard', undefined)
  for (const [scope, id] of [[first, 'first'], [later, 'later'], [other, 'other']] as const) {
    expect(ledger.admit(scope, { ...request(id), tariff })).toBe('admitted')
    ledger.settle(scope, id, 'completed', receipt)
  }
  expect(ledger.admit(first, request('unpriced'))).toBe('admitted')
  ledger.settle(first, 'unpriced', 'completed', receipt)
  f.close(ledger)

  const reopened = f.open()
  const estimates = [{ currency: 'USD', amount: '0.000042' }]
  expect(reopened.taskCostSummary('controller', 'accepted-input')).toEqual({
    requestCount: 2, pricedRequests: 1, unknownRequests: 1, estimates,
  })
  expect(reopened.taskCostSummary('controller', 'later-input')).toEqual({
    requestCount: 1, pricedRequests: 1, unknownRequests: 0, estimates,
  })
  expect(reopened.taskCostSummary('other-controller', 'later-input')).toBeUndefined()
  expect(reopened.taskCostSummary('controller', 'empty')).toBeUndefined()
  expect(reopened.taskCostSummary('controller', 'standard')).toBeUndefined()
})

it('preserves the original task limit when a user input is replayed', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 5, 'accepted-input', 2)!
  const other = f.open()

  expect(other.openTask('controller', 9, 'accepted-input', 30)).toEqual({
    controllerId: 'controller', taskId: 'accepted-input', turn: 5, limit: 2,
  })
  expect(other.openTask('controller', 10, 'accepted-input', undefined)).toEqual(task)
  expect(other.currentTask('controller')).toEqual(task)
  const changedLimit = { ...task, limit: 30 }
  expect(other.remaining(changedLimit)).toBe(0)
  expect(other.admit(changedLimit, request('changed-limit'))).toBe('exhausted')
  expect(ledger.remaining(task)).toBe(2)
})

it('persists exact relay attribution even when the current task changes', () => {
  const f = fixture()
  const ledger = f.open()
  const first = ledger.openTask('controller', 1, 'input-one', 1)!
  ledger.bindRelay('worker', 'relay', 'controller', first)
  const second = ledger.openTask('controller', 2, 'input-two', 2)!
  ledger.bindRelay('worker', 'relay', 'controller', second)
  ledger.bindRelay('worker', 'relay', 'unrelated-parent', second)
  f.close(ledger)

  const reopened = f.open()
  expect(reopened.currentTask('controller')).toEqual(second)
  expect(reopened.readRelay('worker', 'relay', 'controller')).toEqual(first)
  expect(reopened.readRelay('worker', 'relay', 'unrelated-parent')).toBeUndefined()
  expect(reopened.readRelay('other-worker', 'relay', 'controller')).toBeUndefined()
  expect(reopened.readRelay('worker', 'other-relay', 'controller')).toBeUndefined()
})

it('keeps Standard mode current when older tasks arrive or replay', () => {
  const f = fixture()
  const ledger = f.open()
  const first = ledger.openTask('controller', 1, 'input-one', 1)!
  ledger.bindRelay('worker', 'relay', 'controller', first)
  expect(ledger.admit(first, request('used'))).toBe('admitted')
  expect(ledger.openTask('controller', 3, 'standard-input', undefined)).toBeUndefined()
  f.close(ledger)

  const reopened = f.open()
  expect(reopened.currentTask('controller')).toBeUndefined()
  expect(reopened.openTask('controller', 2, 'late-input', 7)?.limit).toBe(7)
  expect(reopened.openTask('controller', 4, 'standard-input', 7)).toBeUndefined()
  expect(reopened.openTask('controller', 5, 'input-one', 7)).toEqual(first)
  expect(reopened.currentTask('controller')).toBeUndefined()
  expect(reopened.readRelay('worker', 'relay', 'controller')).toEqual(first)
  expect(reopened.remaining(first)).toBe(0)

  const latest = reopened.openTask('controller', 6, 'new-input', 2)
  expect(latest?.limit).toBe(2)
  expect(reopened.openTask('controller', 5, 'late-standard', undefined)).toBeUndefined()
  expect(reopened.currentTask('controller')).toEqual(latest)
})

it('retains an unresolved reservation after process exit and persists the first known receipt', () => {
  const f = fixture()
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    const { openSubagentBudgetLedger } = await import(process.argv[1]);
    const ledger = openSubagentBudgetLedger(process.argv[2]);
    const task = ledger.openTask('controller', 1, 'input', 2);
    const result = ledger.admit(task, ${JSON.stringify(request('pending'))});
    process.exit(result === 'admitted' ? 17 : 18);
  `, moduleUrl, f.path], { encoding: 'utf8' })
  expect(child.error).toBeUndefined()
  expect(child.status, child.stderr).toBe(17)

  const ledger = f.open()
  const task = ledger.currentTask('controller')!
  expect(ledger.remaining(task)).toBe(1)
  expect(ledger.admit(task, request('settled'))).toBe('admitted')
  ledger.settle(task, 'settled', 'completed', {
    inputTokens: 0, outputTokens: 3, totalTokens: 13, cacheReadTokens: 9,
    cacheWriteTokens: 1, reasoningTokens: 2,
  })
  ledger.settle(task, 'settled', 'cancelled')
  ledger.settle(task, 'settled', 'failed', { inputTokens: 100, outputTokens: 100 })
  f.close(ledger)

  const reopened = f.open()
  expect(reopened.remaining(task)).toBe(0)
  expect(reopened.admit(task, request('pending'))).toBe('replayed')
  expect(reopened.admit(task, request('settled'))).toBe('replayed')
  expect(reopened.admit(task, request('new'))).toBe('exhausted')
  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare(`
    SELECT request_id, child_id, worker_turn, step, provider, model, outcome,
           input_tokens, output_tokens, total_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens
    FROM subagent_budget_requests ORDER BY request_id
  `).all()).toEqual([
    {
      request_id: 'pending', child_id: 'worker', worker_turn: 4, step: 0, provider: 'fixture', model: 'economy',
      outcome: null, input_tokens: null, output_tokens: null, total_tokens: null,
      cache_read_tokens: null, cache_write_tokens: null, reasoning_tokens: null,
    },
    {
      request_id: 'settled', child_id: 'worker', worker_turn: 4, step: 0, provider: 'fixture', model: 'economy',
      outcome: 'completed', input_tokens: 0, output_tokens: 3, total_tokens: 13,
      cache_read_tokens: 9, cache_write_tokens: 1, reasoning_tokens: 2,
    },
  ])
})

it('records late provider usage without replacing the first terminal outcome', () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 1)!
  expect(ledger.admit(task, request('request'))).toBe('admitted')
  ledger.settle(task, 'request', 'failed')
  const other = f.open()
  other.settle(task, 'request', 'completed', { inputTokens: 10, outputTokens: 2 })
  ledger.settle(task, 'request', 'completed', { inputTokens: 70, outputTokens: 90, totalTokens: 160 })

  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare(`
    SELECT outcome, input_tokens, output_tokens, total_tokens FROM subagent_budget_requests
  `).get()).toEqual({ outcome: 'failed', input_tokens: 10, output_tokens: 2, total_tokens: null })
})

it('keeps a replayed request attached to its original task', () => {
  const f = fixture()
  const ledger = f.open()
  const first = ledger.openTask('controller', 1, 'input-one', 1)!
  expect(ledger.admit(first, request('request'))).toBe('admitted')
  const other = f.open()
  const second = other.openTask('controller', 2, 'input-two', 2)!
  expect(other.admit(second, { ...request('request'), model: 'other-model' })).toBe('replayed')
  other.settle(second, 'request', 'failed')

  expect(other.remaining(second)).toBe(2)
  using database = new DatabaseSync(f.path, { readOnly: true })
  expect(database.prepare(`
    SELECT task_id, model, outcome FROM subagent_budget_requests WHERE request_id = 'request'
  `).all()).toEqual([{ task_id: 'input-one', model: 'economy', outcome: null }])
})

it('admits only one concurrent reservation for the final slot across SQLite handles', async () => {
  const f = fixture()
  const ledger = f.open()
  const task = ledger.openTask('controller', 1, 'input', 1)!
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const workers: Worker[] = []
  const outcomes = []
  try {
    for (const id of ['worker-one', 'worker-two']) {
      const worker = new Worker(`
        const { parentPort, workerData } = require('node:worker_threads');
        (async () => {
          const { openSubagentBudgetLedger } = await import(workerData.moduleUrl);
          const ledger = openSubagentBudgetLedger(workerData.path);
          try {
            parentPort.postMessage('ready');
            Atomics.wait(workerData.gate, 0, 0);
            parentPort.postMessage(ledger.admit(workerData.task, workerData.request));
          } finally {
            ledger.close();
          }
        })();
      `, { eval: true, workerData: { moduleUrl, path: f.path, gate, task, request: request(id) } })
      workers.push(worker)
      expect(await once(worker, 'message')).toEqual(['ready'])
      outcomes.push(once(worker, 'message'))
    }
    Atomics.store(gate, 0, 1)
    Atomics.notify(gate, 0)
    const results = (await Promise.all(outcomes)).map(([outcome]) => outcome)
    expect(results.sort()).toEqual(['admitted', 'exhausted'])
    expect(ledger.remaining(task)).toBe(0)
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}, 10_000)
