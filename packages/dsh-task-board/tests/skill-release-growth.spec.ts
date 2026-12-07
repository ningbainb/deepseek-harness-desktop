import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { evaluationCallCount, evaluationTrial, type SkillEvaluationPlan } from '../src/core/skill-evaluation.ts'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import type { SkillReleaseAction, SkillTrialUseEvidence } from '../src/core/skill-releases.ts'
import { createTask, settleExecution, startExecution, type TaskRecord } from '../src/core/tasks.ts'
import { makeTaskBoardSkillReleaseRoute } from '../src/host/skill-release-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import type { WebRoute } from '../src/host/v3-routes.ts'

const owner = 'local-owner'
const day = 86_400_000
const provider = 'local-test-provider'
const model = 'test-model'
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex')
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function get(route: WebRoute, query = '?growth=1', options: { peer?: 'paired' | 'anonymous'; origin?: string } = {}) {
  const input = { url: route.path + query, method: 'GET', socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:44112', origin: options.origin ?? 'http://127.0.0.1:44112' } } as IncomingMessage
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = { writeHead, end } as unknown as ServerResponse
  const peer = options.peer === 'anonymous' ? undefined
    : { principal: { kind: options.peer === 'paired' ? 'paired' : 'owner' } } as Parameters<WebRoute['handler']>[2]
  await route.handler(input, response, peer)
  return { status: writeHead.mock.calls[0]?.[0], headers: writeHead.mock.calls[0]?.[1], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skill-growth-'))
  let now = 100 * day
  let principal = owner
  const reviewOwner = () => principal
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
  let db: DatabaseSync | undefined
  cleanups.push(async () => { db?.close(); await store.close(); await rm(root, { recursive: true, force: true }) })
  await store.load()
  const database = db = new DatabaseSync(join(root, 'tasks-v3.sqlite'))
  const insertCandidate = db.prepare('INSERT INTO task_skill_candidates_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const insertEvaluation = db.prepare("INSERT INTO task_skill_evaluations_v1 VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, NULL)")
  const route = makeTaskBoardSkillReleaseRoute(store, reviewOwner, () => true, () => {})
  function saveCandidate(name: string, version: number) {
    const description = "Owner's private skill description"
    const header = "---\nname: '" + name + "'\ndescription: 'Owner''s private skill description'\n---\n\n"
    const manifest = header + 'Private instructions for version ' + version + '\n'
    const digest = digestOf(manifest)
    insertCandidate.run(principal, name, version, 'private-task', now, description, 'Reviewed examples', manifest, header.length, digest)
    return { name, version, digest }
  }
  async function transition(action: SkillReleaseAction, target: ReturnType<typeof saveCandidate>, expectedRevision: number, trackUsage?: true) {
    const result = await store.skillReleases(reviewOwner, { kind: 'transition', input: {
      action, id: action + '-' + expectedRevision, ...target, expectedRevision, approved: true, ...(trackUsage && { trackUsage }),
    } })
    expect(result).toMatchObject({ kind: 'transitioned' })
  }
  const cases = [
    { input: digestOf('First example'), expected: digestOf('First output') },
    { input: digestOf('Second example'), expected: digestOf('Second output') },
  ]
  async function enableBaseline(name: string) {
    const target = saveCandidate(name, 1)
    const plan = { caseDigests: [cases[0]], repetitions: 1, candidateDigest: target.digest, baselineVersion: 0, baselineDigest: null }
    const samples = ['baseline', 'candidate'].map(variant => ({ variant, controlsDigest: digestOf('controls'), outcome: 'stop', matched: true }))
    insertEvaluation.run(principal, 'manual-' + name, name, 1, now, now + day, JSON.stringify(plan), JSON.stringify(samples))
    await transition('enable', target, 0)
    return target
  }
  async function startTrial(name: string) {
    const baseline = await enableBaseline(name)
    const target = saveCandidate(name, 2)
    const evaluationId = 'approved-' + name
    const plan: SkillEvaluationPlan = { name, version: 2, candidateDigest: target.digest, baselineVersion: 1, baselineDigest: baseline.digest,
      provider, model, repetitions: 2, caseDigests: cases, maxOutputTokens: 384, automaticTrial: { expectedRevision: 1 },
      holdout: { baselineVersion: 1, baselineDigest: baseline.digest, frozenAfterVersion: 1, frozenAt: now, caseCount: cases.length } }
    const samples = Array.from({ length: evaluationCallCount(cases.length, plan.repetitions) }, (_, ordinal) => {
      const trial = evaluationTrial(plan, ordinal)
      const matched = trial.variant === 'candidate'
      return { ...trial, matched, outcome: 'stop', controlsDigest: digestOf('controls'), durationMs: 10,
        outputDigest: matched ? cases[trial.caseIndex]!.expected : digestOf('Different output'),
        usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 } }
    })
    insertEvaluation.run(principal, evaluationId, name, 2, now, now + day, JSON.stringify(plan), JSON.stringify(samples))
    expect(await store.skillReleases(reviewOwner, { kind: 'auto-start', evaluationId })).toMatchObject({ kind: 'transitioned' })
    return { baseline, target: { ...target, revision: 2 } }
  }
  const tasks: TaskRecord[] = []
  async function taskRuns(target: ReturnType<typeof saveCandidate> & { revision: number }, count: number) {
    const taskId = 'task-' + target.name + '-' + tasks.length
    let task = createTask({ title: 'Check the report', description: '', prompt: 'Private work' }, now, taskId)
    for (let index = 0; index < count; ++index) {
      const running = startExecution(task, now + 10, taskId + '-execution-' + index)
      running.execution.sessionId = taskId + '-session'
      task = settleExecution(running.task, running.execution.id, 'succeeded', now + 25, undefined)
      now += 30
    }
    tasks.push(task)
    await store.save(tasks)
    return task.executions.map(execution => {
      const key = { taskId, executionId: execution.id }
      return {
        observe(overrides: Partial<SkillTrialUseEvidence> = {}) {
          return store.skillReleases(reviewOwner, { kind: 'observe', sessionId: execution.sessionId!, evidence: {
            id: 'observe-' + execution.id, references: [target], inputIds: ['input-' + execution.id], inputRequestIds: [execution.id],
            startedAt: execution.startedAt + 1, finishedAt: execution.finishedAt! - 1, outcome: 'completed', provider, model, ...overrides,
          } })
        },
        async review(decision: RunFeedbackDecision) {
          const result = await store.runFeedback(key, reviewOwner)
          if (result.status !== 'ok') throw new Error('Test review source is unavailable')
          const updated = await store.runFeedback(key, reviewOwner, { ...result.receipt, decision })
          expect(updated).toMatchObject({ status: 'ok' })
          return updated
        },
      }
    })
  }
  async function degrade(name: string, pause = false) {
    const { target } = await startTrial(name)
    const [first, second] = await taskRuns(target, 2)
    await first!.observe()
    await second!.observe()
    await first!.review('needs-work')
    if (pause) database.prepare('UPDATE task_skill_candidates_v1 SET body_offset = 0 WHERE principal_id = ? AND name = ? AND version = 1')
      .run(principal, name)
    expect(await second!.review('needs-work')).toMatchObject({ skillReleaseChanged: true })
    return { name, fromVersion: 2, toVersion: pause ? null : 1, occurredAt: now }
  }
  return { db: database, route, enableBaseline, saveCandidate, startTrial, taskRuns, degrade, transition,
    switchOwner: (value: string) => { principal = value }, advance: (ms: number) => { now += ms } }
}

it('serves the exact owner-only growth query while retaining the release detail route', async () => {
  const test = await fixture()
  await test.enableBaseline('owner-skill')
  expect(await get(test.route, '?growth=1', { peer: 'anonymous' })).toMatchObject({ status: 403 })
  expect(await get(test.route, '?growth=1', { peer: 'paired' })).toMatchObject({ status: 403 })
  expect(await get(test.route, '?growth=1', { origin: 'https://example.test' })).toMatchObject({ status: 403 })
  for (const query of ['?growth=0', '?growth=1&growth=1', '?growth=1&name=owner-skill&version=1']) {
    expect(await get(test.route, query)).toMatchObject({ status: 400 })
  }
  expect(await get(test.route, '?name=owner-skill&version=1')).toMatchObject({ status: 200, body: { state: { revision: 1 } } })
  const body = { current: [{ name: 'owner-skill', version: 1, status: 'trial' }], recovery: [] }
  expect(await get(test.route)).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
  expect((await get(test.route)).body).toEqual(body)
  test.switchOwner('other-owner')
  expect((await get(test.route)).body).toEqual({ current: [], recovery: [] })
  await test.enableBaseline('other-skill')
  expect((await get(test.route)).body).toEqual({ current: [{ name: 'other-skill', version: 1, status: 'trial' }], recovery: [] })
  test.switchOwner(owner)
  expect((await get(test.route)).body).toEqual(body)
})

it('returns the four newest verified active versions after skipping drafts, disabled versions and corrupt manifests', async () => {
  const test = await fixture()
  for (const name of ['old-active', 'fourth-active', 'third-active', 'second-active', 'newest-active', 'wrong-hash', 'wrong-shape']) {
    test.advance(1)
    await test.enableBaseline(name)
  }
  const disabled = await test.enableBaseline('disabled-skill')
  await test.transition('disable', disabled, 1)
  test.saveCandidate('never-activated', 1)
  test.saveCandidate('newest-active', 2)
  test.db.prepare("UPDATE task_skill_candidates_v1 SET manifest = 'tampered' WHERE name = 'wrong-hash'").run()
  test.db.prepare("UPDATE task_skill_candidates_v1 SET body_offset = 0 WHERE name = 'wrong-shape'").run()
  expect((await get(test.route)).body).toEqual({
    current: ['newest-active', 'second-active', 'third-active', 'fourth-active'].map(name => ({ name, version: 1, status: 'trial' })),
    recovery: [],
  })
  test.advance(-7)
  expect((await get(test.route)).body.current[0]).toEqual({ name: 'newest-active', version: 1, status: 'trial' })
})

it('derives stability and counts only from attributable reviews of the exact active automatic revision', async () => {
  const test = await fixture()
  const { target } = await test.startTrial('report-skill')
  const [first, second, ambiguous, wrongModel, wrongProvider] = await test.taskRuns(target, 5)
  const current = { name: 'report-skill', version: 2 }
  expect((await get(test.route)).body).toEqual({ current: [{ ...current, status: 'trial', accepted: 0, needsWork: 0 }], recovery: [] })
  await first!.observe()
  await first!.review('accepted')
  await ambiguous!.observe({ inputIds: ['input-a', 'input-b'] })
  await ambiguous!.review('accepted')
  await wrongModel!.observe({ model: 'different-model' })
  await wrongModel!.review('accepted')
  await wrongProvider!.observe({ provider: 'different-provider' })
  await wrongProvider!.review('accepted')
  expect((await get(test.route)).body).toEqual({ current: [{ ...current, status: 'trial', accepted: 1, needsWork: 0 }], recovery: [] })
  await second!.review('accepted')
  await second!.observe()
  expect((await get(test.route)).body).toEqual({ current: [{ ...current, status: 'stable', accepted: 2, needsWork: 0 }], recovery: [] })
  await second!.review('needs-work')
  expect((await get(test.route)).body).toEqual({ current: [{ ...current, status: 'trial', accepted: 1, needsWork: 1 }], recovery: [] })
  await test.transition('disable', target, 2)
  await test.transition('restore', target, 3, true)
  expect((await get(test.route)).body).toEqual({ current: [{ ...current, status: 'trial' }], recovery: [] })
})

it('keeps automatic rollback and pause distinct from active versions and drops expired or other-owner events', async () => {
  const test = await fixture()
  await test.degrade('expired-recovery')
  test.advance(30 * day + 1)
  const fourth = await test.degrade('fourth-recovery')
  const third = await test.degrade('third-recovery', true)
  const second = await test.degrade('second-recovery')
  const newest = await test.degrade('newest-recovery', true)
  test.switchOwner('other-owner')
  const hidden = await test.degrade('other-recovery')
  expect((await get(test.route)).body).toEqual({ current: [{ name: 'other-recovery', version: 1, status: 'trial' }], recovery: [hidden] })
  test.switchOwner(owner)
  expect((await get(test.route)).body).toEqual({
    current: ['second-recovery', 'fourth-recovery', 'expired-recovery'].map(name => ({ name, version: 1, status: 'trial' })),
    recovery: [newest, second, third],
  })
  test.advance(30 * day - (hidden.occurredAt - fourth.occurredAt))
  expect((await get(test.route)).body.recovery).toEqual([newest, second, third])
  test.advance(2 * day)
  expect((await get(test.route)).body.recovery).toEqual([])
})

it('does not mistake a rewritten fallback or unlinked recovery marker for verified release history', async () => {
  const test = await fixture()
  const recovery = await test.degrade('rollback-skill')
  const fallback = test.db.prepare("SELECT manifest FROM task_skill_candidates_v1 WHERE name = 'rollback-skill' AND version = 1").get()!
  const altered = fallback.manifest + 'Rewritten private instructions\n'
  test.db.prepare("UPDATE task_skill_candidates_v1 SET manifest = ?, digest = ? WHERE name = 'rollback-skill' AND version = 1")
    .run(altered, digestOf(altered))
  expect((await get(test.route)).body).toEqual({ current: [], recovery: [recovery] })
  test.db.prepare("UPDATE task_skill_release_events_v1 SET evaluation_id = 'different-evaluation' WHERE name = 'rollback-skill' AND revision = 3")
    .run()
  expect((await get(test.route)).body).toEqual({ current: [], recovery: [] })
})
