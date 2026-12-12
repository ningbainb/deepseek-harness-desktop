import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { TASK_REVIEW_OPPORTUNITIES_PATH, TASK_REVIEW_STATS_PATH } from '../src/core/task-review-stats.ts'
import { makeTaskBoardSkillDraftRoute, makeTaskBoardTaskReviewRoute } from '../src/host/run-feedback-route.ts'
import { makeTaskBoardSkillDistillationRoute } from '../src/host/skill-distillation-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import type { WebRoute } from '../src/host/v3-routes.ts'

const originalPrompt = '  Reconcile these private totals.  '
const promptDigest = createHash('sha256').update(originalPrompt).digest('hex')
const owner = () => 'local-owner'

async function post(route: WebRoute, body: unknown, trusted = true) {
  const request = Object.assign(Readable.from([JSON.stringify(body)]), {
    method: 'POST', url: route.path, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:31337', origin: 'http://localhost:31337', 'content-type': 'application/json' },
  })
  const response = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn(), destroyed: false })
  await route.handler(request as unknown as IncomingMessage, response as unknown as ServerResponse,
    trusted ? { principal: { kind: 'owner' } } as never : undefined)
  const value = response.end.mock.calls[0]?.[0]
  return { status: response.writeHead.mock.calls[0]?.[0], body: typeof value === 'string' ? JSON.parse(value) : value }
}

async function withTask(check: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skill-opportunities-'))
  try {
    const fixture = await setup(root)
    try { await check(fixture) } finally { await fixture.store.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
}

async function setup(root: string) {
  let now = 100
  let task = { ...createTask({ title: 'Reconcile a worksheet', description: '', prompt: originalPrompt }, 1, 'task'), prompt: originalPrompt }
  let count = 0
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
  async function vote(executionId: string, decision: RunFeedbackDecision) {
    const key = { taskId: task.id, executionId }
    const previous = await store.runFeedback(key, owner)
    if (previous.status !== 'ok') throw new Error('Execution is missing a review receipt')
    ++now
    expect(await store.runFeedback(key, owner, { ...previous.receipt, decision })).toMatchObject({ status: 'ok' })
  }
  async function run(workspace: string, digest: string | undefined, decision: RunFeedbackDecision = 'accepted') {
    const started = startExecution(task, ++now, `execution-${++count}`)
    Object.assign(started.execution, { sessionId: `session-${count}`, workspaceId: workspace, promptDigest: digest, turnBoundary: { seq: count * 4 } })
    task = settleExecution(started.task, started.execution.id, 'succeeded', ++now, undefined)
    await store.save([task])
    await vote(started.execution.id, decision)
    return started.execution.id
  }
  async function stats() {
    const result = await store.taskReviewStats(owner, undefined, true)
    if (result.status !== 'ok') throw new Error('Review stats unavailable')
    return result.stats
  }
  async function changeMode(mode: 'active' | 'paused' | 'off') {
    expect(await store.taskReviewStats(owner, { mode, revision: (await stats()).revision })).toMatchObject({ status: 'ok' })
  }
  async function editPrompt(prompt: string) {
    task = { ...task, prompt, updatedAt: ++now }
    await store.save([task])
  }
  async function saveCandidate(name: string, baseVersion: number, sourceProof?: string) {
    const prefix = `---\nname: '${name}'\ndescription: 'Reconcile totals'\n---\n\n`
    const manifest = prefix + 'Compare against the approved total.\n'
    const result = await store.skillCandidates(owner, { kind: 'save', taskId: task.id, revision: 1, baseVersion,
      name, description: 'Reconcile totals', manifest, bodyOffset: prefix.length, reason: 'Save the repeatable checks',
      ...(sourceProof === undefined ? {} : { sourceProof }) })
    return { result, digest: createHash('sha256').update(manifest).digest('hex') }
  }
  async function candidate(name: string, baseVersion: number) {
    const { result, digest } = await saveCandidate(name, baseVersion)
    expect(result)
      .toEqual({ status: 'saved', version: baseVersion + 1 })
    return digest
  }
  try {
    await changeMode('active')
    return { store, run, vote, stats, changeMode, editPrompt, candidate, saveCandidate, setTime: (at: number) => { now = at } }
  } catch (error) { await store.close(); throw error }
}

it('offers a follow-up only for the most recent answer and counts actual feedback changes', async () => {
  await withTask(async ({ run, vote, stats, changeMode, store }) => {
    const id = await run('original', promptDigest, 'needs-work')
    expect((await stats()).followUpTasks).toEqual(['task'])
    expect((await stats()).followUpRuns).toEqual([{ taskId: 'task', eventId: id }])
    expect(await store.taskReviewStats(owner)).not.toHaveProperty('stats.followUpTasks')
    await changeMode('paused')
    expect((await stats()).followUpTasks).toBeUndefined()
    expect((await stats()).followUpRuns).toBeUndefined()
    await changeMode('active')
    await vote(id, 'accepted')
    expect((await stats()).followUpTasks).toBeUndefined()
    expect((await stats()).reassessed).toBe(1)
    await vote(id, 'needs-work')
    expect((await stats()).reassessed).toBeUndefined()
    await run('original', promptDigest)
    expect((await stats()).followUpTasks).toBeUndefined()
  })
})

it('only suggests schedules for active verified reviews and withdraws them after revocation or correction', async () => {
  await withTask(async ({ setTime, run, vote, stats, changeMode, store }) => {
    for (const day of [2, 3, 4]) {
      setTime(new Date(2026, 10, day, 9, day).getTime())
      await run('original', promptDigest)
    }
    const expected = [{ taskId: 'task', hour: 9, minute: 3, cadence: 'weekdays', weekday: 1, days: 3 }]
    expect((await stats()).rhythms).toEqual(expected)
    expect(await store.taskReviewStats(() => 'other', undefined, true)).toMatchObject({ stats: { accepted: 0 } })
    await changeMode('paused')
    expect((await stats()).rhythms).toBeUndefined()
    await changeMode('active')
    expect((await stats()).rhythms).toEqual(expected)
    await vote('execution-2', 'needs-work')
    expect((await stats()).rhythms).toBeUndefined()
    await changeMode('off')
    expect((await stats()).rhythms).toBeUndefined()
  })
})

it('suggests a private draft from distinct accepted executions of the current prompt in one workspace', async () => {
  await withTask(async ({ run, vote, stats, changeMode, editPrompt, store }) => {
    await run('workspace-a', undefined)
    await run('workspace-b', promptDigest)
    await run('workspace-a', promptDigest)
    expect((await stats()).repeatedTasks).toEqual([{ taskId: 'task', accepted: 3 }])
    await run('workspace-a', promptDigest)
    const current = await stats()
    expect(current.repeatedTasks).toEqual([{ taskId: 'task', accepted: 4, skillOpportunity: { accepted: 2 } }])
    for (const privateValue of [promptDigest, originalPrompt, 'workspace-a', 'execution-4', 'session-4']) {
      expect(JSON.stringify(current)).not.toContain(privateValue)
    }
    expect(await store.taskReviewStats(() => 'other-owner')).toEqual({ status: 'ok', stats: { mode: 'off', revision: 0, accepted: 0, needsWork: 0 } })
    await editPrompt(originalPrompt.trim())
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    await editPrompt(originalPrompt)
    const latest = await run('workspace-a', promptDigest, 'needs-work')
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    await vote(latest, 'accepted')
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toEqual({ accepted: 3 })
    await changeMode('paused')
    expect((await stats()).repeatedTasks).toEqual([{ taskId: 'task', accepted: 5 }])
    await changeMode('off')
    expect((await stats()).repeatedTasks).toBeUndefined()
  })
})

it('recommends only the latest matching candidate when it has new execution evidence', async () => {
  await withTask(async ({ run, vote, stats, candidate }) => {
    const first = await run('workspace-a', promptDigest)
    await run('workspace-a', promptDigest)
    const digest = await candidate('reconcile-totals', 0)
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    await vote(first, 'needs-work')
    await vote(first, 'accepted')
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    const newExecution = await run('workspace-a', promptDigest)
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toEqual({ accepted: 3, candidate: { name: 'reconcile-totals', version: 1, digest } })
    await vote(newExecution, null)
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    await vote(newExecution, 'accepted')
    await candidate('reconcile-totals', 1)
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
    await candidate('different-procedure', 0)
    await run('workspace-a', promptDigest)
    expect((await stats()).repeatedTasks?.[0]?.skillOpportunity).toBeUndefined()
  })
})

it('discloses the suggested candidate only when the trusted owner asks for opportunities', async () => {
  await withTask(async ({ run, store, candidate }) => {
    await run('workspace-a', promptDigest)
    await run('workspace-a', promptDigest)
    const digest = await candidate('reconcile-totals', 0)
    await run('workspace-a', promptDigest)
    const route = makeTaskBoardTaskReviewRoute(store, owner)
    async function request(url: string, admitted: boolean) {
      const input = { url, method: 'GET', headers: { host: 'localhost:31337' }, socket: { remoteAddress: '127.0.0.1' } }
      let responseBody = ''
      const response = { writeHead: (status: number) => expect(status).toBe(200), end: (body: string) => { responseBody = body } }
      await route.handler(input as IncomingMessage, response as unknown as ServerResponse,
        admitted ? { principal: { kind: 'owner' } } as never : undefined)
      return JSON.parse(responseBody)
    }
    for (const [path, admitted] of [[TASK_REVIEW_STATS_PATH, true], [TASK_REVIEW_OPPORTUNITIES_PATH, false]] as const) {
      expect((await request(path, admitted)).repeatedTasks).toEqual([{ taskId: 'task', accepted: 3 }])
    }
    expect((await request(TASK_REVIEW_OPPORTUNITIES_PATH, true)).repeatedTasks).toEqual([{ taskId: 'task', accepted: 3,
      skillOpportunity: { accepted: 3, candidate: { name: 'reconcile-totals', version: 1, digest } } }])
  })
})

it('binds a generated candidate to two exact execution boundaries and rejects a changed acceptance snapshot', async () => {
  await withTask(async ({ run, vote, store, saveCandidate }) => {
    await run('workspace-b', promptDigest)
    await run('workspace-a', promptDigest)
    expect(await store.skillDistillationEvidence(owner, 'task', 1)).toBeUndefined()
    const recent = await run('workspace-a', promptDigest)
    const source = await store.skillDistillationEvidence(owner, 'task', 1)
    expect(source?.runs).toEqual([
      expect.objectContaining({ requestId: 'execution-2', sessionId: 'session-2', workspaceId: 'workspace-a', afterSeq: 8, promptDigest }),
      expect.objectContaining({ requestId: 'execution-3', sessionId: 'session-3', workspaceId: 'workspace-a', afterSeq: 12, promptDigest }),
    ])
    expect(source?.proof).toMatch(/^[a-f0-9]{64}$/u)
    expect(await store.skillDistillationEvidence(() => 'other-owner', 'task', 1)).toBeUndefined()
    const archive = vi.fn(() => new Uint8Array([1, 2]))
    const archiveRoute = makeTaskBoardSkillDraftRoute(store, owner, () => archive)
    const draft = { taskId: 'task', revision: 1, name: 'reconcile-totals', description: 'Check totals', body: 'Reconcile the approved total',
      baseVersion: 0, sourceProof: source!.proof }
    expect(await post(archiveRoute, draft, false)).toMatchObject({ status: 403 })
    expect(await post(archiveRoute, draft)).toMatchObject({ status: 200 })
    expect(archive).toHaveBeenCalledTimes(1)
    await vote(recent, 'needs-work')
    expect(await post(archiveRoute, draft)).toMatchObject({ status: 409 })
    expect(archive).toHaveBeenCalledTimes(1)
    expect((await saveCandidate('reconcile-totals', 0, source!.proof)).result).toEqual({ status: 'review-changed' })
    await vote(recent, 'accepted')
    const corrected = await store.skillDistillationEvidence(owner, 'task', 1)
    expect(corrected?.proof).not.toBe(source?.proof)
    expect((await saveCandidate('reconcile-totals', 0, corrected!.proof)).result).toEqual({ status: 'saved', version: 1 })
    expect((await saveCandidate('reconcile-totals', 0, corrected!.proof)).result).toEqual({ status: 'saved', version: 1 })
    const saved = await store.skillCandidates(owner, { kind: 'read', name: 'reconcile-totals', version: 1 })
    expect(saved).toMatchObject({ status: 'detail', candidate: { sourceCount: 2, sources: [
      { executionId: 'execution-2' }, { executionId: 'execution-3' },
    ] } })
  })
})

it('reads only explicitly approved exact tool sources and rechecks authorization after reading', async () => {
  await withTask(async ({ run, vote, store, candidate }) => {
    await run('workspace-a', promptDigest)
    const latest = await run('workspace-a', promptDigest)
    const step = [{ kind: 'calendar-timed', recovered: false }] as const
    let permitted = false
    let revoke = false
    const reader = { read: vi.fn(async ({ requestId }: { requestId: string }) => {
      if (revoke && requestId === latest) await vote(latest, null)
      return step
    }) }
    const route = makeTaskBoardSkillDistillationRoute(store, owner, () => reader, () => permitted, () => ({
      format: draft => ({ path: `${draft.name}/SKILL.md`, text: draft.body, description: draft.description, bodyOffset: 0 }),
      pack: () => new Uint8Array(),
    }))
    const body = { taskId: 'task', revision: 1, locale: 'en', approved: true }
    expect(await post(route, body, false)).toMatchObject({ status: 403 })
    expect(await post(route, { ...body, approved: false })).toMatchObject({ status: 400 })
    expect(await post(route, body)).toMatchObject({ status: 409 })
    expect(reader.read).not.toHaveBeenCalled()
    permitted = true
    const result = await post(route, body)
    expect(result).toMatchObject({ status: 200, body: { sources: 2, draft: { baseVersion: 0 } } })
    expect(result.body.draft.body).toContain('explicit UTC offset')
    expect(JSON.stringify(result.body)).not.toMatch(/workspace-a|execution-|session-|private totals/u)
    expect(reader.read.mock.calls.map(([source]) => source.requestId)).toEqual(['execution-1', latest])
    expect(await store.skillCandidates(owner, { kind: 'list', offset: 0 })).toMatchObject({ status: 'page', page: { versions: [] } })
    await candidate('reconcile-totals', 0)
    await run('workspace-a', promptDigest)
    const revision = await post(route, body)
    expect(revision).toMatchObject({ status: 200, body: { draft: { name: 'reconcile-totals', baseVersion: 1 } } })
    expect(revision.body.draft.body).toMatch(/^Compare against the approved total\.\n\n/u)
    revoke = true
    expect(await post(route, body)).toEqual({ status: 409, body: { code: 'task-review-changed' } })
  })
})
