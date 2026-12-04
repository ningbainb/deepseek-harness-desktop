import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fsPromises, { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import { UpdateAnalyticsReceiptStore } from '../src/update-analytics-receipt.mjs'

test('counts an app-owned update exactly once after the target version starts', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-analytics-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'update-analytics-receipt.json')
  const store = new UpdateAnalyticsReceiptStore({ path, now: () => new Date('2026-08-22T08:00:00.000Z') })

  await store.recordInstallRequested({ sourceVersion: '3.0.1', targetVersion: '3.0.2' })
  assert.equal(await store.consumeCompleted('3.0.1'), false)
  assert.equal(await store.consumeCompleted('3.0.2'), true)
  assert.equal(await store.consumeCompleted('3.0.2'), false)
  await assert.rejects(access(path), error => error?.code === 'ENOENT')
})

test('manual installs and malformed receipts never become app update completions', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-analytics-invalid-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'receipt.json')
  const store = new UpdateAnalyticsReceiptStore({ path })

  assert.equal(await store.consumeCompleted('3.0.2'), false)
  await writeFile(path, '{"targetVersion":"3.0.2","secret":"forbidden"}', 'utf8')
  assert.equal(await store.consumeCompleted('3.0.2'), false)
  assert.doesNotMatch(await readFile(path, 'utf8'), /api.?key|token/iu)
})

test('concurrent stores consume a completed update receipt only once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-receipt-concurrent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'receipt.json')
  const first = new UpdateAnalyticsReceiptStore({ path })
  const second = new UpdateAnalyticsReceiptStore({ path })
  await first.recordInstallRequested({ sourceVersion: '6.0.0', targetVersion: '6.0.1' })

  assert.deepEqual(await Promise.all([first.consumeCompleted('6.0.1'), second.consumeCompleted('6.0.1')]), [true, false])
})

test('consuming an older update cannot remove a later install request', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-receipt-later-write-'))
  const path = join(root, 'receipt.json')
  const reader = new UpdateAnalyticsReceiptStore({ path })
  const writer = new UpdateAnalyticsReceiptStore({ path })
  await writer.recordInstallRequested({ sourceVersion: '6.0.0', targetVersion: '6.0.1' })
  const deleting = Promise.withResolvers()
  const release = Promise.withResolvers()
  const realRm = fsPromises.rm
  const removal = t.mock.method(fsPromises, 'rm', async (target, options) => {
    if (target === path) {
      deleting.resolve()
      await release.promise
    }
    return realRm(target, options)
  })
  syncBuiltinESMExports()
  const operations = [reader.consumeCompleted('6.0.1')]
  try {
    await Promise.race([deleting.promise, operations[0].then(() => { throw new Error('Receipt was not removed') })])
    operations.push(writer.recordInstallRequested({ sourceVersion: '6.0.1', targetVersion: '6.0.2' }))
    await Promise.race([operations[1], delay(250)])
    release.resolve()
    assert.deepEqual(await Promise.all(operations), [true, true])
    assert.equal(await reader.consumeCompleted('6.0.2'), true)
  } finally {
    release.resolve()
    await Promise.allSettled(operations)
    removal.mock.restore()
    syncBuiltinESMExports()
    await rm(root, { recursive: true, force: true })
  }
})

test('preserves a receipt published for the same version by another process before the lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-receipt-other-process-'))
  const path = join(root, 'receipt.json')
  const store = new UpdateAnalyticsReceiptStore({ path, now: () => new Date(1000) })
  await store.recordInstallRequested({ sourceVersion: '6.0.0', targetVersion: '6.0.2' })
  const entering = Promise.withResolvers()
  const release = Promise.withResolvers()
  const realWrite = fsPromises.writeFile
  const lockWrite = t.mock.method(fsPromises, 'writeFile', async (target, ...args) => {
    if (target === `${path}.lock`) {
      entering.resolve()
      await release.promise
    }
    return realWrite(target, ...args)
  })
  syncBuiltinESMExports()
  const consuming = store.consumeCompleted('6.0.2', { withReceipt: true })
  try {
    await Promise.race([entering.promise, consuming.then(() => { throw new Error('Receipt lock was not requested') })])
    const moduleUrl = new URL('../src/update-analytics-receipt.mjs', import.meta.url).href
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      const { UpdateAnalyticsReceiptStore } = await import(process.argv[1])
      const store = new UpdateAnalyticsReceiptStore({ path: process.argv[2], now: () => new Date(2000) })
      await store.recordInstallRequested({ sourceVersion: '6.0.1', targetVersion: '6.0.2' })
    `, moduleUrl, path], { timeout: 8000, windowsHide: true })
    release.resolve()
    assert.equal(await consuming, false)
    const receipt = await store.consumeCompleted('6.0.2', { withReceipt: true })
    assert.equal(receipt.sourceVersion, '6.0.1')
    assert.equal(receipt.updatedAt, new Date(2000).toISOString())
  } finally {
    release.resolve()
    await Promise.allSettled([consuming])
    lockWrite.mock.restore()
    syncBuiltinESMExports()
    await rm(root, { recursive: true, force: true })
  }
})

test('receipt validates versions before writing fixed fields', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-analytics-fields-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'receipt.json')
  const store = new UpdateAnalyticsReceiptStore({ path })

  await assert.rejects(
    store.recordInstallRequested({ sourceVersion: 'private path', targetVersion: '3.0.2' }),
    /version/u,
  )
  await store.recordInstallRequested({ sourceVersion: '3.0.1', targetVersion: '3.0.2' })
  assert.deepEqual(Object.keys(JSON.parse(await readFile(path, 'utf8'))).toSorted(), [
    'phase',
    'schemaVersion',
    'sourceVersion',
    'targetVersion',
    'updatedAt',
  ])
})

test('receipt lock cleanup preserves committed results and the original deletion error', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-receipt-lock-cleanup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'receipt.json')
  const lockPath = `${path}.lock`
  const cleanupError = new Error('lock cleanup failed')
  const deletionError = new Error('receipt deletion failed')
  const cleanupErrors = []
  const store = new UpdateAnalyticsReceiptStore({ path, onLockCleanupError: error => cleanupErrors.push(error) })
  const realRm = fsPromises.rm
  let failDeletion = false
  const removal = t.mock.method(fsPromises, 'rm', async (target, options) => {
    if (target === path && failDeletion) throw deletionError
    await realRm(target, options)
    if (target === lockPath) throw cleanupError
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await store.recordInstallRequested({ sourceVersion: '6.0.0', targetVersion: '6.0.2' }), true)
    failDeletion = true
    await assert.rejects(store.consumeCompleted('6.0.2'), error => error === deletionError)
    failDeletion = false
    const receipt = await store.consumeCompleted('6.0.2', { withReceipt: true })
    assert.equal(receipt.sourceVersion, '6.0.0')
    assert.equal(await store.consumeCompleted('6.0.2'), false)
    await assert.rejects(access(path), { code: 'ENOENT' })
    assert.deepEqual(cleanupErrors, [cleanupError, cleanupError, cleanupError])
  } finally {
    removal.mock.restore()
    syncBuiltinESMExports()
  }
})
