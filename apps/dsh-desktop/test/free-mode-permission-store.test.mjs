import assert from 'node:assert/strict'
import fsPromises, { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  FreeModePermissionStore,
  freeModePermissionSourceFromDescriptor,
} from '../src/free-mode-permission-store.mjs'

const SOURCE = Object.freeze({
  id: 'sha256:'.concat('a'.repeat(64)),
  contentSha256: 'b'.repeat(64),
})
const APPROVAL = Object.freeze({
  method: 'native-user-confirmation',
  userConfirmed: true,
  confirmationId: 'native-free-mode-confirmation',
  approvedAt: '2026-08-20T13:00:00.000Z',
})

async function withStore(run) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-free-mode-store-'))
  const path = join(directory, 'free-mode-permissions.json')
  let nextId = 0
  const createStore = () => new FreeModePermissionStore({
    path,
    idFactory: () => `grant-${++nextId}`,
  })
  try {
    return await run({ directory, path, createStore })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('content and source full-user grants persist without raw filesystem paths', async () => {
  await withStore(async ({ path, createStore }) => {
    const first = createStore()
    await first.approve({ trustScope: 'source', source: SOURCE, approval: APPROVAL })
    const serialized = await readFile(path, 'utf8')
    assert.equal(serialized.includes('C:\\Users'), false)
    assert.equal(serialized.includes('canonicalPath'), false)

    const restored = createStore()
    assert.equal((await restored.authorize({
      source: { ...SOURCE, contentSha256: 'c'.repeat(64) },
      sessionId: 'later-session',
    })).allowed, true)
    assert.deepEqual((await restored.list()).map((entry) => entry.trustScope), ['source'])
  })
})

test('once grants are retained only in their current session', async () => {
  await withStore(async ({ path, createStore }) => {
    const first = createStore()
    await first.approve({
      trustScope: 'once',
      source: SOURCE,
      sessionId: 'free-session-1',
      approval: APPROVAL,
    })
    await assert.rejects(readFile(path, 'utf8'), { code: 'ENOENT' })
    assert.equal((await first.authorize({ source: SOURCE, sessionId: 'free-session-1' })).allowed, true)
    assert.equal((await first.authorize({ source: SOURCE, sessionId: 'free-session-2' })).allowed, false)
    assert.equal(await first.clearSession('free-session-1'), 1)
  })
})

test('revocation is durable and forged permission JSON never becomes a grant', async () => {
  await withStore(async ({ createStore }) => {
    const store = createStore()
    const approved = await store.approve({ trustScope: 'content', source: SOURCE, approval: APPROVAL })
    assert.equal(await store.revoke(approved.grantId, { revokedAt: '2026-08-20T13:01:00.000Z' }), true)
    const restored = createStore()
    assert.equal((await restored.authorize({ source: SOURCE })).allowed, false)
  })
})

test('stores that already loaded the ledger preserve other approvals and refresh revocations', async () => {
  await withStore(async ({ createStore }) => {
    const first = createStore()
    const second = createStore()
    await Promise.all([first.load(), second.load()])
    const one = await first.approve({ trustScope: 'source', source: SOURCE, approval: APPROVAL })
    const two = await second.approve({ trustScope: 'content', source: SOURCE, approval: APPROVAL })

    assert.deepEqual((await first.load()).map(grant => grant.grantId), [one.grantId, two.grantId])
    assert.equal(await first.revoke(one.grantId), true)
    assert.equal((await second.load()).find(grant => grant.grantId === one.grantId).active, false)
    assert.equal((await second.load()).find(grant => grant.grantId === two.grantId).active, true)
  })
})

test('failed replacement keeps the published and displayed grants in sync', async t => {
  await withStore(async ({ path, createStore }) => {
    const realRename = fsPromises.rename
    let failReplacement = false
    const rename = t.mock.method(fsPromises, 'rename', (source, destination) => {
      if (destination === path && failReplacement) {
        failReplacement = false
        throw Object.assign(new Error('fixture replacement failure'), { code: 'EIO' })
      }
      return realRename(source, destination)
    })
    syncBuiltinESMExports()
    const store = createStore()
    let first
    try {
      first = await store.approve({ trustScope: 'content', source: SOURCE, approval: APPROVAL })
      const original = await readFile(path, 'utf8')
      failReplacement = true
      await assert.rejects(store.approve({ trustScope: 'source', source: SOURCE, approval: APPROVAL }), /fixture replacement failure/u)
      assert.deepEqual(store.list(), [first])
      assert.equal(await readFile(path, 'utf8'), original)
      failReplacement = true
      await assert.rejects(store.revoke(first.grantId, { revokedAt: '2026-08-20T13:01:00.000Z' }), /fixture replacement failure/u)
      assert.deepEqual(store.list(), [first])
      assert.equal(await readFile(path, 'utf8'), original)
    } finally {
      rename.mock.restore()
      syncBuiltinESMExports()
    }
    assert.equal(await store.revoke(first.grantId), true)
    assert.equal((await createStore().load())[0].active, false)
  })
})

test('bulk revocation preserves current session grants and revokes each remembered approval once', async () => {
  await withStore(async ({ createStore }) => {
    const store = createStore()
    await store.approve({ trustScope: 'content', source: SOURCE, approval: APPROVAL })
    await store.approve({ trustScope: 'source', source: SOURCE, approval: APPROVAL })
    await store.approve({ trustScope: 'once', source: SOURCE, sessionId: 'current-session', approval: APPROVAL })

    assert.equal(await store.revokePersistentGrants(), 2)
    assert.equal(await store.revokePersistentGrants(), 0)
    assert.equal((await store.authorize({ source: SOURCE, sessionId: 'current-session' })).allowed, true)
    assert.equal((await store.authorize({ source: SOURCE })).allowed, false)
    assert.deepEqual((await createStore().load()).map(grant => grant.active), [false, false])
  })
})

test('session cleanup and once-grant revocation work if the persistent ledger becomes unreadable', async () => {
  await withStore(async ({ path, createStore }) => {
    const store = createStore()
    const one = await store.approve({ trustScope: 'once', source: SOURCE, sessionId: 'session-one', approval: APPROVAL })
    await store.approve({ trustScope: 'once', source: SOURCE, sessionId: 'session-two', approval: APPROVAL })
    await writeFile(path, '{invalid')

    assert.equal(await store.revoke(one.grantId), true)
    assert.equal(await store.clearSession('session-two'), 1)
    assert.deepEqual(store.list().map(grant => [grant.grantId, grant.active]), [[one.grantId, false]])
    assert.equal(await readFile(path, 'utf8'), '{invalid')
  })
})

test('source conversion accepts only a descriptor digest pair', () => {
  assert.deepEqual(freeModePermissionSourceFromDescriptor({
    sourceId: SOURCE.id,
    contentFingerprint: `sha256:${SOURCE.contentSha256}`,
  }), SOURCE)
  assert.throws(() => freeModePermissionSourceFromDescriptor({ sourceId: SOURCE.id }), /descriptor/u)
})
