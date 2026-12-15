import { expect, it, vi } from 'vitest'
import { RemoteTaskStoreV3 } from '../src/client/v3-host-store.ts'
import { BoardController } from '../src/core/controller.ts'
import type { ExecutionAdmission, ExecutionEvent, ExecutionService } from '../src/core/execution.ts'
import { createLedgerDocumentV3, type TaskLedgerDocumentV3 } from '../src/core/store-v3.ts'
import { createTask, type ExecutionRecord, type TaskRecord } from '../src/core/tasks.ts'

const now = 1_700_000_000_000
const input = { title: 'Original', description: '', prompt: 'Check this' }
const next = { ...input, title: 'Next task' }

it.each(['same turn', 'same millisecond', 'queued edit', 'unrelated task', 'different outcome', 'different evidence', 'competing edit'] as const)(
  'preserves concurrent board changes at live settlement: %s', async scenario => {
    let ledger = createLedgerDocumentV3({ tasks: [createTask(input, now, 'task')], revision: 1, updatedAt: now })
    const writes: number[] = []
    const fetchImpl: typeof fetch = async (_input, request) => {
      if (request?.method !== 'PUT') return Response.json(ledger)
      const doc = JSON.parse(String(request.body)) as TaskLedgerDocumentV3
      writes.push(doc.revision)
      if (doc.revision !== ledger.revision) return Response.json({ document: ledger }, { status: 409 })
      ledger = { ...doc, revision: doc.revision + 1 }
      return Response.json(ledger)
    }
    type Observe = (event: ExecutionEvent) => Promise<ExecutionAdmission> | undefined
    let observe!: Observe
    let localNow = now + 1
    const run = vi.fn(async (_task: TaskRecord, _execution: ExecutionRecord, emit: Observe) => {
      observe = emit
      expect(await emit({ kind: 'started', taskId: 'task', executionId: 'run',
        sessionId: 'session', workspaceId: 'workspace', turnBoundary: { seq: 2 } })).toBe(true)
    })
    const terminal = { kind: 'settled', taskId: 'task', executionId: 'run', outcome: 'succeeded', error: undefined } as const
    const board = (peer: boolean) => {
      const store = new RemoteTaskStoreV3(fetchImpl)
      const ids = peer ? ['other'] : ['run', 'next']
      const reconcile = () => scenario === 'unrelated task' ? undefined
        : { ...terminal, outcome: scenario === 'different outcome' ? 'failed' : 'succeeded' }
      return new BoardController({
        store, evidenceStore: store, exec: { run, reconcile } as unknown as ExecutionService,
        sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open: () => {} },
        now: () => peer ? now + 2 : localNow, uuid: () => ids.shift()!,
      })
    }
    const main = board(false)
    const peer = board(true)
    try {
      await main.start()
      expect(await main.runTask('task')).toBe(true)
      await peer.start()
      if (scenario === 'unrelated task') peer.createTask({ ...input, title: 'Other task' })
      expect(await peer.waitForPersistence()).toBe(true)
      if (scenario === 'different evidence') ledger.evidences[0]!.workspaceId = 'another'
      if (scenario === 'competing edit') {
        peer.updateTask('task', { title: 'Peer title' })
        expect(await peer.waitForPersistence()).toBe(true)
      }
      const before = structuredClone(ledger)
      const count = writes.length
      localNow = now + (scenario === 'same millisecond' || scenario === 'different evidence' ? 2 : 3)
      observe(terminal)
      if (scenario === 'queued edit' || scenario === 'competing edit') main.updateTask('task', { title: 'My title' })
      const conflict = ['different outcome', 'different evidence', 'competing edit'].includes(scenario)
      expect(await main.waitForPersistence()).toBe(!conflict)
      expect(writes[count]).toBe(3)
      expect(run).toHaveBeenCalledTimes(1)
      if (conflict) {
        expect(writes).toHaveLength(count + 1)
        expect(ledger).toEqual(before)
        expect(main.getSnapshot()).toMatchObject({ persistence: 'conflict', tasks: [{
          title: scenario === 'competing edit' ? 'My title' : 'Original', status: 'done',
        }] })
        expect(await main.runTask('task')).toBe(false)
        expect(run).toHaveBeenCalledTimes(1)
        return
      }
      if (scenario === 'same turn' || scenario === 'same millisecond') {
        expect(writes).toHaveLength(count + 1)
        expect(ledger).toEqual(before)
      } else {
        expect(writes.slice(count)).toEqual([3, before.revision])
        if (scenario === 'queued edit') expect(ledger.tasks[0]?.title).toBe('My title')
        else expect(ledger.tasks[1]?.title).toBe('Other task')
      }
      const finishedAt = now + (scenario === 'unrelated task' ? 3 : 2)
      expect(main.getLatestEvidence('task')?.finishedAt).toBe(finishedAt)
      main.createTask(next)
      expect(await main.waitForPersistence()).toBe(true)
      expect(ledger.tasks.at(-1)?.title).toBe(next.title)
      expect(ledger.tasks[0]?.executions).toMatchObject([{ id: 'run', result: 'succeeded', finishedAt }])
      expect(ledger.evidences).toMatchObject([{ runId: 'run', finishedAt }])
    } finally {
      main.dispose()
      peer.dispose()
    }
  },
)
