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
