import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  TASK_BOARD_SCHEDULER_STATUS_PATH,
  TASK_BOARD_V3_API_PATH,
  TASK_BOARD_V3_EVENTS_PATH,
  makeTaskBoardV3Routes,
} from '../src/host/v3-routes.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import { makeTaskBoardRunFeedbackRoute } from '../src/host/run-feedback-route.ts'
import { migrateV2DocumentToV3 } from '../src/core/store-v3.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function trustedSseRequest(): IncomingMessage {
  return Object.assign(new EventEmitter(), {
    method: 'GET',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:43125', origin: 'http://127.0.0.1:43125' },
  }) as unknown as IncomingMessage
}

function sseResponse(): { response: ServerResponse; writes: string[]; end: ReturnType<typeof vi.fn> } {
  const writes: string[] = []
  const end = vi.fn()
  const response = Object.assign(new EventEmitter(), {
    writeHead: vi.fn(),
    write: (value: unknown) => { writes.push(String(value)); return true },
    end,
  }) as unknown as ServerResponse
  return { response, writes, end }
}

async function runFeedbackRequest(
  route: ReturnType<typeof makeTaskBoardRunFeedbackRoute>,
  body?: Record<string, unknown>,
  headers: Partial<IncomingMessage['headers']> = {},
) {
  const path = '/api/dsh-task-board/v3/run-feedback'
  expect(route).toMatchObject({ kind: 'exact', path })
  const { response, end } = sseResponse()
  const method = body === undefined ? 'GET' : 'POST'
  const trusted = trustedSseRequest()
  const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    url: `${path}?taskId=completed&executionId=execution-1`,
    method,
    socket: trusted.socket,
    headers: { ...trusted.headers, 'content-type': 'application/json', ...headers },
  }) as unknown as IncomingMessage
  await route.handler(request, response)
  return {
    status: vi.mocked(response.writeHead).mock.calls[0]?.[0],
    body: JSON.parse(String(end.mock.calls[0]?.[0])) as Record<string, unknown>,
  }
}

function completedTask() {
  const task = createTask({ title: 'Completed', description: '', prompt: 'p' }, 1, 'completed')
  const running = startExecution(task, 2, 'execution-1')
  running.execution.sessionId = 'session-1'
  return settleExecution(running.task, 'execution-1', 'succeeded', 3, undefined)
}

describe('Task Board v3 Host routes', () => {
  it('registers only fixed v3 ledger, event, and scheduler-status routes', () => {
    const store = new HostTaskStoreV3({ path: 'unused.json' })
    const family = makeTaskBoardV3Routes(store, {
      scheduler: {
        status: () => ({ available: true, mode: 'host', provider: 'task-board-host' }),
      },
    })
    expect(family.routes.map(route => [route.kind, route.path])).toEqual([
      ['exact', TASK_BOARD_V3_API_PATH],
      ['exact', TASK_BOARD_V3_EVENTS_PATH],
      ['exact', TASK_BOARD_SCHEDULER_STATUS_PATH],
    ])
    family.dispose()
  })

  it('pushes a fixed SSE change frame after an atomic Host mutation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-v3-events-'))
    roots.push(root)
    const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), now: () => 10, randomId: () => 'events' })
    const family = makeTaskBoardV3Routes(store)
    const route = family.routes.find(candidate => candidate.path === TASK_BOARD_V3_EVENTS_PATH)
    const request = trustedSseRequest()
    const { response, writes, end } = sseResponse()

    await route!.handler(request, response)
    await store.mutate(document => {
      document.tasks = [createTask({ title: 'changed', description: '', prompt: 'p' }, 10, 'changed')]
      return { result: undefined }
    })

    expect(writes.join('')).toContain('"type":"ready"')
    expect(writes.join('')).toContain('"type":"changed"')
    family.dispose()
    expect(end).toHaveBeenCalledOnce()
  })

  it('records explicit feedback separately from migrated success and arbitrates updates across Host stores', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-v3-feedback-'))
    roots.push(root)
    const path = join(root, 'tasks-v3.json')
    const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 20 })
    const other = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 21 })
    let owner: string | undefined = 'local-owner'
    const authorize = (sessionId: string) => sessionId === 'session-1' ? owner : undefined
    const route = makeTaskBoardRunFeedbackRoute(first, authorize)
    const otherRoute = makeTaskBoardRunFeedbackRoute(other, authorize)
    try {
      const legacy = migrateV2DocumentToV3({ schemaVersion: 2, revision: 0, updatedAt: 3, tasks: [completedTask()] }, 3)
      const saved = await first.save(legacy.tasks)
      expect(saved.tasks[0]?.runs?.[0]?.resultStatus).toBe('accepted')

      const initial = await runFeedbackRequest(route)
      expect(initial).toMatchObject({ status: 200, body: { decision: null, revision: 0, reviewedAt: null, sessionId: 'session-1', startedAt: 2, finishedAt: 3 } })
      const command = { sourceVersion: initial.body.sourceVersion, revision: 0, decision: 'accepted' }
      expect(await runFeedbackRequest(route, command, { origin: 'http://other.example' })).toMatchObject({ status: 403 })
      expect(await runFeedbackRequest(route, command, { origin: undefined })).toMatchObject({ status: 403 })
      expect(await runFeedbackRequest(route, { ...command, owner: 'another-owner' })).toMatchObject({ status: 400 })
      expect(await runFeedbackRequest(route, command)).toMatchObject({
        status: 200, body: { decision: 'accepted', revision: 1, reviewedAt: 20 },
      })
      expect(await runFeedbackRequest(otherRoute, { ...command, decision: 'needs-work' })).toMatchObject({
        status: 409, body: { current: { decision: 'accepted', revision: 1 } },
      })
      expect(await other.load()).toEqual(saved)
      const renamed = structuredClone(saved)
      renamed.tasks[0]!.title = 'Renamed from another tab'
      await other.save(renamed)
      await first.close()

      expect(await runFeedbackRequest(otherRoute)).toMatchObject({ status: 200, body: { decision: 'accepted', revision: 1 } })
      owner = 'other-owner'
      expect(await runFeedbackRequest(otherRoute)).toMatchObject({ status: 200, body: { decision: null, revision: 0 } })
      owner = undefined
      expect(await runFeedbackRequest(otherRoute, { ...command, revision: 1 })).toMatchObject({ status: 404 })
      owner = 'local-owner'
      expect(await runFeedbackRequest(otherRoute, { ...command, revision: 1, decision: null })).toMatchObject({
        status: 200, body: { decision: null, revision: 2, reviewedAt: null },
      })
      expect(await runFeedbackRequest(otherRoute, { ...command, revision: 1 })).toMatchObject({ status: 409 })

      const replaced = await other.load()
      const execution = replaced.tasks[0]!.executions[0]!
      execution.endedAt = execution.finishedAt = 4
      await other.save(replaced)
      expect(await runFeedbackRequest(otherRoute, { ...command, revision: 2 })).toMatchObject({ status: 404 })
      expect(await runFeedbackRequest(otherRoute)).toMatchObject({ status: 200, body: { decision: null, revision: 0 } })
      await other.clear()
      expect(await runFeedbackRequest(otherRoute)).toMatchObject({ status: 404 })
    } finally {
      await first.close()
      await other.close()
    }
  })

  it('opens a legacy ledger without publishing and preserves its JSON on the first explicit review', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-legacy-feedback-'))
    roots.push(root)
    const path = join(root, 'tasks-v3.json')
    const legacyPath = join(root, 'tasks-v2.json')
    const legacy = JSON.stringify({ schemaVersion: 2, revision: 5, updatedAt: 3, tasks: [completedTask()] })
    await writeFile(legacyPath, legacy)
    const authorize = () => 'local-owner'
    const first = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 20 })
    const route = makeTaskBoardRunFeedbackRoute(first, authorize)
    try {
      const initial = await runFeedbackRequest(route)
      expect(initial).toMatchObject({ status: 200, body: { decision: null, revision: 0 } })
      expect((await first.load()).migration?.status).toBe('pending-write')
      expect(await runFeedbackRequest(route, { sourceVersion: initial.body.sourceVersion, revision: 0, decision: 'needs-work' }))
        .toMatchObject({ status: 200, body: { decision: 'needs-work', revision: 1 } })
      expect((await first.load()).migration?.status).toBe('complete')
      expect(await readFile(legacyPath, 'utf8')).toBe(legacy)
    } finally {
      await first.close()
    }
    const reopened = new HostTaskStoreV3({ path, storage: 'sqlite' })
    try {
      expect(await runFeedbackRequest(makeTaskBoardRunFeedbackRoute(reopened, authorize))).toMatchObject({
        status: 200, body: { decision: 'needs-work', revision: 1, reviewedAt: 20 },
      })
    } finally {
      await reopened.close()
    }
  })
})
