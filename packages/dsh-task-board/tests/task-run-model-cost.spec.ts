import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { SqliteWorkerClient } from '../src/host/sqlite-worker.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const key = { taskId: 'task', executionId: 'execution' }
const input = { sessionId: 'session', rpcId: key.executionId, messageId: 'sdk-message', prompt: 'Actual task input' }
const usage = { inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 7, totalTokens: 23 }
const route = { provider: 'provider', model: 'model' }
const createTariff = (currency = 'USD') => ({
  ...route, currency, uncachedInputPerMillion: '2', cacheReadPerMillion: '1',
  cacheWritePerMillion: '3', outputPerMillion: '4',
})
const makeTask = () => {
  const base = createTask({ title: 'Report', description: '', prompt: 'Task specification' }, 1, key.taskId)
  const { task, execution } = startExecution(base, 2, key.executionId)
  Object.assign(execution, {
    workspaceId: 'workspace', sessionId: input.sessionId, turnBoundary: { seq: 3 },
    promptDigest: createHash('sha256').update(input.prompt).digest('hex'),
  })
  return task
}

test('records exact request tariffs and preserves accepted model costs across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-run-model-cost-'))
  const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => 20 }
  const store = new HostTaskStoreV3(options)
  const reopened = new HostTaskStoreV3(options)
  let owner: string | undefined = 'owner'
  const sessionOwner = (sessionId: string) => sessionId === input.sessionId ? owner : undefined
  const task = makeTask()

  try {
    await store.save([task])
    const workerCalls = vi.spyOn(SqliteWorkerClient.prototype, 'call')
    const ordinaryOwner = vi.fn(sessionOwner)
    try {
      expect(store.createTaskRunModelMeter({ ...input, rpcId: 'ordinary-chat' }, ordinaryOwner)).toBeUndefined()
      expect(workerCalls).not.toHaveBeenCalled()
      expect(ordinaryOwner).not.toHaveBeenCalled()
    } finally {
      workerCalls.mockRestore()
    }
    expect(store.createTaskRunModelMeter({ ...input, sessionId: 'other' }, sessionOwner)).toBeUndefined()
    expect(store.createTaskRunModelMeter({ ...input, prompt: 'Other input' }, sessionOwner)).toBeUndefined()
    expect(store.createTaskRunModelMeter(input, () => undefined)).toBeUndefined()

    const meter = store.createTaskRunModelMeter(input, sessionOwner)
    expect(meter).toBeDefined()
    const tariff = createTariff()
    expect(await meter!.admit({ id: 'first', ...route, tariff })).toBe(true)
    tariff.outputPerMillion = '40'
    expect(await meter!.admit({ id: 'first', ...route, tariff })).toBe(false)
    expect(await meter!.admit({ id: 'second', ...route, tariff: createTariff('CNY') })).toBe(true)
    expect(await meter!.admit({ id: 'interrupted', ...route, tariff: createTariff() })).toBe(true)
    expect(await meter!.admit({ id: 'other-route', ...route, tariff: { ...createTariff(), provider: 'different' } })).toBe(true)
    const replay = store.createTaskRunModelMeter({ ...input, messageId: 'other-message' }, sessionOwner)
    expect(await replay?.admit({ id: 'wrong-message', ...route, tariff })).toBe(false)
    owner = 'different-owner'
    expect(await meter!.admit({ id: 'wrong-current-owner', ...route, tariff })).toBe(false)
    const foreign = store.createTaskRunModelMeter(input, sessionOwner)
    expect(await foreign?.admit({ id: 'wrong-owner', ...route, tariff })).toBe(false)
    owner = 'owner'

    const reported = { ...usage, text: input.prompt }
    await meter!.settle({ id: 'first', outcome: 'completed', usage: reported })
    await meter!.settle({ id: 'first', outcome: 'completed', usage: { ...usage, outputTokens: 17, totalTokens: 33 } })
    await meter!.settle({ id: 'second', outcome: 'failed', usage })
    await meter!.settle({ id: 'other-route', outcome: 'completed', usage })
    await store.save([settleExecution(task, key.executionId, 'succeeded', 5, undefined)])
    expect(store.createTaskRunModelMeter(input, sessionOwner)).toBeUndefined()
    expect(await meter!.admit({ id: 'late-admission', ...route, tariff })).toBe(false)

    const initial = await store.runFeedback(key, sessionOwner)
    expect(initial.status).toBe('ok')
    if (initial.status !== 'ok') throw new Error('Expected an unreviewed execution')
    const accepted = await store.runFeedback(key, sessionOwner, { ...initial.receipt, decision: 'accepted' })
    if (accepted.status !== 'ok') throw new Error('Expected an accepted execution')

    await store.close()
    const receipts = new DatabaseSync(join(root, 'tasks-v3.sqlite'), { readOnly: true })
    try {
      const sources = receipts.prepare('SELECT * FROM task_run_model_sources').all()
      const requests = receipts.prepare('SELECT * FROM task_run_model_requests').all()
      expect(sources).toHaveLength(1)
      expect(requests).toHaveLength(4)
      expect(JSON.stringify({ sources, requests })).not.toContain(input.prompt)
    } finally {
      receipts.close()
    }
    const proof = accepted.receipt
    expect(await reopened.readAcceptedTaskRunModelCost(key, () => 'different-owner', proof)).toBeUndefined()
    expect(await reopened.readAcceptedTaskRunModelCost(key, sessionOwner, { ...proof, revision: 0 })).toBeUndefined()
    expect(await reopened.readAcceptedTaskRunModelCost(key, sessionOwner, { ...proof, sourceVersion: 'other' })).toBeUndefined()
    expect(await reopened.readAcceptedTaskRunModelCost(key, sessionOwner, proof)).toEqual({
      sessionId: input.sessionId,
      messageId: input.messageId,
      controller: {
        requestCount: 4, pricedRequests: 2, unknownRequests: 2,
        estimates: [{ currency: 'CNY', amount: '0.000058' }, { currency: 'USD', amount: '0.000058' }],
      },
    })
    const revoked = await reopened.runFeedback(key, sessionOwner, { ...proof, decision: null })
    if (revoked.status !== 'ok') throw new Error('Expected a revoked review')
    expect(await reopened.readAcceptedTaskRunModelCost(key, sessionOwner, proof)).toBeUndefined()
    expect(await reopened.readAcceptedTaskRunModelCost(key, sessionOwner, revoked.receipt)).toBeUndefined()
  } finally {
    await store.close()
    await reopened.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('reports unavailable measurement for an accepted legacy run without model request receipts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-run-model-cost-legacy-'))
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => 20 })
  const sessionOwner = () => 'owner'
  try {
    await store.save([settleExecution(makeTask(), key.executionId, 'succeeded', 5, undefined)])
    const current = await store.runFeedback(key, sessionOwner)
    if (current.status !== 'ok') throw new Error('Expected an unreviewed legacy run')
    const accepted = await store.runFeedback(key, sessionOwner, { ...current.receipt, decision: 'accepted' })
    if (accepted.status !== 'ok') throw new Error('Expected an accepted legacy run')
    expect(await store.readAcceptedTaskRunModelCost(key, sessionOwner, accepted.receipt)).toBeNull()
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('revalidates the persisted start before admission against a competing Host write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-run-model-cost-start-'))
  const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const }
  const store = new HostTaskStoreV3(options)
  const other = new HostTaskStoreV3(options)
  const sessionOwner = () => 'owner'
  const task = makeTask()
  try {
    // Only the durably published task can become a model source.
    expect(store.createTaskRunModelMeter(input, sessionOwner)).toBeUndefined()
    delete task.executions[0]!.turnBoundary
    await store.save([task])
    expect(store.createTaskRunModelMeter(input, sessionOwner)).toBeUndefined()
    task.executions[0]!.turnBoundary = { seq: 3 }
    await store.save([task])
    const stale = store.createTaskRunModelMeter(input, sessionOwner)!
    expect(stale).toBeDefined()

    task.executions[0]!.turnBoundary = { seq: 4 }
    await other.save([task])
    expect(await stale.admit({ id: 'stale', ...route, tariff: createTariff() })).toBe(false)
    await store.load()
    const current = store.createTaskRunModelMeter(input, sessionOwner)!
    expect(await current.admit({ id: 'current', ...route, tariff: createTariff() })).toBe(true)

    // Deletion atomically prunes private anchors, and delayed callbacks
    // cannot recreate them.
    await other.save([])
    await current.settle({ id: 'current', outcome: 'completed', usage })
    expect(await current.admit({ id: 'deleted', ...route, tariff: createTariff() })).toBe(false)
    const receipts = new DatabaseSync(join(root, 'tasks-v3.sqlite'), { readOnly: true })
    try {
      expect(receipts.prepare('SELECT * FROM task_run_model_sources').all()).toEqual([])
      expect(receipts.prepare('SELECT * FROM task_run_model_requests').all()).toEqual([])
    } finally {
      receipts.close()
    }
  } finally {
    await store.close()
    await other.close()
    await rm(root, { recursive: true, force: true })
  }
})
