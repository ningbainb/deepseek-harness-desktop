import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decryptSyncSnapshot, encryptSyncSnapshot, SYNC_DOMAINS } from '../src/sync/envelope.mjs'
import { EncryptedSyncService } from '../src/sync/service.mjs'
import { parseSyncDestination, signedS3Headers } from '../src/sync/transport.mjs'

const passphrase = 'only a synthetic backup passphrase'
const snapshot = { memory: [{ text: 'fixture memory' }], plays: [], apps: [] }

test('encrypts with fresh randomness and rejects tampering, wrong passphrases and extra domains', async () => {
  const a = await encryptSyncSnapshot(snapshot, passphrase)
  const b = await encryptSyncSnapshot(snapshot, passphrase)
  assert.notDeepEqual(a, b)
  assert.equal(a.includes(Buffer.from('fixture memory')), false)
  assert.deepEqual(await decryptSyncSnapshot(a, passphrase), snapshot)
  await assert.rejects(decryptSyncSnapshot(a, 'a different fixture passphrase'), { code: 'authentication-failed' })
  a[a.length - 1] ^= 1
  await assert.rejects(decryptSyncSnapshot(a, passphrase), { code: 'authentication-failed' })
  await assert.rejects(encryptSyncSnapshot({ ...snapshot, settings: [] }, passphrase), { code: 'invalid-snapshot' })
})

test('excludes credential-bearing data even inside allowed domains', async () => {
  for (const value of [
    { authorization: 'example' },
    { key: 'awsSecretAccessKey', value: ['example'] },
    { text: 'api_key=syntheticsecret' },
    { text: 'https://username:password@localhost/' },
  ]) {
    await assert.rejects(encryptSyncSnapshot({ ...snapshot, apps: [value] }, passphrase), { code: 'secret-detected' })
  }
  await assert.rejects(encryptSyncSnapshot({ ...snapshot, memory: [{ text: 'opaque fixture xyz123' }] },
    passphrase, ['xyz123']), { code: 'secret-detected' })
})

test('permits only an exact HTTPS backup object and creates S3 signed headers', () => {
  const url = 'https://127.0.0.1:8443/bucket/device-one.dshsync'
  const destination = parseSyncDestination({ kind: 's3', url, region: 'us-east-1' })
  const headers = signedS3Headers('GET', destination, {
    accessKeyId: 'EXAMPLEACCESSKEY', secretAccessKey: 'synthetic-key-material', sessionToken: 'fixture-token',
  }, undefined, new Date('2013-05-24T00:00:00.000Z'))
  assert.equal(headers['x-amz-security-token'], 'fixture-token')
  assert.equal(headers['x-amz-date'], '20130524T000000Z')
  assert.match(headers.authorization, /EXAMPLEACCESSKEY\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[a-f\d]{64}$/u)
  for (const bad of ['http://127.0.0.1/a.dshsync', 'https://u:p@localhost/a.dshsync',
    'https://localhost/a.dshsync?token=x', 'https://localhost/../a.dshsync', 'https://localhost/a.dshsync#x',
    'https://localhost/a%2Fb.dshsync', 'https://localhost/a.dshsync/', 'https://localhost/']) {
    assert.throws(() => parseSyncDestination({ kind: 'webdav', url: bad }), { code: 'invalid-destination' })
  }
})

test('uses only an authenticated ciphertext round trip after explicit consent', async (t) => {
  let archive
  const operations = []
  const server = createServer(async (req, res) => {
    operations.push([req.method, req.url, req.headers.authorization, req.headers['if-none-match']])
    if (req.method === 'PUT') {
      archive = Buffer.concat(await Array.fromAsync(req))
      res.writeHead(201).end()
    } else res.writeHead(200).end(archive)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))

  const restored = {}
  const decisions = []
  let allow = false
  const stores = Object.fromEntries(SYNC_DOMAINS.map(domain => [domain, {
    read: async () => snapshot[domain],
    prepare: async (rows) => async () => { restored[domain] = rows; return { added: rows.length, skipped: 0 } },
  }]))
  const destination = { kind: 'webdav', url: 'https://127.0.0.1/owner/device-one.dshsync' }
  const credentials = { username: 'fixture', password: 'synthetic-fixture-password' }
  const args = { destination, credentials, passphrase }
  const service = new EncryptedSyncService({
    stores, confirm: async (intent) => { decisions.push(intent); return allow },
    request: (url, init) => {
      assert.equal(url, destination.url)
      assert.equal(init.redirect, 'error')
      return fetch(new URL(new URL(url).pathname, `http://127.0.0.1:${server.address().port}`), init)
    },
  })
  assert.deepEqual(await service.backup(args), { status: 'cancelled' })
  assert.equal(operations.length, 0)
  allow = true
  assert.equal((await service.backup(args)).status, 'backed-up')
  assert.equal(archive.includes(Buffer.from('fixture memory')), false)
  assert.deepEqual(await decryptSyncSnapshot(archive, passphrase), snapshot)
  assert.equal(archive.includes(Buffer.from(credentials.password)), false)
  allow = false
  assert.deepEqual(await service.restore(args), { status: 'cancelled' })
  assert.deepEqual(restored, {})
  allow = true
  assert.equal((await service.restore(args)).status, 'restored')
  assert.deepEqual(restored, snapshot)
  assert.deepEqual(operations.map(([method, path, , conditional]) => [method, path, conditional]), [
    ['PUT', '/owner/device-one.dshsync', '*'], ['GET', '/owner/device-one.dshsync', undefined],
    ['GET', '/owner/device-one.dshsync', undefined],
  ])
  assert.ok(operations.every(([, , auth]) => auth === 'Basic ' + Buffer.from('fixture:synthetic-fixture-password').toString('base64')))
  assert.ok(decisions.every(intent => !JSON.stringify(intent).includes(credentials.password)))
})

test('validates every restore domain before writes and serializes sync operations', async () => {
  const archive = await encryptSyncSnapshot(snapshot, passphrase)
  let unblock
  let markStarted
  let commits = 0
  const started = new Promise(resolve => { markStarted = resolve })
  const service = new EncryptedSyncService({
    stores: Object.fromEntries(SYNC_DOMAINS.map(domain => [domain, {
      read: async () => [],
      prepare: async () => {
        if (domain === 'apps') throw new Error('Invalid local app data')
        return async () => { commits += 1; return { added: 0, skipped: 0 } }
      },
    }])),
    confirm: async () => { throw new Error('No consent prompt for invalid snapshot') },
    request: async () => {
      markStarted()
      await new Promise(resolve => { unblock = resolve })
      return new Response(archive)
    },
  })
  const args = { destination: { kind: 'webdav', url: 'https://127.0.0.1/fixture.dshsync' },
    credentials: { username: 'fixture', password: 'synthetic-fixture-password' }, passphrase }
  const pending = service.restore(args)
  await started
  await assert.rejects(service.backup(args), { code: 'busy' })
  unblock()
  await assert.rejects(pending, { code: 'invalid-store-data' })
  assert.equal(commits, 0)
})

test('sends signed S3 requests only to the configured object and refuses redirects', async (t) => {
  const requests = []
  const secret = 'synthetic-s3-secret'
  const server = createServer(async (req, res) => {
    const body = Buffer.concat(await Array.fromAsync(req))
    requests.push({ path: req.url, method: req.method, headers: req.headers, body })
    res.writeHead(307, { location: '/different-object.dshsync' }).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const destination = { kind: 's3', url: 'https://127.0.0.1/bucket/fixture.dshsync', region: 'us-east-1' }
  const credentials = { accessKeyId: 'EXAMPLEACCESSKEY', secretAccessKey: secret }
  const service = new EncryptedSyncService({
    stores: Object.fromEntries(SYNC_DOMAINS.map(domain => [domain, { read: async () => snapshot[domain], prepare: async () => {} }])),
    confirm: async () => true,
    request: (url, options) => {
      assert.equal(url, destination.url)
      return fetch(new URL(new URL(url).pathname, 'http://127.0.0.1:' + server.address().port), options)
    },
  })
  await assert.rejects(service.backup({ destination, credentials, passphrase }), { code: 'remote-unreachable' })
  assert.equal(requests.length, 1)
  const [{ path, method, headers, body }] = requests
  assert.equal(path, '/bucket/fixture.dshsync')
  assert.equal(method, 'PUT')
  assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=EXAMPLEACCESSKEY\//u)
  assert.equal(headers['x-amz-content-sha256'], createHash('sha256').update(body).digest('hex'))
  assert.equal(JSON.stringify(headers).includes(secret), false)
  assert.deepEqual(await decryptSyncSnapshot(body, passphrase), snapshot)
})

test('Desktop IPC confines credentials to the registered native dialog and rechecks Runtime generation', async (t) => {
  let compatLoads = 0
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === '@ningbainb/dsh-desktop-compat') compatLoads++
    return nextResolve(specifier, context)
  } })
  t.after(() => hooks.deregister())
  const { registerDesktopEncryptedSync } = await import('../src/sync/desktop.mjs')
  const { DesktopSurfaceRegistry } = await import('../src/desktop-surfaces.mjs')
  const { DESKTOP_SURFACES } = await import('../src/desktop-contract.mjs')
  const home = await mkdtemp(join(tmpdir(), 'dsh-sync-ipc-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const handlers = new Map()
  const surfaces = new DesktopSurfaceRegistry()
  const main = new EventEmitter()
  main.isDestroyed = () => false
  main.mainFrame = { url: 'dsh-runtime://app/conversation/session-fixture' }
  const authorityRequests = []
  const runtime = {
    profileName: 'desktop',
    status: { state: 'ready', pid: 1, url: 'dsh-runtime://app' },
    getWorkspaceFileOpenToken: () => '1'.repeat(43),
    async fetch(url, options) {
      authorityRequests.push({ url: url.href, body: JSON.parse(options.body) })
      return Response.json({ ok: true, owner: 'owner-fixture' })
    },
  }
  let nativeWindow
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = new EventEmitter()
      this.webContents.mainFrame = {}
      this.webContents.setWindowOpenHandler = () => {}
      nativeWindow = this
    }
    async loadFile() {}
    show() {}
    isDestroyed() { return false }
    destroy() { this.emit('closed') }
  }
  surfaces.register(main, DESKTOP_SURFACES.MAIN)
  const dispose = registerDesktopEncryptedSync({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    BrowserWindow: Window, surfaces, mainWindow: { webContents: main }, getRuntime: () => runtime, getHome: () => home,
    dialog: { showMessageBox: () => assert.fail('Confirmation must occur only with current owner') },
  })
  t.after(dispose)
  const open = handlers.get('desktop:encrypted-sync-open')
  const submit = handlers.get('desktop:encrypted-sync-submit')
  const openEvent = { sender: main, senderFrame: main.mainFrame }
  assert.equal(await open({ ...openEvent, senderFrame: {} }, 'session-fixture'), false)
  assert.equal(compatLoads, 0)
  assert.equal(await open(openEvent, 'session-fixture'), true)
  assert.equal(compatLoads, 0, 'opening Sync must not evaluate the complete host plugin in Electron')
  assert.equal(nativeWindow.options.webPreferences.sandbox, true)
  assert.equal(nativeWindow.options.webPreferences.contextIsolation, true)
  assert.equal(nativeWindow.options.webPreferences.nodeIntegration, false)
  const request = { operation: 'backup', passphrase, credentials: { username: 'fixture', password: 'synthetic-credential' } }
  assert.equal((await submit(openEvent, request)).status, 'error')
  nativeWindow.webContents.mainFrame.url = new URL('../src/sync/dialog.html', import.meta.url).href
  runtime.status = { ...runtime.status, pid: 2 }
  const result = await submit({ sender: nativeWindow.webContents, senderFrame: nativeWindow.webContents.mainFrame }, request)
  assert.equal(result.code, 'owner-unavailable')
  assert.deepEqual(authorityRequests, [{ url: 'dsh-runtime://app/desktop/encrypted-sync-scope', body: { sessionId: 'session-fixture' } }])
  nativeWindow.destroy()
  nativeWindow = undefined

  const restarting = open(openEvent, 'session-fixture')
  runtime.status.pid++
  assert.equal(await restarting, false)
  assert.equal(authorityRequests.length, 1, 'do not send credentials after a Runtime change during home resolution')
  assert.equal(nativeWindow, undefined)

  const loading = Promise.withResolvers()
  Window.prototype.loadFile = async () => {
    loading.resolve()
    await Promise.resolve()
  }
  const navigating = open(openEvent, 'session-fixture')
  await loading.promise
  main.mainFrame = { ...main.mainFrame }
  assert.equal(await navigating, false)
  assert.equal(await open({ sender: main, senderFrame: main.mainFrame }, 'session-fixture'), true)
  nativeWindow.destroy()
  nativeWindow = undefined

  const closing = open({ sender: main, senderFrame: main.mainFrame }, 'session-fixture')
  dispose()
  assert.equal(await closing, false)
  assert.equal(nativeWindow, undefined)
})

test('backup adapters round-trip the authorized datasets and compare-and-add on retry', async (t) => {
  const { makeDesktopSyncStores } = await import('../src/sync/stores.mjs')
  const { createMemoryItem, MEMORY_SCHEMA_VERSION, MemoryStore } = await import('@ningbainb/dsh-memory')
  const { PrivateAppStore } = await import('@ningbainb/dsh-chat-artifacts')
  const { NingbaiusePlayStore } = await import('@ningbainb/dsh-desktop-compat')
  const root = await mkdtemp(join(tmpdir(), 'dsh-sync-stores-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sourceHome = await mkdtemp(join(root, 'source-'))
  const targetHome = await mkdtemp(join(root, 'target-'))
  const playRoot = home => join(home, 'profiles', 'desktop', 'state', 'ningbaiuse')
  const memory = new MemoryStore({ rootDir: join(sourceHome, 'memory'), storage: 'sqlite' })
  const apps = new PrivateAppStore(join(sourceHome, 'private-apps', 'apps.v1.sqlite'))
  const plays = new NingbaiusePlayStore(playRoot(sourceHome))
  const owner = 'first-owner'
  const playScope = 'a'.repeat(64)
  try {
    const item = { scope: 'global', principalId: owner, source: 'explicit', createdAt: 1, updatedAt: 1 }
    await memory.save(owner, {
      version: MEMORY_SCHEMA_VERSION,
      items: [
        createMemoryItem({ ...item, id: 'global-memory', content: 'sync this memory' }),
        createMemoryItem({ ...item, scope: 'workspace', workspaceId: 'other-workspace', id: 'other-memory', content: 'out of scope' }),
      ],
    })
    const { card } = await apps.create(owner, { kind: 'ledger', title: 'Fixture ledger' })
    await apps.pin(owner, card.appId, true)
    await apps.storage(owner, card.appId, 'set', { key: 'amount', value: 42 })
    await apps.create('other-owner', { kind: 'ledger', title: 'Different owner' })
    await apps.mcpStorage(owner, 'mcp_' + '1'.repeat(64), 'set', { key: 'opaque', value: 'other storage' })
    const fields = { surface: 'b'.repeat(64), status: 'c'.repeat(64), group: 'd'.repeat(64), control: 'e'.repeat(64) }
    const play = { version: 1, driver: 'playwright', surface: fields.surface, status: fields.status,
      steps: [{ group: fields.group, control: fields.control, action: 'click' }], locators: { [fields.group]: { [fields.control]: 'f'.repeat(64) } } }
    const playId = createHmac('sha256', playScope)
      .update(JSON.stringify([1, play.driver, play.surface, play.status, play.steps])).digest('hex').slice(0, 32)
    await plays.write(playScope, playId, play, () => true)
    await writeFile(join(sourceHome, 'settings.yaml'), 'fixtureValue: never included')
  } finally {
    await memory.close()
    await apps.close()
  }
  const scope = { profile: 'desktop', sessionId: 'conversation', workspaceId: 'workspace',
    assertOwner: async () => {}, alive: () => true }
  const source = makeDesktopSyncStores({ ...scope, home: sourceHome, owner, playScope })
  const target = makeDesktopSyncStores({ ...scope, home: targetHome, owner: 'second-owner', playScope })
  const mismatched = makeDesktopSyncStores({ ...scope, home: targetHome, owner: 'second-owner', playScope: '0'.repeat(64) })
  try {
    const rows = Object.fromEntries(await Promise.all(SYNC_DOMAINS.map(async domain => [domain, await source[domain].read()])))
    assert.deepEqual(rows.memory.map(row => row.id), ['global-memory'])
    assert.equal(rows.memory[0].principalId, undefined)
    assert.equal(rows.plays.length, 1)
    assert.equal(rows.apps.length, 1)
    assert.equal(rows.apps[0].pinned, true)
    assert.deepEqual(rows.apps[0].bundle.entries, [{ key: 'amount', value: 42 }])
    assert.deepEqual(await (await mismatched.plays.prepare(rows.plays))(), { added: 0, skipped: 1 })
    for (const domain of SYNC_DOMAINS) {
      assert.deepEqual(await (await target[domain].prepare(rows[domain]))(), { added: 1, skipped: 0 })
      assert.deepEqual(await (await target[domain].prepare(rows[domain]))(), { added: 0, skipped: 1 })
      assert.deepEqual(await target[domain].read(), rows[domain])
    }

    const [folder] = await readdir(playRoot(targetHome))
    const localPlay = join(playRoot(targetHome), folder, rows.plays[0].id + '.dshplay')
    await writeFile(localPlay, 'incomplete local record')
    const envelope = await encryptSyncSnapshot(rows, passphrase)
    const sync = new EncryptedSyncService({ stores: target, confirm: async () => true,
      request: async () => new Response(envelope, { status: 200 }) })
    const args = { destination: { kind: 'webdav', url: 'https://backup.example/fixture.dshsync' },
      credentials: { username: 'fixture', password: 'synthetic-password' }, passphrase }
    await assert.rejects(sync.restore(args), error => error.code === 'restore-incomplete'
      && error.details?.failedDomain === 'plays' && error.details?.domains?.memory?.skipped === 1 && !Object.hasOwn(error.details.domains, 'plays'))
    assert.equal(await readFile(localPlay, 'utf8'), 'incomplete local record')
    await unlink(localPlay)
    assert.deepEqual((await sync.restore(args)).domains, {
      memory: { added: 0, skipped: 1 }, plays: { added: 1, skipped: 0 }, apps: { added: 0, skipped: 1 },
    })
    assert.deepEqual(await target.plays.read(), rows.plays)
  } finally {
    await Promise.all([source.close(), target.close(), mismatched.close()])
  }
})
