import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fsPromises, { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  DesktopUpdateCheckStore,
  UPDATE_CHECK_OFFLINE_RETRY_MS,
  UPDATE_CHECK_SUCCESS_INTERVAL_MS,
  normalizeUpdateCheckState,
} from '../src/update-check-state.mjs'

test('automatic update cooldown survives a process restart while manual policy stays outside the store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-state-'))
  try {
    const path = join(root, 'state.json')
    let clock = Date.UTC(2026, 8, 21, 0, 0, 0)
    const first = new DesktopUpdateCheckStore({ path, now: () => clock, random: () => 0 })
    assert.equal(await first.shouldCheck('stable'), true)
    await first.recordAttempt('stable')
    const persisted = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(persisted.channels.stable.nextAutomaticCheckAt, clock + UPDATE_CHECK_SUCCESS_INTERVAL_MS)

    const restarted = new DesktopUpdateCheckStore({ path, now: () => clock, random: () => 0 })
    assert.equal(await restarted.shouldCheck('stable'), false)
    clock += UPDATE_CHECK_SUCCESS_INTERVAL_MS
    assert.equal(await restarted.shouldCheck('stable'), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('network failures back off progressively and success resets the failure state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-backoff-'))
  try {
    const path = join(root, 'state.json')
    let clock = Date.UTC(2026, 8, 21, 0, 0, 0)
    const store = new DesktopUpdateCheckStore({ path, now: () => clock, random: () => 0 })
    const firstFailure = await store.recordFailure('stable', 'network')
    assert.equal(firstFailure.consecutiveFailures, 1)
    assert.equal(firstFailure.nextAutomaticCheckAt - clock, 60 * 60 * 1000)

    clock = firstFailure.nextAutomaticCheckAt
    const secondFailure = await store.recordFailure('stable', 'timeout')
    assert.equal(secondFailure.consecutiveFailures, 2)
    assert.equal(secondFailure.nextAutomaticCheckAt - clock, 3 * 60 * 60 * 1000)

    clock = secondFailure.nextAutomaticCheckAt
    const success = await store.recordSuccess('stable')
    assert.equal(success.consecutiveFailures, 0)
    assert.equal(success.lastFailureType, null)
    assert.equal(success.nextAutomaticCheckAt - clock, UPDATE_CHECK_SUCCESS_INTERVAL_MS)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('offline deferral does not count as a failed update attempt or expose arbitrary state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-offline-'))
  try {
    const path = join(root, 'state.json')
    const clock = Date.UTC(2026, 8, 21, 0, 0, 0)
    const store = new DesktopUpdateCheckStore({ path, now: () => clock, random: () => 0 })
    const state = await store.deferOffline('stable')
    assert.equal(state.consecutiveFailures, 0)
    assert.equal(state.lastFailureType, null)
    assert.equal(state.lastDeferralReason, 'offline')
    assert.equal(state.nextAutomaticCheckAt - clock, UPDATE_CHECK_OFFLINE_RETRY_MS)
    const persisted = JSON.parse(await readFile(path, 'utf8'))
    assert.deepEqual(Object.keys(persisted).toSorted(), ['channels', 'schemaVersion'])
    assert.equal(persisted.schemaVersion, 2)
    assert.deepEqual(Object.keys(persisted.channels).toSorted(), ['beta', 'stable'])
    assert.deepEqual(Object.keys(persisted.channels.stable).toSorted(), [
      'consecutiveFailures',
      'lastAttemptAt',
      'lastDeferralReason',
      'lastFailureType',
      'lastSuccessAt',
      'nextAutomaticCheckAt',
    ])
    assert.deepEqual(Object.keys(persisted.channels.beta).toSorted(), Object.keys(persisted.channels.stable).toSorted())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an abandoned attempt releases only its own provisional cooldown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-abandoned-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { path: join(root, 'state.json'), now: () => 1_750_000_000_000, random: () => 0 }
  const first = new DesktopUpdateCheckStore(options)
  const second = new DesktopUpdateCheckStore(options)
  const abandoned = randomUUID()
  const later = randomUUID()
  const previous = await first.recordFailure('stable', 'network')
  await first.recordAttempt('stable', abandoned)
  await second.recordAttempt('stable', later)
  const stillPending = await first.abandonAttempt('stable', abandoned)
  assert.equal(stillPending.nextAutomaticCheckAt, options.now() + UPDATE_CHECK_SUCCESS_INTERVAL_MS)
  const restored = await second.abandonAttempt('stable', later)

  assert.equal(restored.nextAutomaticCheckAt, previous.nextAutomaticCheckAt)
  assert.equal(restored.consecutiveFailures, previous.consecutiveFailures)
  assert.equal(restored.lastFailureType, previous.lastFailureType)
  assert.deepEqual(await first.recordSuccess('stable', later), restored)
  assert.deepEqual(await first.load('stable'), restored)
})

test('an older result cannot overwrite a newer settled result after reopening the store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-attempt-owner-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { path: join(root, 'state.json'), now: () => 1_750_000_000_000, random: () => 0 }
  const store = new DesktopUpdateCheckStore(options)
  const older = randomUUID()
  const newer = randomUUID()
  const empty = await store.load('stable')
  assert.deepEqual(await store.recordFailure('stable', 'permission', older), empty)
  await store.recordAttempt('stable', older)
  await store.recordAttempt('stable', newer)
  const success = await store.recordSuccess('stable', newer)

  const restarted = new DesktopUpdateCheckStore(options)
  assert.deepEqual(await restarted.recordFailure('stable', 'permission', older), success)
  assert.deepEqual(await restarted.load('stable'), success)
  const failedInstall = await restarted.recordFailure('stable', 'permission', newer)
  assert.equal(failedInstall.lastFailureType, 'permission')
  assert.deepEqual(await store.recordSuccess('stable', older), failedInstall)
})

test('invalid and cross-channel state fail open without carrying a stale cooldown', () => {
  assert.equal(normalizeUpdateCheckState({ schemaVersion: 1, channel: 'stable', nextAutomaticCheckAt: Number.MAX_VALUE }, 'beta').nextAutomaticCheckAt, 0)
  assert.equal(normalizeUpdateCheckState({ private: 'value' }, 'stable').nextAutomaticCheckAt, 0)
})

test('writing another channel preserves the legacy cooldown across restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-channels-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'state.json')
  const now = 1_750_000_000_000
  const legacy = {
    schemaVersion: 1, channel: 'stable', consecutiveFailures: 2, lastFailureType: 'timeout',
    lastAttemptAt: now - 60_000, nextAutomaticCheckAt: now + 60_000,
  }
  await writeFile(path, JSON.stringify(legacy))
  const store = new DesktopUpdateCheckStore({ path, now: () => now, random: () => 0 })
  const stable = await store.load('stable')
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), legacy)
  assert.equal(await store.shouldCheck('beta'), true)
  const beta = await store.recordSuccess('beta')
  const restarted = new DesktopUpdateCheckStore({ path, now: () => now, random: () => 0 })
  assert.deepEqual(await restarted.load('stable'), stable)
  assert.deepEqual(await restarted.load('beta'), beta)
  assert.equal(await restarted.shouldCheck('stable'), false)
})

test('concurrent cooldown stores merge failures within and across channels', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-concurrent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'state.json')
  const options = { path, now: () => 1_750_000_000_000, random: () => 0 }
  const first = new DesktopUpdateCheckStore(options)
  const second = new DesktopUpdateCheckStore(options)
  await Promise.all([
    first.recordFailure('stable', 'network'),
    second.recordFailure('stable', 'network'),
    first.deferOffline('beta'),
  ])
  const restarted = new DesktopUpdateCheckStore(options)
  assert.equal((await restarted.load('stable')).consecutiveFailures, 2)
  assert.equal((await restarted.load('beta')).lastDeferralReason, 'offline')
})

test('a later successful check wins even when an older store stalls before acquiring the file lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-check-order-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'state.json')
  const now = 1_750_000_000_000
  const older = new DesktopUpdateCheckStore({ path, now: () => now, random: () => 0 })
  const newer = new DesktopUpdateCheckStore({ path, now: () => now + 1000, random: () => 0 })
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const realMkdir = fsPromises.mkdir
  let paused = false
  const mkdir = t.mock.method(fsPromises, 'mkdir', async (target, options) => {
    if (target === root && !paused) {
      paused = true
      entered.resolve()
      await resume.promise
    }
    return realMkdir(target, options)
  })
  syncBuiltinESMExports()
  const operations = [older.recordFailure('stable', 'network')]
  try {
    await Promise.race([entered.promise, operations[0].then(() => { throw new Error('First write did not wait') })])
    operations.push(newer.recordSuccess('stable'))
    await Promise.race([operations[1], delay(250)])
    resume.resolve()
    await Promise.all(operations)
    const state = await newer.load('stable')
    assert.equal(state.consecutiveFailures, 0)
    assert.equal(state.lastSuccessAt, now + 1000)
    assert.equal(state.nextAutomaticCheckAt, now + 1000 + UPDATE_CHECK_SUCCESS_INTERVAL_MS)
  } finally {
    resume.resolve()
    await Promise.allSettled(operations)
    mkdir.mock.restore()
    syncBuiltinESMExports()
  }
})
