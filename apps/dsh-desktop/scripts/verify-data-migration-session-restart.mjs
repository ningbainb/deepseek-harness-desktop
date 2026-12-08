import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, parse, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { DESKTOP_DATA_LOCATION_FILE, readDesktopDataLocation, writeDesktopDataLocation } from '../src/desktop-data-location.mjs'
import { createDesktopDataMigration } from '../src/desktop-data-migration.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc, rpcResult } from './runtime-rpc-fixture.mjs'

const appDir = dirname(import.meta.dirname)
const mainEntry = join(appDir, 'src', 'main.mjs')
const script = fileURLToPath(import.meta.url)
const prefix = 'dsh-data-migration-session-'
const require = createRequire(import.meta.url)
const runtimeManifest = require.resolve('@deepseek-ai/dsh/package.json')
const runtimeVersion = JSON.parse(await readFile(runtimeManifest, 'utf8')).version
const runtime = createRequire(runtimeManifest)
const base = createRequire(runtime.resolve('@deepseek-ai/dsh-base/package.json'))
const sdk = (resolver, name) => import(pathToFileURL(resolver.resolve(name)).href)
const run = promisify(execFile)
const marker = 'Synthetic session history retained across Desktop data directory migration.'

function providerPath(backend) {
  assert.ok(['jsonl', 'sqlite'].includes(backend))
  const resolveProvider = backend === 'jsonl' ? base : runtime
  const name = `@deepseek-ai/dsh-session-persistence-${backend}`
  assert.equal(resolveProvider(`${name}/package.json`).version, runtimeVersion)
  return pathToFileURL(resolveProvider.resolve(name)).href
}

async function runSdkFixture(backend, action, id, messageId) {
  assert.ok(process.versions.electron)
  const isolatedHome = await realpath(homedir())
  const root = dirname(isolatedHome)
  assert.equal(basename(isolatedHome), 'os-home')
  assert.match(basename(root), /^dsh-data-migration-session-[^\\/]+$/u)
  assert.equal(await realpath(tmpdir()), join(root, 'temp'))
  assert.ok(['seed', 'source', 'target', 'inaccessible-target'].includes(action))
  const home = join(root, action.endsWith('target') ? 'target' : 'source')
  const workspace = join(root, 'workspace')
  const [cordis, session, provider] = await Promise.all([
    sdk(base, '@deepseek-ai/cordis'), sdk(base, '@deepseek-ai/dsh-session'), import(providerPath(backend)),
  ])
  const context = new cordis.Context()
  let result
  try {
    await context.plugin(provider, { root: join(home, 'sessions') })
    const persistence = context.sessionPersistence
    if (action === 'seed') {
      const createdAt = Date.UTC(2026, 0, 1)
      const header = session.buildSessionHeader(id, { cwd: workspace, createdAt, delegationDepth: 0 })
      const events = [
        { type: 'permission/preset', data: { preset: 'standard' } },
        { type: 'session/end-seed', data: {} },
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'user/message', surfaceOp: 'append', data: { id: messageId, role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: marker }] } },
        { type: 'step/end', data: { turn: 1, step: 1 } },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ].map((row, seq) => ({ ...row, seq, time: createdAt + seq }))
      const writer = await persistence.create(header)
      try {
        await writer.append(events)
        await writer.flush()
      } finally { await writer.close() }
      result = { events }
    }
    const listed = (await persistence.list()).filter(item => item.header.id === id)
    assert.equal(listed.length, 1, 'published SDK lists the fixture ID exactly once')
    if (action === 'inaccessible-target') {
      const code = 'SESSION_STORAGE_IDENTITY'
      await assert.rejects(() => persistence.stat(id), { code })
      await assert.rejects(() => persistence.open(id, 'read'), { code })
      result = { id, stat: code, open: code }
    } else {
      assert.ok(await persistence.stat(id), 'published SDK can stat the stored fixture')
      const reader = await persistence.open(id, 'read')
      try {
        assert.equal(reader.header.id, id)
        assert.equal(reader.header.cwd, workspace)
        const { events } = await reader.read()
        if (result) assert.deepEqual(events, result.events)
        result = { events }
      } finally { await reader.close() }
    }
  } finally { await context.fiber.dispose() }
  console.log(JSON.stringify(result))
}

async function waitFor(description, check, timeout = 60_000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}

async function verifyMigration(backend, temp, proxyOrigin) {
  const root = await realpath(await mkdtemp(join(temp, prefix)))
  assert.match(relative(temp, root), /^dsh-data-migration-session-[^\\/]+$/u)
  const source = join(root, 'source')
  const target = join(root, 'target')
  const profile = join(source, 'profiles', 'desktop')
  const userData = join(root, 'user-data')
  const osHome = join(root, 'os-home')
  const selection = join(userData, DESKTOP_DATA_LOCATION_FILE)
  const journal = join(userData, 'desktop-data-migration.json')
  const runtimeLog = join(userData, 'logs', 'runtime.log')
  const relaunch = join(root, 'relaunch-requested')
  const id = randomUUID()
  const messageId = randomUUID()
  const historyRequest = { address: { kind: 'session', sessionId: id }, maxMessages: 20 }
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(?:PATH|WINDIR|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|PATHEXT|PROGRAMFILES(?:\(X86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/iu.test(key))),
    HOME: osHome, USERPROFILE: osHome, HOMEDRIVE: parse(osHome).root.slice(0, 2), HOMEPATH: osHome.slice(2),
    APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
    TEMP: join(root, 'temp'), TMP: join(root, 'temp'), TMPDIR: join(root, 'temp'),
    DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
    DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
    DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED', CI: 'true', DO_NOT_TRACK: '1',
    HTTP_PROXY: proxyOrigin, HTTPS_PROXY: proxyOrigin, ALL_PROXY: proxyOrigin, NODE_USE_ENV_PROXY: '1',
    NO_PROXY: '127.0.0.1,localhost,::1,dsh.internal',
  }
  let app
  let child
  const readJournal = async () => JSON.parse(await readFile(journal, 'utf8'))
  const readSdk = async action => {
    const { stdout } = await run(electronPath, [script, '--sdk-fixture', backend, action, id, messageId], {
      cwd: root, windowsHide: true, timeout: 45_000, env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    })
    return JSON.parse(stdout.trim())
  }
  async function launch() {
    app = await electron.launch({ executablePath: electronPath, cwd: appDir, env, timeout: 180_000,
      args: [mainEntry, `--proxy-server=${proxyOrigin}`, '--proxy-bypass-list=127.0.0.1;localhost;[::1];dsh.internal',
        '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability', '--disable-sync', '--no-first-run'],
    })
    child = app.process()
    // The verifier owns each restart and keeps the original process's quit path.
    assert.equal(await app.evaluate(async ({ app }, relaunch) => {
      app.relaunch = () => process.getBuiltinModule('node:fs').writeFileSync(relaunch, 'requested\n')
      await app.whenReady()
      return app.getPath('userData')
    }, relaunch), userData)
  }
  async function close() {
    if (child?.exitCode === null && child.signalCode === null) await closeIsolatedElectron(app, { child })
    app = undefined
    child = undefined
  }
  async function openRuntimeSession() {
    const page = await app.firstWindow({ timeout: 180_000 })
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
    await page.locator('[data-dsh-frame]').waitFor({ timeout: 180_000 })
    const sessions = await rpc(page, 'session.list', {})
    assert.equal(sessions.items.filter(item => item.sessionId === id).length, 1, 'Desktop lists the fixture ID exactly once')
    return page
  }
  async function assertRuntimeHistory(events) {
    const history = await rpc(await openRuntimeSession(), 'session.events', historyRequest)
    assert.equal(history.hasMore, false)
    assert.deepEqual(history.records.map(row => row.event), events)
  }

  try {
    await Promise.all([profile, userData, osHome, env.APPDATA, env.LOCALAPPDATA, env.TEMP, join(root, 'workspace')]
      .map(path => mkdir(path, { recursive: true })))
    await seedPrimaryRuntimePermissionForTest({ userData })
    assert.equal(await writeDesktopDataLocation(userData, source), true)
    await writeFile(join(profile, 'cordis.patch.yml'), [
      '- id: workspace-controller', '  config:', `    documentsDirectory: ${JSON.stringify(join(osHome, 'Documents'))}`,
      ...(backend === 'sqlite' ? [
        '- id: session-persistence-jsonl', '  disabled: true',
        '- insert:', '    - id: data-migration-fixture-sqlite', `      name: ${JSON.stringify(providerPath(backend))}`,
        '      config:', "        root: !!js dshHomePath('sessions')",
      ] : []), '',
    ].join('\n'))
    const { events } = await readSdk('seed')
    await launch()
    await assertRuntimeHistory(events)
    await close()
    const previous = await readFile(selection)

    const migration = createDesktopDataMigration({ userData, choose: async () => target, confirm: async () => true,
      stop: async () => {}, restart: async () => {}, relaunch: async () => {} })
    const location = { home: source, source: 'persisted' }
    assert.equal(await migration.choose(location), target)
    assert.equal((await migration.preflight(location)).target, target)
    assert.deepEqual(await migration.execute(location), { accepted: true })
    const copied = await readJournal()
    assert.equal(copied.phase, 'ready-to-boot')
    assert.equal((await readDesktopDataLocation(userData)).home, target)
    if (backend === 'sqlite') {
      assert.deepEqual(await readSdk('inaccessible-target'), { id, stat: 'SESSION_STORAGE_IDENTITY', open: 'SESSION_STORAGE_IDENTITY' })
      console.log('The copied SQLite provider lists the original ID and rejects stat and open with SESSION_STORAGE_IDENTITY.')
    }

    await launch()
    const completed = await waitFor('Desktop migration to commit or roll back', async () => {
      const record = await readJournal()
      return ['complete', 'rolled-back'].includes(record.phase) && record
    }, 180_000)
    assert.equal(completed.id, copied.id)
    if (backend === 'sqlite' && completed.phase === 'complete') {
      const read = await rpcResult(await openRuntimeSession(), 'session.events', historyRequest)
      assert.equal(read?.ok, false, 'Desktop exposed the copied SQLite history')
      console.log(`Desktop committed the unreadable SQLite copy and still listed the session. Its history RPC returned ${read.error.code}.`)
    }
    assert.equal(completed.phase, backend === 'sqlite' ? 'rolled-back' : 'complete', `${backend} target decision`)
    if (backend === 'sqlite') {
      assert.deepEqual(await readFile(selection), previous, 'rollback restores the exact Home selection')
      await waitFor('the rejected target Electron process to exit', () => child.exitCode !== null || child.signalCode !== null)
      assert.equal(child.exitCode, 0)
      assert.equal(await readFile(relaunch, 'utf8'), 'requested\n')
      assert.match(await readFile(runtimeLog, 'utf8'), /Relocated session storage verification failed \(SESSION_STORAGE_IDENTITY\)/u)
      await close()
      await launch()
    }
    assert.equal((await readDesktopDataLocation(userData)).home, backend === 'sqlite' ? source : target)
    await assertRuntimeHistory(events)
    await close()
    assert.deepEqual(await readSdk('source'), { events })
    if (backend === 'jsonl') {
      assert.match(await readFile(runtimeLog, 'utf8'), /\[migration\] verified relocated session catalog count=[1-9]\d*/u)
      assert.deepEqual(await readSdk('target'), { events })
    }
    console.log(`Desktop read all ${events.length} original events from ${backend === 'sqlite' ? 'the restored SQLite source' : 'the committed JSONL target'}.`)
  } catch (error) {
    const log = await readFile(runtimeLog, 'utf8').catch(() => '')
    if (log) console.error(log.slice(-8_000))
    throw error
  } finally {
    await close()
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

assert.equal(process.platform, 'win32', 'This source E2E uses the installed Windows Electron')
const [action, ...args] = process.argv.slice(2)
if (action === '--sdk-fixture') {
  await runSdkFixture(...args)
} else {
  assert.equal(action, undefined, 'Run the verifier without arguments')
  const temp = await realpath(tmpdir())
  assert.equal(parse(temp).root.toLowerCase(), parse(appDir).root.toLowerCase(), 'Load the Windows test build environment first')
  const proxy = createServer((_request, response) => response.writeHead(403, { Connection: 'close' }).end())
  proxy.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'))
  try {
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    const origin = `http://127.0.0.1:${proxy.address().port}`
    await verifyMigration('jsonl', temp, origin)
    await verifyMigration('sqlite', temp, origin)
  } finally {
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
  }
}
