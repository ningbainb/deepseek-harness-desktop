import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { checkDelivery, checkLocalDelivery, deliveryChanges, reviewPlan, suggestCriteria, unfenceJson } from '../src/core/delivery.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { BACKGROUND_MODEL_BUDGET_WINDOW_MS, BACKGROUND_MODEL_REQUEST_LIMIT, type RoutineModelBudget } from '../src/core/task-scheduler-contract.ts'
import { readDeliveryEvidence, type DeliveryHistory } from '../src/host/delivery-evidence.ts'
import { reviewDelivery } from '../src/host/delivery-review.ts'
import { makeDeliveryRoute } from '../src/host/delivery-route.ts'
import type { SkillEvaluationCall, SkillEvaluationModel } from '../src/host/skill-evaluation-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import type { WebRoute } from '../src/host/v3-routes.ts'

const prompt = 'Add 2 and 3. Return JSON only'
const answer = '{"sum":4}'
const revision = '{"sum":5}'
const evidence = { prompt, answer, errors: 0, tools: 0, proof: 'unused' }
const input = { id: 'request-1', provider: 'provider', model: 'model', locale: 'en' as const,
  repair: true, json: true, terms: 'sum', approved: true }
const source = {
  taskId: 'task', executionId: 'run', sessionId: 'session', workspaceId: 'workspace', sourceVersion: 'version',
  startedAt: 5, finishedAt: 100, afterSeq: -1, promptDigest: createHash('sha256').update(prompt).digest('hex'),
}
const finding = (verdict: string, quote = 'sum') => JSON.stringify({ verdict, note: 'Check addition', quote })

function trace() {
  const user = { kind: 'user', rpcId: source.executionId, principal: undefined as unknown }
  const final = { turn: 1, step: 2, interrupted: false, message: { content: [{ type: 'text', text: answer }] } }
  const log = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: user, content: [{ type: 'text', text: prompt }] } },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'private draft' }] } } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { isError: true, content: ['private error'] } } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'step/start', data: { turn: 1, step: 2 } },
    { type: 'assistant/message', data: final },
    { type: 'step/end', data: { turn: 1, step: 2 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'assistant/message', data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'private later answer' }] } } },
  ].map((event, seq) => ({ ...event, seq, time: seq + 6 }))
  const session = { id: source.sessionId, isSeeded: false }
  const history: DeliveryHistory = { readEvent: async () => ({ session, events: log as never, inheritedEventCount: 0 }) }
  return { log, session, user, history, final }
}

it('reads only the completed execution and rejects stale, remote, partial and forked records', async () => {
  const { log, session, user, history, final } = trace()
  const read = (patch = {}) => readDeliveryEvidence(history, { ...source, ...patch }, () => true, new AbortController().signal)
  expect(await read()).toEqual({ prompt, answer, errors: 1, tools: 1, proof: expect.stringMatching(/^[0-9a-f]{64}$/u) })
  for (const patch of [{ promptDigest: 'bad' }, { executionId: 'other' }, { afterSeq: 1 }, { finishedAt: 13 }]) {
    expect(await read(patch)).toBeUndefined()
  }
  user.principal = { kind: 'peer' }
  expect(await read()).toBeUndefined()
  user.principal = undefined
  final.interrupted = true
  expect(await read()).toBeUndefined()
  final.interrupted = false
  session.isSeeded = true
  expect(await read()).toBeUndefined()
  session.isSeeded = false
  log[5]!.seq = 100
  expect(await read()).toBeUndefined()
})

it('deduplicates checks and removes only exact whole JSON fences without rounding large numbers', () => {
  expect(suggestCriteria('仅输出纯 JSON').json).toBe(true)
  expect(suggestCriteria(prompt).json).toBe(true)
  expect(suggestCriteria('Explain JSON').json).toBe(false)
  const original = '{"id":900719925474099312345}'
  const fenced = '\x60\x60\x60json\n' + original + '\n\x60\x60\x60'
  expect(unfenceJson(fenced)).toBe(original)
  expect(unfenceJson('Header\n' + fenced)).toBeUndefined()
  expect(checkDelivery(fenced, { json: true, terms: 'id\nsum\nsum' })).toEqual({ invalidJson: true, missing: ['sum'], passed: false })
  expect(reviewPlan({ ...evidence, prompt: '1. first\n2. first\n3. first' })).toEqual(['coverage'])
  expect(reviewPlan({ ...evidence, answer: '10 + 20 = 30' })).toEqual(['coverage', 'consistency'])
})

it('checks literal own top-level JSON fields locally without treating nested values or prototype names as keys', () => {
  const rules = { json: true, terms: '' }
  const text = '{"id":0,"a.b":false,"title":null,"meta":{"name":"missing"}}'
  expect(checkLocalDelivery(text, rules, 'id\na.b\ntitle')).toMatchObject({ passed: true })
  expect(checkLocalDelivery(text, rules, 'name\r\nname\nID\nmissing\nconstructor\n__proto__')).toMatchObject({
    missingKeys: ['name', 'ID', 'missing', 'constructor', '__proto__'], passed: false,
  })
  expect(checkLocalDelivery('{"__proto__":1}', rules, '__proto__').passed).toBe(true)
  for (const value of ['[]', 'null', '2']) {
    expect(checkLocalDelivery(value, rules, 'id')).toMatchObject({ needsObject: true, passed: false })
    expect(checkLocalDelivery(value, rules, '').passed).toBe(true)
  }
  expect(checkLocalDelivery('broken', rules, 'id')).toMatchObject({ invalidJson: true, missingKeys: [] })
  expect(checkLocalDelivery('broken', { json: false, terms: '' }, 'id').passed).toBe(true)
})

it('compares line numbers against the original and bounds the matrix and visible rows for large changes', () => {
  expect(deliveryChanges('a\r\nb\r\nc\r\nd', 'a\nB\nc\nd\ne').changes).toEqual([
    { kind: 'removed', line: 2, text: 'b' },
    { kind: 'added', line: 2, text: 'B' },
    { kind: 'added', line: 5, text: 'e' },
  ])
  expect(deliveryChanges('same\r\n', 'same\n').changes).toEqual([])
  const diff = deliveryChanges('A\n'.repeat(4000), 'B\n'.repeat(4000))
  expect(diff).toMatchObject({ block: true, removed: 4000, added: 4000, omitted: 7904 })
  expect(diff.changes).toHaveLength(96)
  expect(diff.changes.at(-1)?.kind).toBe('added')
})

function engine(responses: string[]) {
  const sent: { prompt: string; skill?: string }[] = []
  const complete: SkillEvaluationCall = async ({ canDispatch, prompt, skill }) => {
    if (!await canDispatch?.()) return { outcome: 'cancelled' }
    sent.push({ prompt, skill })
    return { outcome: 'stop', text: responses.shift(), usage: { inputTokens: 2, cacheReadTokens: 3, outputTokens: 4 } }
  }
  const prepare = vi.fn(async () => ({ invalidated: new AbortController().signal, complete }))
  const runtime: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['model'], prepare }
  return { sent, prepare, runtime }
}

it.each([
  ['pass', [finding('pass')], true, 'pass', 1],
  ['uncertain', [finding('uncertain')], true, 'manual', 1],
  ['invented quote', [finding('pass', 'not in the reply')], true, 'incomplete', 1],
  ['requirement without an answer excerpt', [finding('pass', 'Return JSON only')], true, 'incomplete', 1],
  ['unsupported revision verdict', [finding('revise'), revision, finding('pass', 'Return JSON only')], true, 'incomplete', 3],
  ['no permission', [finding('revise')], false, 'manual', 1],
  ['malformed repair', [finding('revise'), 'invalid'], true, 'manual', 2],
  ['no progress', [finding('revise'), answer], true, 'manual', 2],
  ['failed recheck', [finding('revise'), revision, finding('revise')], true, 'manual', 3],
] as const)('stops safely for %s', async (_case, responses, repair, status, calls) => {
  const { runtime, sent } = engine([...responses])
  const settle = vi.fn()
  const report = await reviewDelivery(evidence, { ...input, repair }, runtime, { admit: async () => 'admitted', settle },
    source, () => true, new AbortController().signal)
  expect(report).toMatchObject({ status, calls })
  expect(report.revision).toBeUndefined()
  expect(sent).toHaveLength(calls)
  expect(settle).toHaveBeenCalledTimes(calls)
})

it('stops at the shared allowance, never sends a rejected call and avoids disclosing partial edits', async () => {
  const { runtime, sent } = engine([finding('revise'), revision])
  const settle = vi.fn()
  const report = await reviewDelivery(evidence, input, runtime, {
    admit: async () => sent.length ? 'exhausted' : 'admitted', settle,
  }, source, () => true, new AbortController().signal)
  expect(report).toMatchObject({ calls: 1, status: 'budget' })
  expect(sent).toHaveLength(1)
  expect(settle).toHaveBeenCalledTimes(1)
})

it('atomically spends a delivery approval once across roles, budget windows and parallel hosts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-delivery-claim-'))
  let now = Date.now()
  const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
  const first = new HostTaskStoreV3(options)
  const other = new HostTaskStoreV3(options)
  const owner = () => 'desktop-owner'
  const budget = (store: HostTaskStoreV3): RoutineModelBudget => ({
    admit: request => store.routineModelBudget(owner, { kind: 'admit', request }),
    settle: result => store.routineModelBudget(owner, { kind: 'settle', result }),
  })
  const { runtime, sent } = engine([finding('pass'), finding('revise'), finding('revise'), revision, finding('pass')])
  // Simulate a provider whose second reviewer reaches dispatch first.
  const reversed: SkillEvaluationModel = { ...runtime, prepare: async (...args) => {
    const call = await runtime.prepare(...args)
    let delay = true
    const complete: SkillEvaluationCall = async sample => {
      if (delay) { delay = false; await Promise.resolve() }
      return call.complete(sample)
    }
    return { ...call, complete }
  } }
  const run = (store: HostTaskStoreV3, model: SkillEvaluationModel, id = input.id) => reviewDelivery(
    { ...evidence, errors: 1 }, { ...input, id }, model, budget(store), source, () => true, new AbortController().signal)
  try {
    for (let i = 1; i < BACKGROUND_MODEL_REQUEST_LIMIT; i++) {
      await budget(first).admit({ id: 'prior-' + i, provider: 'provider', model: 'model', sessionId: 'old', executionKey: 'old' })
    }
    expect(await run(first, runtime)).toMatchObject({ status: 'budget', calls: 1 })
    now += BACKGROUND_MODEL_BUDGET_WINDOW_MS + 1
    expect(await run(other, reversed)).toMatchObject({ status: 'incomplete', calls: 0 })
    expect(sent).toHaveLength(1)
    const reports = await Promise.all([run(first, runtime, 'fresh'), run(other, reversed, 'fresh')])
    expect(reports.map(report => report.calls).sort()).toEqual([0, 4])
    expect(reports.find(report => report.calls)?.revision).toBe(revision)
    expect(sent).toHaveLength(5)
  } finally {
    await Promise.all([first.close(), other.close()])
    await rm(root, { recursive: true, force: true })
  }
})

it('stops on model invalidation or loss of owner access without dispatching a revision', async () => {
  const cancelled = new AbortController()
  const { runtime, sent } = engine([finding('revise'), revision])
  const settle = vi.fn(async () => cancelled.abort())
  const report = await reviewDelivery(evidence, input, runtime, { admit: async () => 'admitted', settle },
    source, () => true, cancelled.signal)
  expect(report.status).toBe('incomplete')
  expect(sent).toHaveLength(1)
  expect(settle).toHaveBeenCalledOnce()

  const noAccess = await reviewDelivery(evidence, input, runtime, { admit: async () => 'admitted', settle },
    source, () => false, new AbortController().signal)
  expect(noAccess.calls).toBe(0)
  expect(sent).toHaveLength(1)
})

it('accounts for a cancelled admission and never starts a second dispatch for the same role', async () => {
  const cancel = new AbortController()
  const settle = vi.fn()
  const admit = vi.fn(async () => { await Promise.resolve(); cancel.abort(); return 'admitted' as const })
  let attempts: boolean[] = []
  const runtime: SkillEvaluationModel = {
    providers: () => ['provider'], models: async () => ['model'],
    prepare: async () => ({
      invalidated: new AbortController().signal,
      complete: async ({ canDispatch }) => {
        attempts = await Promise.all([canDispatch!(), canDispatch!()])
        return { outcome: 'cancelled' }
      },
    }),
  }
  const report = await reviewDelivery(evidence, input, runtime, { admit, settle }, source, () => true, cancel.signal)
  expect(report).toMatchObject({ status: 'incomplete', calls: 0, findings: [] })
  expect(attempts).toEqual([false, false])
  expect(admit).toHaveBeenCalledOnce()
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: 'delivery:request-1:coverage', outcome: 'cancelled', usage: undefined })
})

async function request(route: WebRoute, sourceVersion: string | null, body?: unknown, owner = true) {
  const input = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    url: route.path + '?taskId=task&' + (sourceVersion === null ? 'forget=1' : 'executionId=run&sourceVersion=' + sourceVersion),
    method: body === undefined ? 'GET' : 'POST',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:41023', origin: 'http://127.0.0.1:41023', 'content-type': 'application/json' },
  }) as unknown as IncomingMessage
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = Object.assign(new EventEmitter(), { writeHead, end, destroyed: false })
  await route.handler(input, response as unknown as ServerResponse, owner ? { principal: { kind: 'owner' } } as never : undefined)
  return { status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
}

it('closes the allowance receipt when the ledger fails after admission and before dispatch', async () => {
  const { history, log } = trace()
  const { runtime, sent } = engine([finding('pass')])
  log.splice(4, 1)
  log.forEach((event, seq) => { event.seq = seq })
  const settle = vi.fn()
  let outage = false
  const route = makeDeliveryRoute({ deliverySource: async () => {
    if (outage) { outage = false; throw new Error('ledger unavailable') }
    return source
  } }, {
    owner: () => 'desktop-owner', canReadRun: () => true, history, model: () => runtime,
    lifetime: new AbortController().signal, budget: () => ({
      admit: async () => { outage = true; return 'admitted' }, settle,
    }),
  })
  const preview = await request(route, source.sourceVersion)
  const review = await request(route, source.sourceVersion, { ...input, proof: preview.body.evidence.proof })
  expect(review.body).toMatchObject({ status: 'incomplete', calls: 0 })
  expect(sent).toEqual([])
  expect(settle).toHaveBeenCalledExactlyOnceWith({ id: 'delivery:request-1:coverage', outcome: 'cancelled' })
})

it('binds the paid team to the previewed run, meters each role once in SQLite and never auto-accepts a repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-delivery-'))
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite' })
  const owner = () => 'desktop-owner'
  const { history } = trace()
  const { runtime, sent, prepare } = engine([finding('revise'), finding('revise'), revision, finding('pass')])
  const allowed = vi.fn(() => true)
  const route = makeDeliveryRoute(store, {
    owner, canReadRun: allowed, history, model: () => runtime, lifetime: new AbortController().signal,
    budget: () => ({
      admit: request => store.routineModelBudget(owner, { kind: 'admit', request }),
      settle: result => store.routineModelBudget(owner, { kind: 'settle', result }),
    }),
  })
  try {
    const running = startExecution(createTask({ title: 'Example', description: '', prompt }, 1, 'task'), 5, source.executionId)
    Object.assign(running.execution, { promptDigest: source.promptDigest, workspaceId: source.workspaceId,
      sessionId: source.sessionId, turnBoundary: { count: 0 } })
    const original = await store.save([settleExecution(running.task, source.executionId, 'succeeded', 100, undefined)])
    const key = { taskId: 'task', executionId: 'run' }
    const { sourceVersion } = (await store.deliverySource(key))!
    expect((await request(route, sourceVersion, undefined, false)).status).toBe(403)
    const preview = await request(route, sourceVersion)
    expect(preview.body.evidence).toMatchObject({ prompt, answer })
    expect(JSON.stringify(preview.body)).not.toContain('private')
    expect((await request(route, null)).status).toBe(404)
    const approved = { ...input, proof: preview.body.evidence.proof }
    const rules = { json: true, terms: 'sum', fields: 'private field' }
    const remember = { proof: approved.proof, checklist: { revision: 0, rules } }
    expect(preview.body.checklist).toEqual({ revision: 0, rules: null })
    expect((await request(route, sourceVersion, { ...remember, approved: true })).status).toBe(400)
    expect((await request(route, sourceVersion, { ...remember, proof: 'stale' })).status).toBe(409)
    expect((await request(route, sourceVersion, remember, false)).status).toBe(403)
    expect((await request(route, sourceVersion, remember)).body.checklist).toEqual({ revision: 1, rules })
    expect((await request(route, sourceVersion, remember)).status).toBe(409)
    expect((await request(route, sourceVersion)).body.checklist).toEqual({ revision: 1, rules })
    const staleRemoval = (await request(route, null)).body
    expect(staleRemoval).toEqual({ forget: expect.stringMatching(/^[0-9a-f]{64}$/u) })
    const live = (await store.deliverySource(key))!
    expect(await store.deliveryChecklist(live, 'another-owner')).toEqual({ revision: 0, rules: null })
    expect(await store.deliveryChecklist({ ...live, workspaceId: 'another-space' }, owner())).toBeUndefined()
    expect(JSON.stringify(await store.load())).not.toContain('private field')
    expect((await request(route, sourceVersion, { ...approved, approved: false })).status).toBe(400)
    expect((await request(route, sourceVersion, { ...approved, proof: 'stale' })).status).toBe(409)
    allowed.mockReturnValue(false)
    expect((await request(route, sourceVersion, approved)).status).toBe(404)
    allowed.mockReturnValue(true)
    expect(prepare).not.toHaveBeenCalled()
    const [result, duplicate] = await Promise.all([
      request(route, sourceVersion, approved),
      request(route, sourceVersion, { ...approved, id: 'other-window' }),
    ])
    expect(duplicate).toMatchObject({ status: 409, body: { code: 'delivery-busy' } })
    expect(result).toMatchObject({ status: 200, body: { status: 'revised', revision, input: 20, output: 16, calls: 4, metered: 4 } })
    expect(prepare).toHaveBeenCalledWith('provider', 'model', 1024, expect.any(AbortSignal))
    expect(sent[0]!.skill).not.toEqual(sent[1]!.skill)
    expect(JSON.parse(sent[2]!.prompt).issues).toEqual(['Check addition'])
    expect(JSON.parse(sent[2]!.prompt).excerpts).toEqual(['sum'])
    expect(sent[3]!.prompt).not.toContain('Check addition')
    expect(JSON.parse(sent[3]!.prompt)).not.toHaveProperty('excerpts')
    expect(JSON.stringify(sent)).not.toContain('private')
    expect((await store.load()).tasks).toEqual(original.tasks)
    expect(await store.runFeedback(key, owner)).toMatchObject({ status: 'ok', receipt: { decision: null } })
    expect((await request(route, sourceVersion, approved)).body.calls).toBe(0)
    expect(sent).toHaveLength(4)
    const forget = { proof: approved.proof, checklist: { revision: 1, rules: null } }
    expect((await request(route, sourceVersion, forget)).body.checklist).toEqual({ revision: 2, rules: null })
    expect((await request(route, sourceVersion, remember)).status).toBe(409)
    await store.save([])
    await store.save(original.tasks)
    const restored = await request(route, sourceVersion)
    expect(restored.body.checklist).toEqual({ revision: 0, rules: null })
    expect((await request(route, sourceVersion, remember)).status).toBe(409)
    expect((await request(route, sourceVersion, { ...remember, proof: restored.body.evidence.proof })).body.checklist).toEqual({ revision: 1, rules })
    expect((await request(route, null, staleRemoval)).status).toBe(409)
    const retry = startExecution(original.tasks[0]!, 110, 'failed-attempt')
    retry.execution.workspaceId = source.workspaceId
    await store.save([settleExecution(retry.task, retry.execution.id, 'failed', 120, 'offline')])
    const reads = vi.spyOn(history, 'readEvent')
    expect((await request(route, null, undefined, false)).status).toBe(403)
    allowed.mockReturnValue(false)
    expect((await request(route, null)).status).toBe(404)
    allowed.mockReturnValue(true)
    const removal = (await request(route, null)).body
    expect(removal).toEqual({ forget: expect.stringMatching(/^[0-9a-f]{64}$/u) })
    expect((await request(route, null, { ...removal, approved: true })).status).toBe(400)
    expect((await request(route, null, removal)).body).toEqual({ forgotten: true })
    expect((await request(route, null)).status).toBe(404)
    expect(reads).not.toHaveBeenCalled()
    expect(sent).toHaveLength(4)
    await store.save(original.tasks)
    expect((await request(route, sourceVersion)).body.checklist).toEqual({ revision: 2, rules: null })
    const db = new DatabaseSync(join(root, 'tasks-v3.sqlite'), { readOnly: true })
    try {
      const rows = db.prepare('SELECT * FROM task_routine_model_requests_v1').all()
      expect(rows).toHaveLength(4)
      expect(rows.every(row => row.outcome === 'completed')).toBe(true)
      expect(JSON.stringify(rows)).not.toContain('Check addition')
    } finally { db.close() }
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true })
  }
})
