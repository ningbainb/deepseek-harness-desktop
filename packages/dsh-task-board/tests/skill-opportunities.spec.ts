import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { TASK_REVIEW_OPPORTUNITIES_PATH, TASK_REVIEW_STATS_PATH } from '../src/core/task-review-stats.ts'
import { makeTaskBoardTaskReviewRoute } from '../src/host/run-feedback-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const originalPrompt = '  Reconcile these private totals.  '
const promptDigest = createHash('sha256').update(originalPrompt).digest('hex')
const owner = () => 'local-owner'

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
    Object.assign(started.execution, { sessionId: `session-${count}`, workspaceId: workspace, promptDigest: digest })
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
  async function candidate(name: string, baseVersion: number) {
    const prefix = `---\nname: '${name}'\ndescription: 'Reconcile totals'\n---\n\n`
    const manifest = prefix + 'Compare against the approved total.\n'
    expect(await store.skillCandidates(owner, { kind: 'save', taskId: task.id, revision: 1, baseVersion,
      name, description: 'Reconcile totals', manifest, bodyOffset: prefix.length, reason: 'Save the repeatable checks' }))
      .toEqual({ status: 'saved', version: baseVersion + 1 })
    return createHash('sha256').update(manifest).digest('hex')
  }
  try {
    await changeMode('active')
    return { store, run, vote, stats, changeMode, editPrompt, candidate }
  } catch (error) { await store.close(); throw error }
}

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
