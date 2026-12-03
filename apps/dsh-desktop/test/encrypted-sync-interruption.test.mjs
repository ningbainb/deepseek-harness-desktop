import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { PrivateAppStore } from '@ningbainb/dsh-chat-artifacts'
import { createMemoryItem, toPublicMemoryItem } from '@ningbainb/dsh-memory'
import { encryptSyncSnapshot } from '../src/sync/envelope.mjs'
import { EncryptedSyncService } from '../src/sync/service.mjs'
import { makeDesktopSyncStores } from '../src/sync/stores.mjs'
import { parseSyncDestination, transferSyncBackup } from '../src/sync/transport.mjs'

const owner = 'owner'
const memoryFixture = toPublicMemoryItem(createMemoryItem({
  scope: 'global', id: 'fixture-memory', principalId: owner,
  source: 'explicit', content: 'A synthetic memory.', createdAt: 1, updatedAt: 1,
}))

test('distinguishes provider conflicts from a failed create-only precondition', async () => {
  const url = 'https://backup.example/folder/file.dshsync'
  for (const kind of ['webdav', 's3']) {
    const destination = parseSyncDestination(kind === 's3' ? { kind, url, region: 'us-east-1' } : { kind, url })
    const credentials = { username: 'user', password: 'example', accessKeyId: 'fixture', secretAccessKey: 'fixture' }
    for (const [method, status, code] of [
      ['PUT', 409, kind + '-conflict'], ['PUT', 412, 'remote-conflict'], ['GET', 412, 'remote-rejected'],
    ]) {
      const request = async () => new Response(null, { status })
      await assert.rejects(transferSyncBackup(request, destination, credentials, method,
        method === 'PUT' ? Buffer.from('fixture') : undefined), { code })
    }
  }
})

test('does not dispatch an app restore after the owner disappears during path checks', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sync-interrupted-'))
  const source = new PrivateAppStore(join(home, 'source', 'apps.v1.sqlite'))
  let active = true
  const target = makeDesktopSyncStores({ home, owner: 'owner', profile: 'desktop', sessionId: 'session',
    assertOwner: async () => assert.ok(active), alive: () => active })
  try {
    await source.create('owner', { kind: 'ledger', title: 'Fixture ledger' })
    const restore = await target.apps.prepare(await source.exportSync('owner'))
    const pending = restore()
    await Promise.resolve()
    active = false
    await assert.rejects(pending, /owner context changed/u)
    active = true
    assert.deepEqual(await target.apps.read(), [])
    assert.deepEqual(await restore(), { added: 1, skipped: 0 })
  } finally {
    await Promise.all([source.close(), target.close()])
    await rm(home, { recursive: true, force: true })
  }
})

for (const blockedBefore of [true, false]) {
  test(blockedBefore ? 'rejects a known unavailable destination before prompting or writing' : 'rechecks the destination after consent and keeps completed domains', async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sync-destination-preflight-'))
    const home = await mkdtemp(join(root, 'target-'))
    const source = new PrivateAppStore(join(root, 'source', 'apps.v1.sqlite'))
    const stores = makeDesktopSyncStores({ home, owner, profile: 'desktop', sessionId: 'fixture',
      assertOwner: async () => {}, alive: () => true })
    t.after(async () => {
      await Promise.all([source.close(), stores.close()])
      await rm(root, { recursive: true, force: true })
    })
    await source.create(owner, { kind: 'ledger', title: 'Fixture' })
    const blockDestination = () => writeFile(join(home, 'private-apps'), 'This path is not a storage directory.')
    if (blockedBefore) await blockDestination()
    const passphrase = 'isolated synthetic sync fixture'
    const archive = await encryptSyncSnapshot({ memory: [memoryFixture], plays: [], apps: await source.exportSync(owner) }, passphrase)
    let prompts = 0
    const service = new EncryptedSyncService({
      stores,
      request: async () => new Response(archive),
      confirm: async () => {
        prompts += 1
        if (!blockedBefore) await blockDestination()
        return true
      },
    })
    await assert.rejects(service.restore({
      passphrase,
      destination: { kind: 'webdav', url: 'https://backup.example/fixture.dshsync' },
      credentials: { username: 'fixture', password: 'synthetic-only' },
    }), blockedBefore ? { code: 'invalid-store-data' } : {
      code: 'restore-incomplete', details: { domains: { memory: { added: 1, skipped: 0 }, plays: { added: 0, skipped: 0 } }, failedDomain: 'apps' },
    })
    assert.equal(prompts, blockedBefore ? 0 : 1)
    assert.deepEqual(await stores.memory.read(), blockedBefore ? [] : [memoryFixture])
  })
}

test('replaying an imported memory leaves the saved revision unchanged', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sync-no-op-retry-'))
  const stores = makeDesktopSyncStores({ home, owner, profile: 'desktop', sessionId: 'fixture',
    assertOwner: async () => {}, alive: () => true })
  try {
    const restore = await stores.memory.prepare([memoryFixture])
    assert.deepEqual(await restore(), { added: 1, skipped: 0 })
    const database = new DatabaseSync(join(home, 'memory', owner, 'memories.v1.sqlite'), { readOnly: true })
    try {
      const currentRevision = database.prepare('SELECT revision FROM memory_snapshot WHERE id = 1')
      const first = currentRevision.get()?.revision
      assert.ok(Number.isSafeInteger(first))
      assert.deepEqual(await restore(), { added: 0, skipped: 1 })
      assert.equal(currentRevision.get()?.revision, first)
    } finally {
      database.close()
    }
  } finally {
    await stores.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('restore preflight checks the actual play scope directory and leaves other scopes untouched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-sync-play-location-'))
  const scope = 'a'.repeat(64)
  const otherScope = 'b'.repeat(64)
  const play = { version: 1, driver: 'playwright', surface: 'c'.repeat(64), status: 'd'.repeat(64),
    steps: [{ group: 'e'.repeat(64), control: 'f'.repeat(64), action: 'click' }],
    locators: { ['e'.repeat(64)]: { ['f'.repeat(64)]: '0'.repeat(64) } } }
  const identifier = value => createHmac('sha256', scope).update(JSON.stringify(value)).digest('hex')
  const id = identifier([1, play.driver, play.surface, play.status, play.steps]).slice(0, 32)
  const playRoot = join(home, 'profiles', 'desktop', 'state', 'ningbaiuse')
  const stores = makeDesktopSyncStores({ home, owner, profile: 'desktop', sessionId: 'fixture', playScope: scope,
    assertOwner: async () => {}, alive: () => true })
  const remoteScope = makeDesktopSyncStores({ home, owner, profile: 'desktop', sessionId: 'fixture', playScope: otherScope,
    assertOwner: async () => {}, alive: () => true })
  try {
    await mkdir(playRoot, { recursive: true })
    await writeFile(join(playRoot, identifier(['storage'])), 'Fixture unavailable directory.')
    const rows = [{ scope, id, play }]
    assert.deepEqual(await (await remoteScope.plays.prepare(rows))(), { added: 0, skipped: 1 })
    await assert.rejects(stores.plays.prepare(rows), /Replay storage is unavailable/u)
  } finally {
    await Promise.all([stores.close(), remoteScope.close()])
    await rm(home, { recursive: true, force: true })
  }
})
