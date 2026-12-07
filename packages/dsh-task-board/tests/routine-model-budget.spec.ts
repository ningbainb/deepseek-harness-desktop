import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { SkillEvaluationPlan } from '../src/core/skill-evaluation.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const owner = () => 'local-owner'
const otherOwner = () => 'other-owner'
const day = 86_400_000
const digest = 'a'.repeat(64)
const plan: SkillEvaluationPlan = {
  name: 'check-totals', version: 1, candidateDigest: digest, baselineVersion: 0, baselineDigest: null,
  provider: 'provider', model: 'configured-model', repetitions: 1, maxOutputTokens: 384,
  caseDigests: [{ input: digest, expected: digest }, { input: 'b'.repeat(64), expected: digest }],
}
const listing = { kind: 'list', name: plan.name, version: plan.version, offset: 0 } as const

function scheduledRequest(id: string) {
  return { kind: 'admit', request: { id, executionKey: `scheduled-${id}`, sessionId: `session-${id}`,
    provider: plan.provider, model: plan.model } } as const
}

async function fixture(run: (options: {
  store: HostTaskStoreV3
  reopen: () => HostTaskStoreV3
  dbPath: string
  advance: (ms: number) => void
}) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-routine-model-budget-'))
  let now = 100
  const stores: HostTaskStoreV3[] = []
  const reopen = () => {
    const store = new HostTaskStoreV3({ path: join(folder, 'tasks-v3.json'), storage: 'sqlite', now: () => now })
    stores.push(store)
    return store
  }
  try {
    await run({ store: reopen(), reopen, dbPath: join(folder, 'tasks-v3.sqlite'), advance: ms => { now += ms } })
  } finally {
    await Promise.all(stores.map(store => store.close()))
    await rm(folder, { recursive: true, force: true })
  }
}

test('shares the last available request with an active paired evaluation across Host stores', async () => {
  await fixture(async ({ store, reopen, dbPath, advance }) => {
    await store.skillEvaluations(owner, listing)
    const legacy = new DatabaseSync(dbPath)
    try {
      legacy.prepare(`INSERT INTO task_skill_candidates_v1 VALUES (?, ?, 1, 'task', 1, '', '', '', 0, ?)`).run(owner(), plan.name, digest)
      // A legacy comparison recorded only observations and its in-flight ordinal.
      legacy.prepare(`INSERT INTO task_skill_evaluations_v1 VALUES (?, 'legacy', ?, 1, 90, 200, 'interrupted', ?, ?, 1)`)
        .run(owner(), plan.name, JSON.stringify(plan), JSON.stringify([
          { caseIndex: 0, repetition: 0, variant: 'baseline', matched: true, outcome: 'stop', durationMs: 1 },
        ]))
    } finally { legacy.close() }

    for (let index = 0; index < 41; index++) {
      expect(await store.routineModelBudget(owner, scheduledRequest(`routine-${index}`))).toBe('admitted')
    }
    const other = reopen()
    const batch = { kind: 'begin', id: 'paired-evaluation', plan } as const
    expect(await other.skillEvaluations(owner, batch)).toMatchObject({ kind: 'created' })
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { limit: 48, remaining: 1, windowMs: day } })

    const admissions = await Promise.all([
      store.routineModelBudget(owner, scheduledRequest('contender-one')),
      other.routineModelBudget(owner, scheduledRequest('contender-two')),
    ])
    expect(admissions.sort()).toEqual(['admitted', 'exhausted'])
    expect(await other.skillEvaluations(owner, { kind: 'dispatch', id: batch.id, ordinal: 0 })).toEqual({ kind: 'admitted' })
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 0 } })

    await other.skillEvaluations(owner, { kind: 'interrupt', id: batch.id })
    expect(await store.skillEvaluations(owner, { ...batch, id: 'new-evaluation' })).toEqual({
      kind: 'budget-exhausted', budget: { limit: 48, remaining: 3, windowMs: day, requested: 4 },
    })
    for (let index = 0; index < 3; index++) {
      expect(await store.routineModelBudget(owner, scheduledRequest(`released-${index}`))).toBe('admitted')
    }

    advance(day)
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 46 } })
    const later = { ...batch, id: 'after-window' }
    expect(await other.skillEvaluations(owner, later)).toMatchObject({ kind: 'created' })
    advance(-1)
    expect(await other.skillEvaluations(owner, { kind: 'dispatch', id: later.id, ordinal: 0 })).toMatchObject({
      kind: 'report', report: { status: 'interrupted', observations: [] },
    })
    advance(101)
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 48 } })
  })
})

test('retains scoped routine attempts and accepts exact late usage without renewing their allowance', async () => {
  await fixture(async ({ store, reopen, dbPath, advance }) => {
    const unresolved = scheduledRequest('unresolved')
    const cancelled = scheduledRequest('cancelled')
    expect(await store.routineModelBudget(owner, unresolved)).toBe('admitted')
    expect(await store.routineModelBudget(owner, cancelled)).toBe('admitted')
    await store.routineModelBudget(owner, { kind: 'settle', result: { id: cancelled.request.id, outcome: 'cancelled' } })
    await store.close()

    const restarted = reopen()
    advance(500)
    expect(await restarted.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 46 } })
    expect(await restarted.routineModelBudget(owner, unresolved)).toBe('unavailable')
    expect(await restarted.routineModelBudget(otherOwner, cancelled)).toBe('admitted')
    await restarted.routineModelBudget(otherOwner, {
      kind: 'settle', result: { id: cancelled.request.id, outcome: 'failed', usage: { inputTokens: 2, outputTokens: 0 } },
    })
    const usage = { inputTokens: 7, outputTokens: 3, totalTokens: 15, cacheReadTokens: 5, cacheWriteTokens: 0, reasoningTokens: 1 }
    const receipt = { ...usage, text: 'Private response', price: 123 }
    await restarted.routineModelBudget(owner, { kind: 'settle', result: { id: cancelled.request.id, outcome: 'cancelled', usage: receipt } })
    await restarted.routineModelBudget(owner, {
      kind: 'settle', result: { id: cancelled.request.id, outcome: 'completed', usage: { inputTokens: 99, outputTokens: 1 } },
    })
    expect(await restarted.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 46 } })
    expect(await restarted.skillEvaluations(otherOwner, listing)).toMatchObject({ budget: { remaining: 47 } })

    const persisted = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const rows = persisted.prepare(`SELECT principal_id, id, execution_key, session_id, provider, model, admitted_at, settled_at, outcome, usage
        FROM task_routine_model_requests_v1 ORDER BY principal_id, id`).all()
      const receipts = rows.map(({ usage, ...fields }) => ({ ...fields, usage: typeof usage === 'string' ? JSON.parse(usage) : usage }))
      expect(receipts).toEqual([
        { principal_id: 'local-owner', id: 'cancelled', execution_key: 'scheduled-cancelled', session_id: 'session-cancelled',
          provider: 'provider', model: 'configured-model', admitted_at: 100, settled_at: 100, outcome: 'cancelled', usage },
        { principal_id: 'local-owner', id: 'unresolved', execution_key: 'scheduled-unresolved', session_id: 'session-unresolved',
          provider: 'provider', model: 'configured-model', admitted_at: 100, settled_at: null, outcome: null, usage: null },
        { principal_id: 'other-owner', id: 'cancelled', execution_key: 'scheduled-cancelled', session_id: 'session-cancelled',
          provider: 'provider', model: 'configured-model', admitted_at: 600, settled_at: 600, outcome: 'failed',
          usage: { inputTokens: 2, outputTokens: 0 } },
      ])
    } finally { persisted.close() }

    advance(day - 501)
    expect(await restarted.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 46 } })
    advance(1)
    expect(await restarted.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 48 } })
    expect(await restarted.routineModelBudget(owner, cancelled)).toBe('unavailable')
  })
})

test('does not authorize a request when the owner becomes unavailable during ledger admission', async () => {
  await fixture(async ({ store }) => {
    const command = scheduledRequest('scoped')
    let checks = 0
    expect(await store.routineModelBudget(() => ++checks <= 2 ? owner() : undefined, command)).toBe('unavailable')
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 47 } })
    expect(await store.routineModelBudget(owner, command)).toBe('unavailable')
    expect(await store.routineModelBudget(() => undefined, scheduledRequest('no-owner'))).toBe('unavailable')
    expect(await store.skillEvaluations(owner, listing)).toMatchObject({ budget: { remaining: 47 } })
    await store.close()
    expect(await store.routineModelBudget(owner, scheduledRequest('closed-store'))).toBe('unavailable')
  })
})
