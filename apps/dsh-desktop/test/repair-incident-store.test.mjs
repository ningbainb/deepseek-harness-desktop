import assert from 'node:assert/strict'
import fsPromises, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  RepairIncidentStore,
  repairIncidentFingerprint,
} from '../src/repair-incident-store.mjs'

test('repair incident fingerprints and durable state exclude raw paths, credentials, and logs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-incident-'))
  try {
    const secret = 'sk-secret-value-that-must-not-persist'
    const userPath = 'C:\\Users\\PrivateUser\\project\\plugin.js'
    const input = {
      desktopVersion: '3.0.2',
      runtimeVersion: '0.1.1-rc.1',
      phase: 'full-start',
      error: new Error(`failed at ${userPath} apiKey=${secret}`),
      bundles: [
        { name: '@community/example', version: '1.2.3', enabled: true },
        { name: '@community/disabled', version: '2.0.0', enabled: false },
      ],
    }
    const fingerprint = repairIncidentFingerprint(input)
    assert.match(fingerprint, /^[a-f0-9]{64}$/u)
    assert.equal(fingerprint, repairIncidentFingerprint({
      ...input,
      error: new Error('failed at D:\\AnotherUser\\elsewhere apiKey=another-secret'),
    }))

    const store = new RepairIncidentStore({ userDataDir: root, now: () => 1_000 })
    const claim = await store.claim(input)
    assert.equal(claim.claimed, true)
    assert.equal((await store.claim(input)).claimed, false)
    await store.transition(fingerprint, 'running')
    await store.recordModelAttempt(fingerprint, {
      provider: 'openai-compatible',
      model: 'repair-model',
      outcome: 'failed',
    })
    await store.recordToolAction(fingerprint, {
      tool: 'write_repair_file',
      outcome: 'ok',
      path: 'plugins/example/index.mjs',
    })
    await store.transition(fingerprint, 'exhausted')

    const persisted = await readFile(join(root, 'repair-agent', 'incidents', fingerprint, 'incident.json'), 'utf8')
    assert.doesNotMatch(persisted, /PrivateUser|AnotherUser|sk-secret|another-secret|apiKey|failed at/u)
    assert.match(persisted, /openai-compatible/u)
    assert.match(persisted, /plugins\/example\/index\.mjs/u)

    const nextVersion = await store.claim({ ...input, desktopVersion: '3.0.7' })
    assert.equal(nextVersion.claimed, true)
    assert.notEqual(nextVersion.incident.fingerprint, fingerprint)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('repair incidents cap model attempts and tool action summaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-budget-'))
  try {
    const store = new RepairIncidentStore({ userDataDir: root })
    const input = {
      desktopVersion: '3.0.2',
      runtimeVersion: '0.1.1-rc.1',
      phase: 'full-start',
      error: { name: 'Error', code: 'PLUGIN_START_FAILED' },
      bundles: [],
    }
    const { incident } = await store.claim(input)
    await store.transition(incident.fingerprint, 'running')
    await store.recordModelAttempt(incident.fingerprint, { provider: 'p1', model: 'm1', outcome: 'failed' })
    await store.recordModelAttempt(incident.fingerprint, { provider: 'p2', model: 'm2', outcome: 'failed' })
    await assert.rejects(
      store.recordModelAttempt(incident.fingerprint, { provider: 'p3', model: 'm3', outcome: 'failed' }),
      /model attempt budget exhausted/u,
    )
    for (let index = 0; index < 12; index += 1) {
      await store.recordToolAction(incident.fingerprint, { tool: 'read_repair_file', outcome: 'ok' })
    }
    await assert.rejects(
      store.recordToolAction(incident.fingerprint, { tool: 'read_repair_file', outcome: 'ok' }),
      /tool action budget exhausted/u,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('latest repair status retains only relative changed files and registered checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-latest-'))
  let now = 1_000
  try {
    const store = new RepairIncidentStore({ userDataDir: root, now: () => now })
    const { incident } = await store.claim({
      desktopVersion: '3.0.2',
      runtimeVersion: '0.1.1-rc.1',
      phase: 'full-start',
      error: { name: 'Error', code: 'PLUGIN_START_FAILED' },
      bundles: [],
    })
    await store.transition(incident.fingerprint, 'running')
    now += 1_000
    await store.recordVerification(incident.fingerprint, {
      changedFiles: ['plugins/example/index.mjs', 'profile/cordis.patch.yml'],
      checks: ['plugin-example-test'],
    })
    await assert.rejects(
      store.recordVerification(incident.fingerprint, { changedFiles: ['C:\\private\\plugin.js'], checks: [] }),
      /path/u,
    )
    await store.transition(incident.fingerprint, 'verified')

    const latest = await store.latest()
    assert.equal(latest.fingerprint, incident.fingerprint)
    assert.deepEqual(latest.changedFiles, ['plugins/example/index.mjs', 'profile/cordis.patch.yml'])
    assert.deepEqual(latest.checks, ['plugin-example-test'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const STALE_CLAIM_INPUT = {
  desktopVersion: '3.0.9',
  runtimeVersion: '0.1.1-rc.1',
  phase: 'full-start',
  error: { name: 'Error', code: 'PLUGIN_START_FAILED' },
  bundles: [],
}

test('a restart cannot regain the budget after a repair started or ended', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-durable-budget-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const state of ['running', 'verified', 'applied', 'exhausted']) {
    const input = { ...STALE_CLAIM_INPUT, phase: state }
    const first = new RepairIncidentStore({ userDataDir: root, now: () => 1_000 })
    const { incident } = await first.claim(input)
    await first.transition(incident.fingerprint, 'running')
    await first.recordModelAttempt(incident.fingerprint, { provider: 'fixture', model: 'example', outcome: 'attempted' })
    if (state !== 'running') await first.transition(incident.fingerprint, state)
    const recorded = await first.inspect(incident.fingerprint)

    const restart = new RepairIncidentStore({ userDataDir: root, now: () => 8_000, isProcessAlive: () => false })
    assert.deepEqual(await restart.claim(input), { claimed: false, incident: recorded }, state)
  }
})

test('an interrupted pre-run claim can be reassigned without granting a second claimant', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-interrupted-claim-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new RepairIncidentStore({ userDataDir: root, now: () => 1_000 })
  const { incident } = await first.claim(STALE_CLAIM_INPUT)
  const restarted = new RepairIncidentStore({ userDataDir: root, now: () => 8_000, isProcessAlive: () => false })
  const reclaimed = await restarted.claim(STALE_CLAIM_INPUT)
  assert.equal(reclaimed.claimed, true)
  assert.equal(reclaimed.incident.createdAt, incident.createdAt)
  assert.equal((await first.claim(STALE_CLAIM_INPUT)).claimed, false)
})

test('latest observes a first claim already requested through the same store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-latest-pending-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new RepairIncidentStore({ userDataDir: root })
  const pending = store.claim(STALE_CLAIM_INPUT)
  const [latest, claim] = await Promise.all([store.latest(), pending])
  assert.deepEqual(latest, claim.incident)
})

test('independent stores preserve both summaries when a publication stalls', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-concurrent-record-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new RepairIncidentStore({ userDataDir: root })
  const second = new RepairIncidentStore({ userDataDir: root })
  const { incident: { fingerprint } } = await first.claim(STALE_CLAIM_INPUT)
  await first.transition(fingerprint, 'running')
  const path = join(first.incidentDirectory(fingerprint), 'incident.json')
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const actualRename = fsPromises.rename
  let paused = false
  const rename = t.mock.method(fsPromises, 'rename', async (source, destination) => {
    if (destination === path && !paused) {
      paused = true
      entered.resolve()
      await resume.promise
    }
    return actualRename(source, destination)
  })
  syncBuiltinESMExports()
  const operations = [first.recordModelAttempt(fingerprint, { provider: 'fixture', model: 'example', outcome: 'attempted' })]
  try {
    await Promise.race([entered.promise, operations[0].then(() => { throw new Error('First publication did not wait') })])
    operations.push(second.recordToolAction(fingerprint, { tool: 'fixture', outcome: 'ok' }))
    await Promise.race([operations[1], delay(250)])
    resume.resolve()
    await Promise.all(operations)
    const saved = await first.inspect(fingerprint)
    assert.equal(saved.modelAttempts.length, 1)
    assert.equal(saved.toolActions.length, 1)
  } finally {
    resume.resolve()
    await Promise.allSettled(operations)
    rename.mock.restore()
    syncBuiltinESMExports()
  }
})

async function seedClaimLock(root, fingerprint, content) {
  const directory = join(root, 'repair-agent', 'incidents', fingerprint)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'claim.lock'), content, 'utf8')
}

test('legacy claim markers reject mutation by an external or unverified owner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-legacy-owner-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new RepairIncidentStore({ userDataDir: root, isProcessAlive: () => true })
  const { incident } = await store.claim(STALE_CLAIM_INPUT)
  const directory = store.incidentDirectory(incident.fingerprint)
  await writeFile(join(directory, 'incident.json'), JSON.stringify(incident))
  await seedClaimLock(root, incident.fingerprint, JSON.stringify({ pid: process.pid + 1, startedAt: Date.now() }))

  await assert.rejects(store.transition(incident.fingerprint, 'running'), /owned by another process/u)
  await seedClaimLock(root, incident.fingerprint, '')
  await assert.rejects(store.transition(incident.fingerprint, 'running'), /owned by another process/u)
  assert.deepEqual(await store.inspect(incident.fingerprint), incident)
})

test('a claim.lock owned by a dead process is reclaimed so a crash cannot burn the budget forever', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-stale-dead-'))
  try {
    const fingerprint = repairIncidentFingerprint(STALE_CLAIM_INPUT)
    await seedClaimLock(root, fingerprint, `${JSON.stringify({ pid: 4_194_303, startedAt: 5 })}\n`)
    const store = new RepairIncidentStore({
      userDataDir: root,
      now: () => 10_000,
      isProcessAlive: () => false,
    })
    const reclaim = await store.claim(STALE_CLAIM_INPUT)
    assert.equal(reclaim.claimed, true)
    const blocked = await new RepairIncidentStore({
      userDataDir: root,
      now: () => 10_000,
    }).claim(STALE_CLAIM_INPUT)
    assert.equal(blocked.claimed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a claim.lock whose owner lives but exceeded the TTL is reclaimed; a fresh live owner is respected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-stale-ttl-'))
  try {
    const fingerprint = repairIncidentFingerprint(STALE_CLAIM_INPUT)
    await seedClaimLock(root, fingerprint, `${JSON.stringify({ pid: process.pid, startedAt: 100 })}\n`)
    const store = new RepairIncidentStore({
      userDataDir: root,
      now: () => 20 * 60 * 1000,
      isProcessAlive: () => true,
      staleLockTtlMs: 15 * 60 * 1000,
    })
    const reclaimed = await store.claim(STALE_CLAIM_INPUT)
    assert.equal(reclaimed.claimed, true)

    await seedClaimLock(root, fingerprint, `${JSON.stringify({ pid: process.pid, startedAt: 19 * 60 * 1000 })}\n`)
    const freshLiveOwner = new RepairIncidentStore({
      userDataDir: root,
      now: () => 20 * 60 * 1000,
      isProcessAlive: () => true,
      staleLockTtlMs: 15 * 60 * 1000,
    })
    const blocked = await freshLiveOwner.claim(STALE_CLAIM_INPUT)
    assert.equal(blocked.claimed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an unparsable legacy claim.lock falls back to file age for staleness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-repair-stale-legacy-'))
  try {
    const fingerprint = repairIncidentFingerprint(STALE_CLAIM_INPUT)
    await seedClaimLock(root, fingerprint, 'leftover garbage from an old build\n')
    const store = new RepairIncidentStore({
      userDataDir: root,
      now: () => Date.now() + 8 * 24 * 60 * 60 * 1000,
    })
    const reclaimed = await store.claim(STALE_CLAIM_INPUT)
    assert.equal(reclaimed.claimed, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
