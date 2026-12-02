import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PrivateAppStore } from '@ningbainb/dsh-chat-artifacts'
import { makeDesktopSyncStores } from '../src/sync/stores.mjs'
import { parseSyncDestination, transferSyncBackup } from '../src/sync/transport.mjs'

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
