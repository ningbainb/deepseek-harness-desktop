import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { withFileLock } from '../src/atomic-write-adapter.mjs'
import {
  assertUpdateChannel,
  DesktopUpdateChannelStore,
  normalizeUpdateChannelPreference,
} from '../src/update-channel-preferences.mjs'

test('update channel preference keeps existing and malformed Desktop state on Stable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-channel-'))
  const path = join(directory, 'update-channel-preferences.json')
  const store = new DesktopUpdateChannelStore(path)
  try {
    assert.equal(await store.load(), 'stable')
    assert.deepEqual(await store.loadState(), { channel: 'stable', exists: false, valid: false })
    await writeFile(path, JSON.stringify({ channel: 'nightly' }), 'utf8')
    assert.equal(await store.load(), 'stable')
    assert.deepEqual(await store.loadState(), { channel: 'stable', exists: true, valid: false })
    await writeFile(path, '{not-json', 'utf8')
    assert.equal(await store.load(), 'stable')
    assert.deepEqual(await store.loadState(), { channel: 'stable', exists: true, valid: false })
    assert.deepEqual(normalizeUpdateChannelPreference({ channel: ' BETA ' }), { channel: 'beta' })
    assert.equal(assertUpdateChannel(' BETA '), 'beta')
    assert.throws(() => assertUpdateChannel('nightly'), /update channel/u)
    await writeFile(path, JSON.stringify({ channel: ' BETA ', downloadRoute: ' GITHUB ' }), 'utf8')
    assert.deepEqual(await store.loadState(), { channel: 'beta', exists: true, valid: true })
    await store.save('stable')
    assert.equal(await store.loadDownloadRoute(), 'github')
    assert.equal(JSON.parse(await readFile(path, 'utf8')).downloadRoute, 'github')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('update channel preference serializes atomic Stable and Beta changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-channel-'))
  const path = join(directory, 'update-channel-preferences.json')
  const store = new DesktopUpdateChannelStore(path)
  try {
    await Promise.all([store.save('beta'), store.save('stable')])
    assert.equal(await store.load(), 'stable')
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      schemaVersion: 1,
      channel: 'stable',
    })
    assert.equal((await readdir(directory)).some((entry) => entry.includes('.tmp-') || entry.includes('.bak-')), false)

    assert.equal(await store.loadDownloadRoute(), 'auto')
    assert.equal(await store.saveDownloadRoute('cdn'), 'cdn')
    assert.equal(await store.loadDownloadRoute(), 'cdn')
    await store.save('beta')
    assert.equal(await store.load(), 'beta')
    assert.equal(await store.loadDownloadRoute(), 'cdn')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('independent update preference stores preserve simultaneous channel and download route changes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-merge-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const channelStore = new DesktopUpdateChannelStore(path)
  const routeStore = new DesktopUpdateChannelStore(path)

  await channelStore.save('stable')
  await Promise.all([channelStore.save('beta'), routeStore.saveDownloadRoute('cdn')])
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
    schemaVersion: 1,
    channel: 'beta',
    downloadRoute: 'cdn',
  })
})

test('update preferences publish the full saved snapshot and stay unchanged after a failed write', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-publish-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const committed = []
  const store = new DesktopUpdateChannelStore(path, {
    onCommit(next) {
      const saved = JSON.parse(readFileSync(path, 'utf8'))
      assert.equal(next.channel, saved.channel)
      assert.equal(next.downloadRoute, saved.downloadRoute ?? 'auto')
      committed.push(next)
    },
  })

  await mkdir(path)
  await assert.rejects(store.save('beta'))
  assert.deepEqual(committed, [])
  await rmdir(path)

  await Promise.all([store.saveDownloadRoute('cdn'), store.save('beta')])
  assert.deepEqual(committed, [
    { channel: 'stable', downloadRoute: 'cdn', exists: true, valid: true },
    { channel: 'beta', downloadRoute: 'cdn', exists: true, valid: true },
  ])
  assert.deepEqual(await store.loadPreferences(), committed.at(-1))
})

test('first-launch Beta seed preserves a preference written since the initial read', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-seed-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const store = new DesktopUpdateChannelStore(path)

  assert.equal((await store.loadPreferences()).exists, false)
  await new DesktopUpdateChannelStore(path).saveDownloadRoute('github')
  assert.deepEqual(await store.seedIfMissing('beta'), {
    channel: 'stable', downloadRoute: 'github', exists: true, valid: true,
  })

  const newStore = new DesktopUpdateChannelStore(join(directory, 'fresh.json'))
  assert.deepEqual(await newStore.seedIfMissing('beta'), {
    channel: 'beta', downloadRoute: 'auto', exists: true, valid: true,
  })
})

test('a lock cleanup error cannot hide an already committed preference', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-cleanup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const cleanupError = new Error('lock cleanup failed')
  const cleanupFailures = []
  const published = []
  const store = new DesktopUpdateChannelStore(path, {
    async withLock(file, write) {
      await withFileLock(file, write)
      throw cleanupError
    },
    onLockCleanupError: error => cleanupFailures.push(error),
    onCommit: next => published.push(next),
  })

  assert.equal(await store.saveDownloadRoute('cdn'), 'cdn')
  assert.deepEqual(cleanupFailures, [cleanupError])
  assert.deepEqual(published, [await store.loadPreferences()])
  assert.equal(published[0].downloadRoute, 'cdn')
})

test('an update preference cleanup reporter cannot turn a saved setting into an error', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-cleanup-reporter-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const committed = []
  const store = new DesktopUpdateChannelStore(path, {
    async withLock(file, write) {
      await withFileLock(file, write)
      throw new Error('cleanup failed')
    },
    onLockCleanupError() { throw new Error('reporter failed') },
    onCommit: next => committed.push(next),
  })

  assert.equal(await store.saveDownloadRoute('cdn'), 'cdn')
  assert.equal(await store.loadDownloadRoute(), 'cdn')
  assert.deepEqual(committed, [await store.loadPreferences()])
})

test('Beta confirmation is not shown if its preliminary lock cannot be cleaned up', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-confirm-cleanup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const cleanupError = new Error('cleanup failed')
  let prompts = 0
  const store = new DesktopUpdateChannelStore(path, {
    async withLock(file, write) {
      await withFileLock(file, write)
      throw cleanupError
    },
    confirmBeta: () => { prompts += 1; return true },
  })

  await assert.rejects(store.save('beta'), error => error === cleanupError)
  assert.equal(prompts, 0)
  assert.equal(await store.load(), 'stable')
})

test('the queued Beta choice confirms the current saved channel and preserves changes during the dialog', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-preference-confirm-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'update-channel-preferences.json')
  const started = Promise.withResolvers()
  const decision = Promise.withResolvers()
  const store = new DesktopUpdateChannelStore(path, {
    confirmBeta(change) {
      started.resolve(change)
      return decision.promise
    },
  })

  await store.seedIfMissing('beta')
  const stable = store.save('stable')
  const beta = store.save('beta')
  try {
    assert.equal(await stable, 'stable')
    const first = await Promise.race([started.promise, beta.then(() => null)])
    assert.deepEqual(first, { from: 'stable', to: 'beta' })
    assert.equal(await store.load(), 'stable')
    const anotherStore = new DesktopUpdateChannelStore(path)
    assert.equal(await anotherStore.saveDownloadRoute('github'), 'github')
  } finally {
    decision.resolve(true)
  }
  assert.equal(await beta, 'beta')
  assert.deepEqual(await store.loadPreferences(), {
    channel: 'beta', downloadRoute: 'github', exists: true, valid: true,
  })
})
