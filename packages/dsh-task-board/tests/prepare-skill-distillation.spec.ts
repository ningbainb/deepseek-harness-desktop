import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { prepareSkillDistillation, type SkillDistillationSource } from '../src/host/prepare-skill-distillation.ts'
import type { SkillDraftArtifacts } from '../src/host/run-feedback-route.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const principal = 'local-owner'
const owner = () => principal
const steps = [{ kind: 'zip', recovered: false }] as const
const formatDraft: SkillDraftArtifacts['format'] = draft => ({
  path: `${draft.name}/SKILL.md`, text: draft.body, description: draft.description, bodyOffset: 0,
})

async function withAcceptedRuns(check: (fixture: Awaited<ReturnType<typeof seed>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-prepare-skill-distillation-'))
  let now = 100
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
  const prompt = 'Archive private project files.'
  const promptDigest = createHash('sha256').update(prompt).digest('hex')
  let task = createTask({ title: 'Archive files', description: '', prompt }, 1, 'archive')

  async function seed() {
    const stats = await store.taskReviewStats(owner)
    if (stats.status !== 'ok') throw new Error('Review stats unavailable')
    expect(await store.taskReviewStats(owner, { mode: 'active', revision: stats.stats.revision })).toMatchObject({ status: 'ok' })
    for (const sequence of [1, 2]) {
      const started = startExecution(task, ++now, `run-${sequence}`)
      Object.assign(started.execution, { sessionId: `session-${sequence}`, workspaceId: 'workspace-a', promptDigest, turnBoundary: { seq: sequence * 4 } })
      task = settleExecution(started.task, started.execution.id, 'succeeded', ++now, undefined)
      await store.save([task])
      const key = { taskId: task.id, executionId: started.execution.id }
      const feedback = await store.runFeedback(key, owner)
      if (feedback.status !== 'ok') throw new Error('Execution is missing a review receipt')
      expect(await store.runFeedback(key, owner, { ...feedback.receipt, decision: 'accepted' })).toMatchObject({ status: 'ok' })
    }
    const evidence = await store.skillDistillationEvidence(owner, task.id, 1)
    if (evidence === undefined) throw new Error('Two accepted runs should produce distillation evidence')
    const latestKey = { taskId: task.id, executionId: 'run-2' }
    const latest = await store.runFeedback(latestKey, owner)
    if (latest.status !== 'ok') throw new Error('Execution is missing a review receipt')
    const { receipt } = latest

    async function revokeLatestReview() {
      ++now
      expect(await store.runFeedback(latestKey, owner, { ...receipt, decision: null })).toMatchObject({ status: 'ok' })
    }

    const source = { read: vi.fn<SkillDistillationSource['read']>(async () => steps) }
    const artifacts = {
      format: vi.fn(formatDraft),
      pack: () => new Uint8Array(),
    }
    return { store, source, artifacts, revokeLatestReview, input: {
      owner, principal, taskId: task.id, revision: 1, locale: 'en' as const, expectedProof: evidence.proof,
      resolveSource: () => source, canReadRun: () => true, resolveArtifacts: () => artifacts,
      signal: new AbortController().signal,
    } }
  }

  try { await check(await seed()) }
  finally {
    try { await store.close() }
    finally { await rm(root, { recursive: true, force: true }) }
  }
}

it('prepares a draft for the supplied proof without saving a candidate', async () => {
  await withAcceptedRuns(async ({ store, source, artifacts, input }) => {
    const result = await prepareSkillDistillation(store, input)
    expect(result).toMatchObject({
      kind: 'ready',
      runs: [{ requestId: 'run-1' }, { requestId: 'run-2' }],
      reply: { sources: 2, draft: {
        baseVersion: 0, sourceProof: input.expectedProof, body: expect.stringContaining('operation` set to `zip`'),
      } },
    })
    expect(source.read.mock.calls.map(([run, signal]) => [run.requestId, signal])).toEqual([
      ['run-1', input.signal], ['run-2', input.signal],
    ])
    expect(artifacts.format).toHaveBeenCalledOnce()
    expect(await store.skillCandidates(owner, { kind: 'list', offset: 0 })).toMatchObject({ status: 'page', page: { versions: [] } })
  })
})

it('rejects an outdated job proof before resolving private execution sources', async () => {
  await withAcceptedRuns(async ({ store, source, input }) => {
    const resolveSource = vi.fn(() => source)
    expect(await prepareSkillDistillation(store, { ...input, expectedProof: 'a'.repeat(64), resolveSource })).toEqual({ kind: 'changed' })
    expect(resolveSource).not.toHaveBeenCalled()
  })
})

it('stops before reading executions when the scheduler gate closes', async () => {
  await withAcceptedRuns(async ({ store, source, input }) => {
    const canContinue = async () => {
      await Promise.resolve()
      return false
    }
    expect(await prepareSkillDistillation(store, { ...input, canContinue })).toEqual({ kind: 'changed' })
    expect(source.read).not.toHaveBeenCalled()
  })
})

it('discards a draft if an accepted review changes while an execution is being read', async () => {
  await withAcceptedRuns(async ({ store, source, artifacts, input, revokeLatestReview }) => {
    source.read.mockImplementation(async run => {
      if (run.requestId === 'run-2') await revokeLatestReview()
      return steps
    })
    expect(await prepareSkillDistillation(store, input)).toEqual({ kind: 'changed' })
    expect(artifacts.format).not.toHaveBeenCalled()
  })
})

it('discards a draft if a selected execution becomes inaccessible during source reads', async () => {
  await withAcceptedRuns(async ({ store, source, artifacts, input }) => {
    let allowed = true
    source.read.mockImplementation(async run => {
      await Promise.resolve()
      if (run.requestId === 'run-2') allowed = false
      return steps
    })
    expect(await prepareSkillDistillation(store, { ...input,
      canReadRun: (_principal, run) => run.requestId !== 'run-2' || allowed,
    })).toEqual({ kind: 'changed' })
    expect(artifacts.format).not.toHaveBeenCalled()
  })
})

it('discards the result if an artifact check loses the current owner', async () => {
  await withAcceptedRuns(async ({ store, artifacts, input }) => {
    let current: string | undefined = principal
    artifacts.format.mockImplementation(draft => {
      current = undefined
      return formatDraft(draft)
    })
    expect(await prepareSkillDistillation(store, { ...input, owner: () => current })).toEqual({ kind: 'changed' })
  })
})

it('checks the proof again after the serializer validates the draft', async () => {
  await withAcceptedRuns(async ({ store, artifacts, input, revokeLatestReview }) => {
    let revocation: Promise<void> | undefined
    artifacts.format.mockImplementation(draft => {
      revocation = revokeLatestReview()
      return formatDraft(draft)
    })
    const result = await prepareSkillDistillation(store, input)
    await revocation
    expect(result).toEqual({ kind: 'changed' })
  })
})

it('returns unavailable when cancellation interrupts an execution read', async () => {
  await withAcceptedRuns(async ({ store, source, artifacts, input }) => {
    const controller = new AbortController()
    source.read.mockImplementation(async run => {
      await Promise.resolve()
      if (run.requestId === 'run-2') controller.abort()
      return steps
    })
    expect(await prepareSkillDistillation(store, { ...input, signal: controller.signal })).toEqual({ kind: 'unavailable' })
    expect(controller.signal.aborted).toBe(true)
    expect(artifacts.format).not.toHaveBeenCalled()
  })
})
