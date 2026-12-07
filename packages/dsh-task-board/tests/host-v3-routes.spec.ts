import { createHash } from 'node:crypto'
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
import {
  makeTaskBoardRunFeedbackRoute, makeTaskBoardSkillCandidateRoute, makeTaskBoardSkillDraftRoute, makeTaskBoardTaskReviewRoute,
} from '../src/host/run-feedback-route.ts'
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

  it('exports a skill draft from current authorized repeated reviews with user-entered material', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-skill-draft-route-'))
    roots.push(root)
    const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => 10 })
    const reviewer = () => 'local-owner'
    const draft = { name: 'summarize-reports', description: 'Use for verified report summaries', body: '# Steps\nRead the report and check the totals.' }
    const archive = Buffer.from('controlled test archive')
    const build = vi.fn(() => archive)
    const route = makeTaskBoardSkillDraftRoute(store, reviewer, () => build)
    expect(route.path).toBe('/api/dsh-task-board/v3/skill-draft')
    async function exportDraft(revision: number, origin?: string) {
      const { response, end } = sseResponse()
      const trusted = trustedSseRequest()
      const body = Buffer.from(JSON.stringify({ taskId: 'completed', revision, ...draft }))
      const request = Object.assign(Readable.from([body]), {
        url: route.path, method: 'POST', socket: trusted.socket,
        headers: { ...trusted.headers, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      }) as unknown as IncomingMessage
      await route.handler(request, response)
      const [status, headers] = vi.mocked(response.writeHead).mock.calls[0] ?? []
      return { status, headers, body: end.mock.calls[0]?.[0] }
    }
    try {
      const again = startExecution(completedTask(), 4, 'execution-2')
      again.execution.sessionId = 'session-2'
      await store.save([settleExecution(again.task, 'execution-2', 'succeeded', 5, undefined)])
      expect((await exportDraft(0)).status).toBe(409)
      await store.taskReviewStats(reviewer, { mode: 'active', revision: 0 })
      for (const executionId of ['execution-1', 'execution-2']) {
        const key = { taskId: 'completed', executionId }
        const result = await store.runFeedback(key, reviewer)
        if (result.status !== 'ok') throw new Error('Missing review source')
        await store.runFeedback(key, reviewer, { ...result.receipt, decision: 'accepted' })
      }
      expect((await exportDraft(1, 'https://example.test')).status).toBe(403)
      expect((await exportDraft(0)).status).toBe(409)
      expect(build).not.toHaveBeenCalled()
      const exported = await exportDraft(1)
      expect(exported.status).toBe(200)
      expect(exported.headers).toMatchObject({
        'content-type': 'application/zip', 'content-disposition': 'attachment; filename="summarize-reports-draft.zip"',
        'cache-control': 'no-store',
      })
      expect(Buffer.from(exported.body)).toEqual(archive)
      expect(build).toHaveBeenCalledExactlyOnceWith(draft)
      await store.taskReviewStats(reviewer, { mode: 'off', revision: 1 })
      expect((await exportDraft(2)).status).toBe(409)
      expect(build).toHaveBeenCalledTimes(1)
    } finally { await store.close() }
  })

  it('keeps private skill versions and their current acceptance references through competing edits and revocation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-skill-candidate-'))
    roots.push(root)
    const path = join(root, 'tasks-v3.json')
    const store = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => 10 })
    let readAt = 11
    const second = new HostTaskStoreV3({ path, storage: 'sqlite', now: () => readAt })
    const format = ({ name, description, body }: { name: string; description: string; body: string }) => {
      const header = `---\nname: '${name}'\ndescription: '${description}'\n---\n\n`
      return { path: `${name}/SKILL.md`, description, text: `${header}${body}\n`, bodyOffset: header.length }
    }
    const pack = vi.fn(({ text }: { text: string }) => Buffer.from(text))
    let owner: string | undefined = 'local-owner'
    const reviewer = () => owner
    let artifactsAvailable = true
    const makeRoute = (ledger: HostTaskStoreV3) => makeTaskBoardSkillCandidateRoute(ledger, reviewer, () => artifactsAvailable ? { format, pack } : undefined)
    const route = makeRoute(store)
    const otherRoute = makeRoute(second)
    const peer = { principal: { kind: 'owner' } } as Parameters<typeof route.handler>[2]
    const name = 'summarize-reports'
    const draft = { taskId: 'completed', revision: 1, baseVersion: 0, name, description: 'Use for report summaries', body: 'Check the totals.', reason: 'Document the accepted procedure' }
    async function request(options: { query?: string; input?: typeof draft; origin?: string; via?: typeof route; admitted?: boolean } = {}) {
      const { query = '', input, origin, via = route, admitted = true } = options
      const { response, end } = sseResponse()
      const trusted = trustedSseRequest()
      await via.handler(Object.assign(Readable.from(input === undefined ? [] : [Buffer.from(JSON.stringify(input))]), {
        url: `${via.path}${query}`, method: input === undefined ? 'GET' : 'POST', socket: trusted.socket,
        headers: { ...trusted.headers, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      }) as unknown as IncomingMessage, response, admitted ? peer : undefined)
      const [status, headers] = vi.mocked(response.writeHead).mock.calls[0] ?? []
      const body = Buffer.from(end.mock.calls[0]?.[0]).toString('utf8')
      return { status, headers, body: query.includes('download=zip') && status === 200 ? body : JSON.parse(body) }
    }
    try {
      expect(route.path).toBe('/api/dsh-task-board/v3/skill-candidates')
      expect(await request({ admitted: false })).toMatchObject({ status: 403 })
      const again = startExecution(completedTask(), 4, 'execution-2')
      again.execution.sessionId = 'session-2'
      const onceMore = startExecution(settleExecution(again.task, 'execution-2', 'succeeded', 5, undefined), 6, 'execution-3')
      onceMore.execution.sessionId = 'session-3'
      await store.save([settleExecution(onceMore.task, 'execution-3', 'succeeded', 7, undefined)])
      expect(await request({ input: draft })).toMatchObject({ status: 409 })
      await store.taskReviewStats(reviewer, { mode: 'active', revision: 0 })
      const target = (executionId: string) => ({ taskId: 'completed', executionId })
      const accept = async (executionId: string) => {
        const current = await store.runFeedback(target(executionId), reviewer)
        if (current.status !== 'ok') throw new Error('Missing review source')
        return store.runFeedback(target(executionId), reviewer, { ...current.receipt, decision: 'accepted' })
      }
      await accept('execution-1')
      expect(await request({ input: draft })).toMatchObject({ status: 409 })
      await accept('execution-2')
      expect(await request({ input: draft, origin: 'https://example.test' })).toMatchObject({ status: 403 })
      expect(await request({ input: { ...draft, reason: '\ud800' } })).toMatchObject({ status: 400 })
      const statistics = makeTaskBoardTaskReviewRoute(store, reviewer, () => true, () => true)
      const { response, end } = sseResponse()
      const trusted = trustedSseRequest()
      await statistics.handler(Object.assign(Readable.from([Buffer.from('{"mode":"paused","revision":0}')]), {
        url: statistics.path, method: 'POST', socket: trusted.socket, headers: { ...trusted.headers, 'content-type': 'application/json' },
      }) as unknown as IncomingMessage, response)
      expect(vi.mocked(response.writeHead).mock.calls[0]?.[0]).toBe(409)
      expect(JSON.parse(String(end.mock.calls[0]?.[0]))).toMatchObject({ current: {
        revision: 1, canExportSkillDraft: true, hasSkillCandidates: true, canSaveSkillCandidate: true,
      } })
      expect(await request({ input: draft })).toMatchObject({ status: 200, body: { version: 1 } })
      expect(await request({ input: draft, via: otherRoute })).toMatchObject({ status: 200, body: { version: 1 } })
      const manifest = format(draft).text
      const query = `?name=${name}&version=1`
      const original = await request({ query })
      expect(original).toMatchObject({ status: 200, body: {
        name, version: 1, latestVersion: 1, manifest, body: draft.body, reason: draft.reason,
        digest: createHash('sha256').update(manifest).digest('hex'),
        sourceCount: 2, sources: [{ executionId: 'execution-1', reviewRevision: 1 }, { executionId: 'execution-2', reviewRevision: 1 }],
      } })
      const left = { ...draft, baseVersion: 1, body: 'Check subtotals and grand totals.', reason: 'Validate subtotals' }
      const right = { ...left, body: 'Check totals and ranges.', reason: 'Validate ranges' }
      const concurrent = await Promise.all([request({ input: left }), request({ input: right, via: otherRoute })])
      expect(concurrent.map(result => result.status).sort()).toEqual([200, 409])
      expect(concurrent.find(result => result.status === 409)?.body).toMatchObject({ currentVersion: 2 })
      expect(await request({ via: otherRoute })).toMatchObject({ status: 200, body: { versions: [
        { name, version: 2, sourceCount: 2 }, { name, version: 1, sourceCount: 2 },
      ], hasMore: false } })
      expect((await request()).body.versions[0]).not.toHaveProperty('manifest')
      expect(await request({ query: `${query}&download=zip`, via: otherRoute })).toMatchObject({ status: 200, body: manifest })
      expect(pack).toHaveBeenCalledWith({ path: `${name}/SKILL.md`, text: manifest })
      await accept('execution-3')
      const saved = concurrent[0].status === 200 ? left : right
      const refreshed = { ...saved, baseVersion: 2, reason: 'Include the latest independently accepted execution' }
      expect(await request({ input: refreshed })).toMatchObject({ status: 200, body: { version: 3 } })
      expect(await request({ input: refreshed, via: otherRoute })).toMatchObject({ status: 200, body: { version: 3 } })
      expect(await request({ query: `?name=${name}&version=2` })).toMatchObject({ status: 200, body: { sourceCount: 2 } })
      expect(await request({ query: `?name=${name}&version=3` })).toMatchObject({ status: 200, body: {
        manifest: format(saved).text, sourceCount: 3, sources: [
          { executionId: 'execution-1' }, { executionId: 'execution-2' }, { executionId: 'execution-3' },
        ],
      } })
      artifactsAvailable = false
      expect(await request({ query })).toMatchObject({ status: 200, body: { manifest } })
      expect(await request({ query: `${query}&download=zip` })).toMatchObject({ status: 503 })
      artifactsAvailable = true
      readAt = 11 + 30 * 86_400_000
      expect(await request({ query, via: otherRoute })).toMatchObject({ status: 200, body: { sourceCount: 0, sources: [] } })
      owner = 'other-owner'
      expect(await request({ query })).toMatchObject({ status: 404 })
      expect(await request()).toMatchObject({ status: 200, body: { versions: [] } })
      owner = undefined
      expect(await request()).toMatchObject({ status: 404 })
      owner = 'local-owner'
      const receipt = await store.runFeedback(target('execution-1'), reviewer)
      if (receipt.status !== 'ok') throw new Error('Missing review receipt')
      await store.runFeedback(target('execution-1'), reviewer, { ...receipt.receipt, decision: 'needs-work' })
      expect(await request({ query })).toMatchObject({ status: 200, body: { sourceCount: 1, sources: [{ executionId: 'execution-2' }] } })
      await store.taskReviewStats(reviewer, { mode: 'off', revision: 1 })
      expect(await request({ query })).toMatchObject({ status: 200, body: { latestVersion: 3, sourceCount: 0, sources: [], manifest } })
      expect(await request({ input: { ...left, baseVersion: 3, revision: 2 } })).toMatchObject({ status: 409 })
    } finally { await Promise.all([store.close(), second.close()]) }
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
