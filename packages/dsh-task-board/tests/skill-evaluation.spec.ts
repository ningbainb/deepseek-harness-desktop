import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { SKILL_EVALUATION_LEASE_MS } from '../src/core/skill-evaluation.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { makeTaskBoardSkillEvaluationRoute, type SkillEvaluationModel } from '../src/host/skill-evaluation-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skill-evaluation-'))
  roots.push(root)
  let now = 100
  let principal = 'local-owner'
  const owner = () => principal
  const storeOptions = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
  const store = new HostTaskStoreV3(storeOptions)
  try {
    let task = createTask({ title: 'Reconcile a worksheet', description: '', prompt: 'Original task is private' }, 1, 'task')
    for (let index = 1; index <= 2; ++index) {
      const running = startExecution(task, index * 3, `execution-${index}`)
      running.execution.sessionId = `session-${index}`
      task = settleExecution(running.task, running.execution.id, 'succeeded', index * 3 + 1, undefined)
    }
    await store.save([task])
    await store.taskReviewStats(owner, { mode: 'active', revision: 0 })
    for (const execution of task.executions) {
      const key = { taskId: task.id, executionId: execution.id }
      const result = await store.runFeedback(key, owner)
      if (result.status !== 'ok') throw new Error('missing test run')
      await store.runFeedback(key, owner, { ...result.receipt, decision: 'accepted' })
    }
    const previous = "---\nname: 'check-totals'\ndescription: 'Review totals'\n---\n\n"
    const body = 'Use the exact approved total.'
    await store.skillCandidates(owner, { kind: 'save', taskId: task.id, revision: 1, baseVersion: 0,
      name: 'check-totals', description: 'Review totals', manifest: previous + body + '\n', bodyOffset: previous.length,
      reason: 'Record the verified approach' })
    const result = await store.skillCandidates(owner, { kind: 'read', name: 'check-totals', version: 1 })
    if (result.status !== 'detail') throw new Error('missing test candidate')
    const input = { id: 'user-evaluation-1', name: result.candidate.name, version: 1, digest: result.candidate.digest,
      baselineVersion: 0, provider: 'provider', model: 'configured-model', repetitions: 1, approved: true,
      cases: [{ input: 'Use row A', expected: 'Private reference A' }, { input: 'Use row B', expected: 'Private reference B' }] }
    return { store, storeOptions, input, body, owner, changeOwner: (value: string) => { principal = value }, advance: (ms: number) => { now += ms } }
  } catch (error) { await store.close(); throw error }
}

async function request(route: ReturnType<typeof makeTaskBoardSkillEvaluationRoute>, body?: unknown, options: {
  query?: string; ownerPeer?: boolean; onResponse?: (response: EventEmitter) => void
} = {}) {
  const input = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    url: route.path + (options.query ?? ''), method: body === undefined ? 'GET' : 'POST',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:44112', origin: 'http://127.0.0.1:44112', 'content-type': 'application/json' },
  }) as unknown as IncomingMessage
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = Object.assign(new EventEmitter(), { writeHead, end, destroyed: false })
  options.onResponse?.(response)
  await route.handler(input, response as unknown as ServerResponse, options.ownerPeer === false ? undefined
    : { principal: { kind: 'owner' } } as never)
  return { status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
}

it('freezes both sides of an owner-approved comparison and stores model evidence without including answers in the requests', async () => {
  const { store, storeOptions, input, body, owner, changeOwner } = await fixture()
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>()
    .mockImplementation(async ({ prompt, skill }) => ({ outcome: 'stop', text: !skill ? 'Incorrect'
      : prompt === 'Use row A' ? 'Private reference A' : 'Private reference B', usage: { inputTokens: 5, outputTokens: 3 } }))
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  try {
    expect(await request(route, { ...input, approved: false })).toMatchObject({ status: 400 })
    expect(await request(route, input, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(route, { ...input, digest: '0'.repeat(64) })).toMatchObject({ status: 409 })
    expect(complete).not.toHaveBeenCalled()
    const finished = await request(route, input)
    expect(finished).toMatchObject({ status: 200, body: { report: { status: 'completed', plan: {
      candidateDigest: input.digest, provider: 'provider', model: 'configured-model', caseDigests: [{}, {}],
    }, observations: [
      { variant: 'baseline', matched: false, usage: { inputTokens: 5, outputTokens: 3 } },
      { variant: 'candidate', matched: true }, { variant: 'candidate', matched: true }, { variant: 'baseline', matched: false },
    ] } } })
    expect(complete.mock.calls.map(([sample]) => [sample.prompt, sample.skill])).toEqual([
      ['Use row A', undefined], ['Use row A', body], ['Use row B', body], ['Use row B', undefined],
    ])
    expect(JSON.stringify(complete.mock.calls)).not.toContain('Private reference')
    expect(JSON.stringify(finished)).not.toMatch(/Private reference|Original task is private|Use row [AB]/u)
    expect(await request(route, input)).toEqual(finished)
    expect(await request(route, { ...input, repetitions: 2 })).toMatchObject({ status: 409 })
    expect(complete).toHaveBeenCalledTimes(4)
    changeOwner('different-owner')
    expect(await request(route, undefined, { query: '?name=check-totals&version=1' })).toMatchObject({ status: 200, body: { reports: [] } })
    changeOwner('local-owner')
    await store.close()
    const reopened = new HostTaskStoreV3(storeOptions)
    try {
      expect(await request(makeTaskBoardSkillEvaluationRoute(reopened, owner, () => undefined), undefined,
        { query: '?name=check-totals&version=1' })).toMatchObject({ status: 200, body: { reports: [finished.body.report] } })
    } finally { await reopened.close() }
  } finally { await store.close() }
})

it('admits one evaluation across Host instances and keeps a cancelled attempt without dispatching another', async () => {
  const { store, storeOptions, input, owner } = await fixture()
  const other = new HostTaskStoreV3(storeOptions)
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let response: EventEmitter | undefined
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>().mockImplementation(async ({ signal }) => {
    markEntered()
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    return { outcome: 'cancelled' }
  })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  try {
    const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
    const otherRoute = makeTaskBoardSkillEvaluationRoute(other, owner, () => model)
    const running = request(route, input, { onResponse: value => { response = value } })
    await entered
    expect(await request(otherRoute, { ...input, id: 'a-different-run' })).toMatchObject({ status: 409, body: { code: 'skill-evaluation-busy' } })
    response?.emit('close')
    await running
    expect(await request(otherRoute, undefined, { query: '?name=check-totals&version=1' })).toMatchObject({ status: 200, body: {
      reports: [{ status: 'interrupted', observations: [{ variant: 'baseline', outcome: 'cancelled' }] }],
    } })
    expect(complete).toHaveBeenCalledTimes(1)
  } finally { await Promise.all([store.close(), other.close()]) }
})

it('retains late usage for an expired attempt and keeps its replacement independent', async () => {
  const { store, storeOptions, input, owner, advance } = await fixture()
  const replacement = new HostTaskStoreV3(storeOptions)
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>()
    .mockImplementationOnce(async () => {
      markEntered()
      await waiting
      return { outcome: 'stop', text: 'Late reply', usage: { inputTokens: 9, outputTokens: 2 } }
    })
    .mockResolvedValue({ outcome: 'stop', text: 'Replacement reply', usage: { inputTokens: 5, outputTokens: 1 } })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const running = request(makeTaskBoardSkillEvaluationRoute(store, owner, () => model), input)
  try {
    await entered
    advance(SKILL_EVALUATION_LEASE_MS + 1)
    const route = makeTaskBoardSkillEvaluationRoute(replacement, owner, () => model)
    const query = '?name=check-totals&version=1'
    expect(await request(route, undefined, { query })).toMatchObject({ status: 200, body: { reports: [
      { id: input.id, status: 'interrupted', unsettled: true, observations: [] },
    ] } })
    expect(await request(route, { ...input, id: 'replacement' })).toMatchObject({ status: 200, body: {
      report: { status: 'completed', id: 'replacement', unsettled: false },
    } })
    release()
    expect(await running).toMatchObject({ status: 200, body: { report: { id: input.id, status: 'interrupted', unsettled: false,
      observations: [{ variant: 'baseline', usage: { inputTokens: 9, outputTokens: 2 } }],
    } } })
    expect(await request(route, input)).toEqual(await running)
    expect(complete).toHaveBeenCalledTimes(5)
  } finally {
    release()
    await running.catch(() => {})
    await Promise.all([store.close(), replacement.close()])
  }
})
