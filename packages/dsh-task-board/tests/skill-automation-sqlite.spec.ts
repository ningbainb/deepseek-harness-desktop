import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it } from 'vitest'
import type { RunFeedbackDecision } from '../src/core/run-feedback.ts'
import type { SkillAutomationCommand, SkillAutomationJob } from '../src/core/skill-automation.ts'
import type { SkillDistillationReply } from '../src/core/skill-distillation.ts'
import { createTask, settleExecution, startExecution, taskExecutionPrompt, type TaskRecord } from '../src/core/tasks.ts'
import { openPrivateSqlite } from '../src/host/private-sqlite.ts'
import { resolveRunFeedbackSource } from '../src/host/run-feedback-source.ts'
import { openRunFeedbackSqlite } from '../src/host/run-feedback-sqlite.ts'
import { openSkillAutomationSqlite } from '../src/host/skill-automation-sqlite.ts'
import { openSkillCandidatesSqlite } from '../src/host/skill-candidates-sqlite.ts'
import { openSkillOpportunitiesSqlite, type ReadSkillDistillation } from '../src/host/skill-opportunities-sqlite.ts'

const owner = 'local-owner'
const otherOwner = 'other-owner'
const start = Date.UTC(2026, 10, 1)
const day = 86_400_000
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-skill-automation-'))
  const path = join(root, 'ledger.sqlite')
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  let now = start
  const tasks = new Map<string, TaskRecord>()
  let executionNumber = 0

  function connect() {
    const db = openPrivateSqlite(path)
    cleanups.push(() => db.close())
    db.exec(`CREATE TABLE IF NOT EXISTS ledger_rows (
      kind TEXT NOT NULL, row_key TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (kind, row_key)
    ) WITHOUT ROWID, STRICT`)
    const feedback = openRunFeedbackSqlite(db)
    const candidates = openSkillCandidatesSqlite(db, feedback.review)
    const findOpportunity = openSkillOpportunitiesSqlite(db)
    const evidence: ReadSkillDistillation = (principal, taskId, revision, at) =>
      feedback.review.distillation(principal, taskId, revision, at, findOpportunity)
    const mode = (mode: 'active' | 'paused' | 'off', principal = owner) => {
      const previous = feedback.review.resolve(principal, now)
      if (previous.status !== 'ok') throw new Error('Review settings unavailable')
      const result = feedback.review.resolve(principal, now, { mode, revision: previous.stats.revision })
      expect(result).toMatchObject({ status: 'ok', stats: { mode } })
    }
    return { db, feedback, candidates, evidence, mode }
  }

  const current = connect()
  const write = current.db.prepare("INSERT OR REPLACE INTO ledger_rows VALUES ('tasks', ?, 0, ?)")
  function vote(taskId: string, executionId: string, decision: RunFeedbackDecision, principal = owner) {
    const task = tasks.get(taskId)
    const source = resolveRunFeedbackSource(task === undefined ? [] : [task], { taskId, executionId })
    if (!source) throw new Error('Test execution is missing')
    const previous = current.feedback.resolve(source, principal, undefined, now)
    if (previous.status !== 'ok') throw new Error('Test receipt is missing')
    expect(current.feedback.resolve(source, principal, { ...previous.receipt, decision }, ++now))
      .toMatchObject({ status: 'ok', receipt: { decision } })
  }
  function run(taskId: string, decision: RunFeedbackDecision = 'accepted', workspaceId = 'workspace') {
    const task = tasks.get(taskId) ?? createTask({ title: 'Reconcile a worksheet', description: '', prompt: 'Check totals' }, now, taskId)
    const executionId = `execution-${++executionNumber}`
    const started = startExecution(task, ++now, executionId)
    const promptDigest = createHash('sha256').update(taskExecutionPrompt(task)).digest('hex')
    Object.assign(started.execution, { workspaceId, promptDigest, sessionId: `session-${executionNumber}`, turnBoundary: { seq: 2 } })
    const finished = settleExecution(started.task, executionId, 'succeeded', ++now, undefined)
    tasks.set(taskId, finished)
    write.run(JSON.stringify([taskId, 0]), JSON.stringify(finished))
    vote(taskId, executionId, decision)
    return executionId
  }
  const pair = (taskId: string) => [run(taskId), run(taskId)] as const
  function automation(host = current) {
    const command = openSkillAutomationSqlite(host.db, host.evidence)
    return (input: SkillAutomationCommand, principal = owner) => command(principal, now, input)
  }
  const apply = automation()
  const enable = () => {
    current.mode('active')
    expect(apply({ kind: 'settings', enabled: true, revision: 0, locale: 'en' }))
      .toMatchObject({ kind: 'state', state: { enabled: true, revision: 1 } })
  }
  const claim = (leaseId: string, command = apply) => {
    const result = command({ kind: 'claim', leaseId })
    expect(result.kind).toBe('job')
    if (result.kind !== 'job') throw new Error('Test job was not claimed')
    return result.job
  }
  const save = (job: SkillAutomationJob) => {
    const reply = draft(job)
    const { name, baseVersion, description, body, sourceProof } = reply.draft
    const header = `---\nname: '${name}'\ndescription: '${description}'\n---\n\n`
    return current.candidates(owner, now, { kind: 'save', taskId: job.taskId, revision: job.reviewRevision,
      baseVersion, name, description, manifest: `${header}${body} (edited)\n`, bodyOffset: header.length,
      reason: 'Save reviewed procedure', sourceProof }, current.evidence)
  }
  return { path, connect, mode: current.mode, apply, enable, run, pair, vote, automation, claim, save,
    setTime(at: number) { now = at }, get now() { return now } }
}

function draft(job: SkillAutomationJob): SkillDistillationReply {
  return { sources: 2, draft: { name: 'reconcile-totals', description: 'Verify totals',
    body: 'Compare the approved private totals.', baseVersion: 0, sourceProof: job.sourceProof } }
}

it('requires an active local review and a separate owner-scoped, default-off authorization', () => {
  const { apply, mode, pair } = fixture()
  const enable = { kind: 'settings', enabled: true, revision: 0, locale: 'en' } as const
  expect(apply({ kind: 'state' })).toEqual({ kind: 'state', state: { enabled: false, revision: 0, locale: 'zh', drafts: [] } })
  expect(apply(enable)).toEqual({ kind: 'unavailable' })
  mode('active')
  pair('reviewed-task')
  expect(apply({ kind: 'due' })).toEqual({ kind: 'idle' })
  mode('paused')
  expect(apply(enable)).toEqual({ kind: 'unavailable' })
  mode('active')
  expect(apply(enable)).toEqual({ kind: 'state', state: { enabled: true, revision: 1, locale: 'en', drafts: [] } })
  expect(apply(enable)).toEqual({ kind: 'conflict', state: { enabled: true, revision: 1, locale: 'en', drafts: [] } })
  expect(apply({ ...enable, revision: 1 })).toMatchObject({ kind: 'state', state: { revision: 1 } })
  expect(apply({ kind: 'state' }, otherOwner)).toMatchObject({ kind: 'state', state: { enabled: false, revision: 0 } })
  expect(apply({ kind: 'due' })).toEqual({ kind: 'due' })
})

it('enforces one lease across database instances, recovers expiration, and counts two attempts per UTC day', () => {
  const { enable, pair, apply, automation, connect, claim, setTime } = fixture()
  enable()
  pair('reviewed-task')
  const other = automation(connect())
  const first = claim('lease-one')
  expect(first).toMatchObject({ taskId: 'reviewed-task', locale: 'en', reviewRevision: 1 })
  expect(other({ kind: 'validate', leaseId: 'lease-one' })).toEqual({ kind: 'job', job: first })
  expect(other({ kind: 'claim', leaseId: 'lease-two' })).toEqual({ kind: 'idle' })
  setTime(start + 60 * 60_000)
  expect(other({ kind: 'validate', leaseId: 'lease-one' })).toEqual({ kind: 'idle' })
  expect(other({ kind: 'claim', leaseId: 'lease-one' })).toEqual({ kind: 'idle' })
  const second = claim('lease-two', other)
  expect(second.sourceProof).toBe(first.sourceProof)
  expect(apply({ kind: 'finish', leaseId: 'lease-one', outcome: 'ready', draft: draft(first) })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'validate', leaseId: 'lease-two' })).toEqual({ kind: 'job', job: second })
  expect(other({ kind: 'finish', leaseId: 'lease-two', outcome: 'defer' })).toEqual({ kind: 'finished' })
  setTime(start + day - 1)
  expect(other({ kind: 'claim', leaseId: 'lease-three' })).toEqual({ kind: 'idle' })
  setTime(start + day)
  expect(claim('lease-three', other).sourceProof).toBe(first.sourceProof)
})

it('claims exactly once when separate SQLite workers contend for the same receipt pair', async () => {
  const source = fixture()
  source.enable()
  source.pair('reviewed-task')
  const barrier = new Int32Array(new SharedArrayBuffer(4))
  const dir = new URL('../src/host/', import.meta.url).href
  const workers = ['lease-one', 'lease-two'].map(leaseId => new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    async function claim() {
      const { dir, path, owner, now, barrier, leaseId } = workerData
      const [{ openPrivateSqlite }, { openRunFeedbackSqlite }, { openSkillOpportunitiesSqlite }, { openSkillAutomationSqlite }] =
        await Promise.all(['private-sqlite', 'run-feedback-sqlite', 'skill-opportunities-sqlite', 'skill-automation-sqlite']
          .map(name => import(dir + name + '.ts')))
      const db = openPrivateSqlite(path)
      try {
        const { review } = openRunFeedbackSqlite(db)
        const findOpportunity = openSkillOpportunitiesSqlite(db)
        const apply = openSkillAutomationSqlite(db, (...args) => review.distillation(...args, findOpportunity))
        parentPort.postMessage('ready')
        if (Atomics.wait(barrier, 0, 0, 3000) === 'timed-out') throw new Error('Claim barrier timed out')
        parentPort.postMessage(apply(owner, now, { kind: 'claim', leaseId }).kind)
      } finally { db.close() }
    }
    claim().catch(error => setImmediate(() => { throw error }))
  `, { eval: true, execArgv: [], workerData: { dir, path: source.path, owner, now: source.now, barrier, leaseId } }))
  try {
    let ready = 0
    const outcomes = await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
      worker.on('error', reject)
      worker.on('message', message => {
        if (message !== 'ready') return resolve(message)
        if (++ready === workers.length) {
          Atomics.store(barrier, 0, 1)
          Atomics.notify(barrier, 0)
        }
      })
    })))
    expect(outcomes).toEqual(expect.arrayContaining(['job', 'idle']))
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
})

it('persists temporary deferral without retrying immediately or discarding the current proof', () => {
  const { enable, pair, apply, claim, automation, connect, setTime } = fixture()
  enable()
  pair('reviewed-task')
  const job = claim('lease-one')
  expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'defer' })).toEqual({ kind: 'finished' })
  const other = automation(connect())
  expect(other({ kind: 'due' })).toEqual({ kind: 'idle' })
  expect(other({ kind: 'claim', leaseId: 'lease-two' })).toEqual({ kind: 'idle' })
  setTime(start + 60 * 60_000)
  expect(other({ kind: 'due' })).toEqual({ kind: 'due' })
  expect(claim('lease-two', other).sourceProof).toBe(job.sourceProof)
})

it('keeps a private draft across disable and pause, and gives the owner the current proof for ordinary candidate save', () => {
  const { enable, pair, apply, claim, mode, save } = fixture()
  enable()
  pair('reviewed-task')
  const job = claim('lease-one')
  const reply = draft(job)
  expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: reply })).toEqual({ kind: 'finished' })
  const expected = { taskId: job.taskId, sourceProof: job.sourceProof, name: reply.draft.name, baseVersion: 0 }
  const key = { taskId: job.taskId, sourceProof: job.sourceProof }
  const visible = apply({ kind: 'state' })
  expect(visible).toMatchObject({ kind: 'state', state: { drafts: [expected] } })
  expect(JSON.stringify(visible)).not.toMatch(/private totals|session-|execution-|workspace/u)
  expect(apply({ kind: 'preview', ...key }, otherOwner)).toEqual({ kind: 'unavailable' })
  expect(apply({ kind: 'dismiss', ...key }, otherOwner)).toEqual({ kind: 'unavailable' })
  expect(apply({ kind: 'settings', enabled: false, revision: 1, locale: 'en' }))
    .toMatchObject({ kind: 'state', state: { enabled: false, revision: 2, drafts: [expected] } })
  expect(apply({ kind: 'preview', ...key })).toEqual({ kind: 'preview', reviewRevision: 1, reply })
  mode('paused')
  expect(apply({ kind: 'preview', ...key })).toEqual({ kind: 'unavailable' })
  mode('active')
  expect(apply({ kind: 'preview', ...key })).toEqual({ kind: 'unavailable' })
  const resumed = apply({ kind: 'state' })
  expect(resumed).toMatchObject({ kind: 'state', state: { enabled: false, drafts: [{ taskId: job.taskId, name: reply.draft.name }] } })
  if (resumed.kind !== 'state' || resumed.state.drafts.length !== 1) throw new Error('Draft was not preserved')
  const sourceProof = resumed.state.drafts[0]!.sourceProof
  expect(sourceProof).not.toBe(job.sourceProof)
  const preview = apply({ kind: 'preview', ...key, sourceProof })
  expect(preview).toEqual({ kind: 'preview', reply: { ...reply, draft: { ...reply.draft, sourceProof } }, reviewRevision: 3 })
  expect(save({ ...job, sourceProof, reviewRevision: 3 })).toEqual({ status: 'saved', version: 1 })
  expect(apply({ kind: 'preview', ...key, sourceProof })).toEqual({ kind: 'unavailable' })
  expect(apply({ kind: 'state' })).toMatchObject({ kind: 'state', state: { drafts: [] } })
})

it('revokes authorization and clears pending work when an older review writer turns review off', () => {
  const { enable, pair, apply, claim, connect } = fixture()
  enable()
  pair('reviewed-task')
  const done = claim('lease-one')
  expect(apply({ kind: 'finish', leaseId: done.leaseId, outcome: 'ready', draft: draft(done) })).toEqual({ kind: 'finished' })
  pair('second-task')
  const working = claim('lease-two')
  const legacy = connect()
  legacy.mode('off')
  expect(apply({ kind: 'state' })).toMatchObject({ kind: 'state', state: { enabled: false, revision: 2, drafts: [] } })
  expect(apply({ kind: 'validate', leaseId: working.leaseId })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'finish', leaseId: working.leaseId, outcome: 'ready', draft: draft(working) })).toEqual({ kind: 'idle' })
  legacy.mode('active')
  pair('third-task')
  expect(apply({ kind: 'due' })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'settings', enabled: true, revision: 2, locale: 'en' })).toMatchObject({ kind: 'state' })
  expect(apply({ kind: 'due' })).toEqual({ kind: 'idle' })
})

it.each(['settings', 'review mode', 'acceptance', 'candidate'] as const)('fences stale lease writes when %s changes', change => {
  const { enable, pair, apply, claim, mode, vote, save } = fixture()
  enable()
  const [, last] = pair('reviewed-task')
  const job = claim('lease-one')
  if (change === 'settings') apply({ kind: 'settings', enabled: true, revision: 1, locale: 'zh' })
  if (change === 'review mode') mode('paused')
  if (change === 'acceptance') vote(job.taskId, last, 'needs-work')
  if (change === 'candidate') expect(save(job)).toEqual({ status: 'saved', version: 1 })
  expect(apply({ kind: 'validate', leaseId: job.leaseId })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: draft(job) })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'state' })).toMatchObject({ kind: 'state', state: { drafts: [] } })
  if (change === 'settings' || change === 'review mode') {
    if (change === 'review mode') mode('active')
    expect(apply({ kind: 'due' })).toEqual({ kind: 'due' })
    const replacement = claim('lease-two')
    expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'skipped' })).toEqual({ kind: 'idle' })
    expect(apply({ kind: 'validate', leaseId: replacement.leaseId })).toEqual({ kind: 'job', job: replacement })
  }
})

it('reconsiders a task when the owner withdraws a newer conflicting receipt', () => {
  const { enable, pair, run, apply, vote, claim } = fixture()
  enable()
  pair('reviewed-task')
  const conflicting = run('reviewed-task', 'needs-work')
  expect(apply({ kind: 'claim', leaseId: 'lease-one' })).toEqual({ kind: 'idle' })
  vote('reviewed-task', conflicting, null)
  expect(apply({ kind: 'due' })).toEqual({ kind: 'due' })
  expect(claim('lease-two').taskId).toBe('reviewed-task')
})

it('persists terminal skip and dismissal for the same pair across hosts and days', () => {
  const { enable, pair, apply, claim, automation, connect, run, setTime } = fixture()
  enable()
  pair('reviewed-task')
  const skipped = claim('lease-one')
  expect(apply({ kind: 'finish', leaseId: skipped.leaseId, outcome: 'skipped' })).toEqual({ kind: 'finished' })
  const other = automation(connect())
  setTime(start + day)
  expect(other({ kind: 'due' })).toEqual({ kind: 'idle' })
  run('reviewed-task')
  const job = claim('lease-two', other)
  expect(job.sourceProof).not.toBe(skipped.sourceProof)
  expect(other({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: draft(job) })).toEqual({ kind: 'finished' })
  const dismiss = { kind: 'dismiss', taskId: job.taskId, sourceProof: job.sourceProof } as const
  expect(apply(dismiss)).toEqual({ kind: 'finished' })
  expect(other(dismiss)).toEqual({ kind: 'finished' })
  setTime(start + 2 * day)
  expect(other({ kind: 'preview', taskId: job.taskId, sourceProof: job.sourceProof })).toEqual({ kind: 'unavailable' })
  expect(other({ kind: 'claim', leaseId: 'lease-three' })).toEqual({ kind: 'idle' })
})

it('hides pending drafts as soon as one of the exact accepted receipts leaves the 30-day window', () => {
  const { enable, run, setTime, claim, apply } = fixture()
  enable()
  run('reviewed-task')
  setTime(start + day)
  run('reviewed-task')
  const job = claim('lease-one')
  expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: draft(job) })).toEqual({ kind: 'finished' })
  setTime(start + 30 * day + 4)
  expect(apply({ kind: 'state' })).toMatchObject({ kind: 'state', state: { drafts: [] } })
  expect(apply({ kind: 'preview', taskId: job.taskId, sourceProof: job.sourceProof })).toEqual({ kind: 'unavailable' })
  expect(apply({ kind: 'dismiss', taskId: job.taskId, sourceProof: job.sourceProof })).toEqual({ kind: 'unavailable' })
})

it('limits pending drafts and makes room when evidence for an existing draft changes', () => {
  const { enable, pair, setTime, claim, apply, vote } = fixture()
  enable()
  let replacedRun = ''
  for (let i = 0; i < 8; i++) {
    setTime(start + i * day)
    const [, last] = pair(`reviewed-task-${i}`)
    if (i === 0) replacedRun = last
    const job = claim(`lease-${i}`)
    expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: draft(job) })).toEqual({ kind: 'finished' })
  }
  pair('extra-task')
  expect(apply({ kind: 'due' })).toEqual({ kind: 'idle' })
  expect(apply({ kind: 'claim', leaseId: 'extra-lease' })).toEqual({ kind: 'idle' })
  vote('reviewed-task-0', replacedRun, 'needs-work')
  const job = claim('extra-lease')
  expect(job.taskId).toBe('extra-task')
  expect(apply({ kind: 'finish', leaseId: job.leaseId, outcome: 'ready', draft: draft(job) })).toEqual({ kind: 'finished' })
  const current = apply({ kind: 'state' })
  if (current.kind !== 'state') throw new Error('Automation state unavailable')
  expect(current.state.drafts).toHaveLength(8)
  expect(current.state.drafts.map(draft => draft.taskId)).not.toContain('reviewed-task-0')
})

it('reaps old attempt records and keeps the daily budget safe on a large clock rollback', () => {
  const { enable, pair, setTime, claim, apply, connect } = fixture()
  enable()
  pair('first-task')
  const first = claim('lease-one')
  expect(apply({ kind: 'finish', leaseId: first.leaseId, outcome: 'skipped' })).toEqual({ kind: 'finished' })
  setTime(start + 35 * day)
  pair('recent-task')
  const recent = claim('lease-two')
  expect(apply({ kind: 'finish', leaseId: recent.leaseId, outcome: 'skipped' })).toEqual({ kind: 'finished' })
  const attempts = connect().db.prepare('SELECT lease_id FROM task_skill_automation_attempts_v1').all()
  expect(attempts).toEqual([{ lease_id: 'lease-two' }])
  setTime(start + day)
  pair('clock-rollback-task')
  expect(apply({ kind: 'claim', leaseId: 'lease-three' })).toEqual({ kind: 'idle' })
})
