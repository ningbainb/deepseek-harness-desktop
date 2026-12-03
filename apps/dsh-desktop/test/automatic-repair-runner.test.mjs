import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { AutomaticRepairRunner } from '../src/automatic-repair-runner.mjs'
import { RepairIncidentStore } from '../src/repair-incident-store.mjs'

const FIXTURE_HOME = resolve('test-fixtures', 'repair-home')
const FIXTURE_PROFILE = join(FIXTURE_HOME, 'profiles', 'desktop')
const FIXTURE_INCIDENTS = resolve('test-fixtures', 'repair-incidents')
const FIXTURE_STAGING = resolve('test-fixtures', 'repair-staging')

function fixture({ modelStatus = 'candidate-ready', verification = { ok: true, status: 'verified' } } = {}) {
  const calls = []
  const writeJobInputs = []
  const incident = { fingerprint: 'a'.repeat(64) }
  const incidentStore = {
    incidentDirectory: () => join(FIXTURE_INCIDENTS, incident.fingerprint),
    async claim(input) { calls.push(['claim', input]); return { claimed: true, incident } },
    async transition(fingerprint, state, detail) { calls.push(['transition', state, detail]) },
    async recordModelAttempt(fingerprint, attempt) { calls.push(['model', attempt.outcome]) },
    async recordToolAction(fingerprint, action) { calls.push(['action', action.tool]) },
  }
  const transaction = {
    phase: 'created',
    async stage() {
      calls.push(['stage'])
      this.phase = 'staged'
      return { workspace: FIXTURE_STAGING, roots: [{ id: 'profile', kind: 'profile', relativePath: 'profile' }] }
    },
    async verify(check) {
      calls.push(['verify-transaction'])
      const result = await check({ workspace: FIXTURE_STAGING, changedFiles: [{ path: 'profile/cordis.patch.yml' }] })
      if (result?.ok === false) throw new Error('candidate verification failed')
      this.phase = 'verified'
    },
    async apply() { calls.push(['apply']); this.phase = 'applied' },
    async commit() { calls.push(['commit']); this.phase = 'committed' },
    async rollback() { calls.push(['rollback']); this.phase = 'rolled-back' },
  }
  const runner = new AutomaticRepairRunner({
    incidentStore,
    desktopVersion: '3.0.2',
    runtimeVersion: '0.1.1-rc.1',
    profileDir: FIXTURE_PROFILE,
    builtInBundles: ['@builtin/core'],
    resolveRoots: async () => ({
      roots: [{ id: 'profile', kind: 'profile', path: FIXTURE_PROFILE }],
      bundles: [{ name: '@user/plugin', version: '1.0.0', enabled: true }],
    }),
    createTransaction: async () => transaction,
    writeJob: async (input) => {
      writeJobInputs.push(input)
      return {
      jobPath: join(FIXTURE_INCIDENTS, incident.fingerprint, 'job.json'),
      resultPath: join(FIXTURE_INCIDENTS, incident.fingerprint, 'result.json'),
      }
    },
    repairRuntime: {
      async run() {
        calls.push(['model-runtime'])
        return {
          status: modelStatus,
          checksRequested: ['test'],
          attempts: [{ provider: 'configured', model: 'default', outcome: modelStatus }],
          actions: [{ tool: 'finish-repair', outcome: modelStatus }],
        }
      },
    },
    createVerifier: () => ({
      async verify(input) { calls.push(['verify-candidate', input.checksRequested]); return verification },
    }),
  })
  return { runner, calls, transaction, writeJobInputs }
}

test('automatic repair applies a verified candidate and defers commit until full startup succeeds', async () => {
  const { runner, calls, transaction } = fixture()

  const repaired = await runner.run({ failures: [Object.assign(new Error('private path omitted'), { code: 'PLUGIN_LOAD' })] })

  assert.equal(repaired.status, 'applied')
  assert.equal(transaction.phase, 'applied')
  assert.deepEqual(calls.map(call => call[0]), [
    'claim', 'transition', 'stage', 'model-runtime', 'model', 'action',
    'verify-transaction', 'verify-candidate', 'transition', 'apply',
  ])
  await repaired.commit()
  assert.equal(transaction.phase, 'committed')
  assert.deepEqual(calls.slice(-2).map(call => call.slice(0, 2)), [['commit'], ['transition', 'applied']])
})

test('automatic repair rolls back and exhausts the incident when no model is configured', async () => {
  const { runner, calls, transaction } = fixture({ modelStatus: 'model-unavailable' })

  const repaired = await runner.run({ failures: [new Error('startup failed')] })

  assert.equal(repaired.status, 'unavailable')
  assert.equal(transaction.phase, 'rolled-back')
  assert.deepEqual(calls.slice(-2).map(call => call.slice(0, 3)), [
    ['rollback'],
    ['transition', 'exhausted', 'model-unavailable'],
  ])
})

test('automatic repair rejects a failed candidate check without applying files', async () => {
  const { runner, calls, transaction } = fixture({
    verification: { ok: false, status: 'failed', category: 'check-failed', check: 'test' },
  })

  const repaired = await runner.run({ failures: [new Error('startup failed')] })

  assert.equal(repaired.status, 'failed')
  assert.equal(transaction.phase, 'rolled-back')
  assert.equal(calls.some(([operation]) => operation === 'apply'), false)
  assert.deepEqual(calls.at(-1).slice(0, 3), ['transition', 'exhausted', 'check-failed'])
})

test('an already claimed fingerprint skips the model and converges to fallback', async () => {
  const { runner, calls } = fixture()
  runner.incidentStore.claim = async () => ({ claimed: false, incident: { fingerprint: 'a'.repeat(64) } })

  const repaired = await runner.run({ failures: [new Error('startup failed')] })

  assert.deepEqual(repaired, { status: 'unavailable', reason: 'budget-exhausted' })
  assert.equal(calls.length, 0)
})

test('a fresh runner skips the model after an earlier run consumed the persisted budget', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-runner-restart-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = fixture({ modelStatus: 'model-unavailable' })
  first.runner.incidentStore = new RepairIncidentStore({ userDataDir: root })
  const input = { failures: [Object.assign(new Error('fixture failure'), { code: 'PLUGIN_LOAD' })] }
  await first.runner.run(input)
  assert.equal(first.calls.filter(([operation]) => operation === 'model-runtime').length, 1)

  const restarted = fixture()
  restarted.runner.incidentStore = new RepairIncidentStore({ userDataDir: root, isProcessAlive: () => false })
  assert.deepEqual(await restarted.runner.run(input), { status: 'unavailable', reason: 'budget-exhausted' })
  assert.deepEqual(restarted.calls, [])
  const incident = await restarted.runner.incidentStore.latest()
  assert.equal(incident.state, 'exhausted')
  assert.equal(incident.modelAttempts.length, 1)
})

test('passes the checked tools capability and bounded fallback list into the repair job', async () => {
  const { runner, writeJobInputs } = fixture()

  await runner.run({
    failures: [new Error('startup failed')],
    defaultToolsCapability: 'none',
    fallbackModels: [{
      provider: 'fallback',
      model: 'repair-2',
      toolsCapability: 'native',
    }],
  })

  assert.equal(writeJobInputs[0].defaultToolsCapability, 'none')
  assert.deepEqual(writeJobInputs[0].fallbackModels, [{
    provider: 'fallback',
    model: 'repair-2',
    toolsCapability: 'native',
  }])
})

test('an unresolvable profile manifest records a dedicated incident instead of escaping repair', async () => {
  const calls = []
  const incident = { fingerprint: 'b'.repeat(64) }
  const incidentStore = {
    incidentDirectory: () => join(FIXTURE_INCIDENTS, incident.fingerprint),
    async claim(input) { calls.push(['claim', input]); return { claimed: true, incident } },
    async transition(fingerprint, state, detail) { calls.push(['transition', state, detail]) },
  }
  const runner = new AutomaticRepairRunner({
    incidentStore,
    desktopVersion: '3.0.9',
    runtimeVersion: '0.1.1-rc.1',
    profileDir: FIXTURE_PROFILE,
    builtInBundles: ['@builtin/core'],
    resolveRoots: async () => {
      throw new Error('repair profile manifest is unreadable')
    },
    createTransaction: async () => { throw new Error('transaction must not be created') },
    repairRuntime: { async run() { throw new Error('model runtime must not start') } },
    createVerifier: () => ({ async verify() { throw new Error('verification must not run') } }),
  })

  const repaired = await runner.run({ failures: [new Error('startup failed')] })

  assert.deepEqual(repaired, { status: 'failed', reason: 'profile-unresolved', fingerprint: incident.fingerprint })
  const claimInput = calls[0][1]
  assert.equal(claimInput.error.code, 'PROFILE_ROOTS_UNRESOLVED')
  assert.deepEqual(claimInput.bundles, [])
  assert.deepEqual(calls.slice(1).map(call => call.slice(0, 2)), [['transition', 'exhausted']])
})

test('a claimed-but-unwritable incident store still reports the unresolved profile deterministically', async () => {
  const runner = new AutomaticRepairRunner({
    incidentStore: {
      incidentDirectory: () => join(FIXTURE_INCIDENTS, 'x'),
      async claim() { throw new Error('incident directory is not writable') },
      transition: async () => {},
    },
    desktopVersion: '3.0.9',
    runtimeVersion: '0.1.1-rc.1',
    profileDir: FIXTURE_PROFILE,
    builtInBundles: [],
    resolveRoots: async () => { throw new Error('unreadable manifest') },
    createTransaction: async () => ({}),
    repairRuntime: { run: async () => ({}) },
    createVerifier: () => ({ verify: async () => ({}) }),
  })

  const repaired = await runner.run({ failures: [] })
  assert.deepEqual(repaired, { status: 'failed', reason: 'profile-unresolved' })
})

test('telemetry bookkeeping failures never fail an otherwise applied candidate', async () => {
  const { runner } = fixture()
  runner.incidentStore.recordModelAttempt = async () => { throw new Error('recordModelAttempt failed') }
  runner.incidentStore.recordToolAction = async () => { throw new Error('recordToolAction failed') }
  runner.incidentStore.recordVerification = async () => { throw new Error('recordVerification failed') }

  const repaired = await runner.run({ failures: [new Error('startup failed')] })

  assert.equal(repaired.status, 'applied')
  await repaired.commit()
})
