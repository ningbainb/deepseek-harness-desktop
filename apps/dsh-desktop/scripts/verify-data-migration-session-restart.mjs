import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { DESKTOP_DATA_LOCATION_FILE, readDesktopDataLocation, writeDesktopDataLocation } from '../src/desktop-data-location.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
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
  assert.ok(['seed', 'source', 'target', 'seed-target', 'inaccessible-target'].includes(action))
  const home = join(root, action.endsWith('target') ? 'target' : 'source')
  const workspace = join(root, 'workspace')
  const dataPackage = '@deepseek-ai/dsh-session-data-persisted'
  assert.equal(base(`${dataPackage}/package.json`).version, runtimeVersion)
  const [cordis, session, sessionData, provider] = await Promise.all([
    sdk(base, '@deepseek-ai/cordis'), sdk(base, '@deepseek-ai/dsh-session'), sdk(base, dataPackage), import(providerPath(backend)),
  ])
  const context = new cordis.Context()
  let result
  try {
    await context.plugin(provider, { root: join(home, 'sessions') })
    await context.plugin(sessionData.PersistedSessionDataService)
    const persistence = context.sessionPersistence
    if (action === 'seed' || action === 'seed-target') {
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
      // Use the RC1 provider for the exact seed. Restoring a live Session
      // here would add a resume marker to this recorded migration witness.
      const writer = await context.sessionData.create(header, { seed: events })
      try { await writer.flush() } finally { await writer.close() }
      result = { events }
    }
    const catalog = (await persistence.list()).map(item => item.header.id).sort()
    assert.equal(catalog.filter(item => item === id).length, 1, 'published SDK lists the fixture ID exactly once')
    if (action === 'inaccessible-target') {
      const code = 'SESSION_STORAGE_IDENTITY'
      await assert.rejects(() => persistence.stat(id), { code })
      await assert.rejects(() => persistence.open(id, 'read'), { code })
      await assert.rejects(() => context.sessionData.open(id, { mode: 'read' }), { code })
      result = { id, stat: code, open: code }
    } else {
      const stored = await persistence.stat(id)
      assert.ok(stored, 'published SDK can stat the stored fixture')
      const reader = await persistence.open(id, 'read')
      try {
        assert.equal(reader.header.id, id)
        assert.equal(reader.header.cwd, workspace)
        const { events } = await reader.read()
        if (result) assert.deepEqual(events, result.events)
        const data = await context.sessionData.open(id, { mode: 'read' })
        assert.equal(data.persistedEventCount, events.length)
        assert.deepEqual(await data.readEvents(), events, 'persisted RC1 replay must match the physical event stream')
        result = { events, catalog, location: stored.location }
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

async function verifyMigration(backend, temp, proxyOrigin, { replaceSession = false } = {}) {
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
  const makeSession = () => ({ id: randomUUID(), messageId: randomUUID() })
  const first = makeSession()
  const replaced = replaceSession ? makeSession() : undefined
  const replacement = replaceSession ? makeSession() : undefined
  const originals = replaced ? [first, replaced] : [first]
  const fixtureIds = new Set([...originals, ...(replacement ? [replacement] : [])].map(session => session.id))
  const shouldRollBack = backend === 'sqlite' || replaceSession
  const historyRequest = sessionId => ({ address: { kind: 'session', sessionId }, maxMessages: 20 })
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
  let launchNumber = 0
  let relaunchRequest
  const owned = new Set()
  const readJournal = async () => {
    try { return JSON.parse(await readFile(journal, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const readSdk = async (action, { id, messageId } = first) => {
    const { stdout } = await run(electronPath, [script, '--sdk-fixture', backend, action, id, messageId], {
      cwd: root, windowsHide: true, timeout: 45_000, env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    })
    return JSON.parse(stdout.trim())
  }
  async function captureProcesses() {
    for (const pid of await ownedProcessIds(child.pid)) owned.add(pid)
  }

  async function launch() {
    launchNumber += 1
    relaunchRequest = relaunch + '-' + launchNumber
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
    }, relaunchRequest), userData)
    await captureProcesses()
  }
  async function close() {
    try {
      if (child?.exitCode === null && child.signalCode === null) await closeIsolatedElectron(app, { child })
    } finally {
      if (owned.size) await waitFor('owned Electron processes to exit', () => ownedProcessesStopped([...owned]), 30_000)
      owned.clear()
    }
    app = undefined
    child = undefined
  }
  async function openRuntimePage() {
    const page = await app.firstWindow({ timeout: 180_000 })
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
    await page.locator('[data-dsh-frame]').waitFor({ timeout: 180_000 })
    await captureProcesses()
    return page
  }
  async function assertRuntimeHistories(histories) {
    const page = await openRuntimePage()
    const sessions = await rpc(page, 'session.list', {})
    // The renderer creates its own live draft when opening an isolated Home.
    assert.deepEqual(sessions.items.map(item => item.sessionId).filter(id => fixtureIds.has(id)).sort(), [...histories.keys()].sort(),
      'Desktop lists exactly the expected fixture IDs')
    for (const [id, events] of histories) {
      const history = await rpc(page, 'session.events', historyRequest(id))
      assert.equal(history.hasMore, false)
      assert.deepEqual(history.records.map(row => row.event), events)
    }
    return page
  }

  async function waitForRelaunch() {
    await waitFor('Electron to exit for relaunch', () => child.exitCode !== null || child.signalCode !== null, 180_000)
    assert.equal(child.exitCode, 0)
    assert.equal(await readFile(relaunchRequest, 'utf8'), 'requested\n')
    await close()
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
    const sourceHistories = new Map()
    for (const session of originals) {
      const { events } = await readSdk('seed', session)
      sourceHistories.set(session.id, events)
    }
    await launch()
    const sourcePage = await assertRuntimeHistories(sourceHistories)
    // Extra JSON whitespace distinguishes restoring the original bytes from re-encoding the Home.
    const originalSelection = await readFile(selection, 'utf8')
    const previous = Buffer.from(`\n${originalSelection}\n`)
    await writeFile(selection, previous)
    await app.evaluate(({ dialog }, target) => {
      const choose = dialog.showOpenDialog.bind(dialog)
      const confirm = dialog.showMessageBox.bind(dialog)
      dialog.showOpenDialog = (window, options) => options?.properties?.includes('openDirectory')
        ? Promise.resolve({ canceled: false, filePaths: [target] }) : choose(window, options)
      dialog.showMessageBox = (window, options) => options?.detail?.includes(target)
        ? Promise.resolve({ response: 1, checkboxChecked: false }) : confirm(window, options)
    }, target)
    assert.equal(await sourcePage.evaluate(() => globalThis.dshDesktop.chooseDataMigration()), target)
    assert.equal((await sourcePage.evaluate(() => globalThis.dshDesktop.preflightDataMigration())).target, target)
    await sourcePage.evaluate(() => globalThis.dshDesktop.executeDataMigration()).then(result => {
      assert.deepEqual(result, { accepted: true })
    }, error => {
      if (!/has been closed/u.test(error.message)) throw error
    })
    const copied = await waitFor('Desktop to complete migration staging', async () => {
      const record = await readJournal()
      return record?.phase === 'ready-to-boot' && record
    }, 180_000)
    await waitForRelaunch()
    assert.equal((await readDesktopDataLocation(userData)).home, target)

    const targetHistories = new Map(sourceHistories)
    if (replaceSession) {
      const sourceCatalog = (await readSdk('source')).catalog
      const copiedSession = await readSdk('target', replaced)
      assert.deepEqual(copiedSession.catalog, sourceCatalog, 'staging copied the entire source catalog')
      assert.deepEqual(copiedSession.events, sourceHistories.get(replaced.id))
      assert.equal(copiedSession.location?.kind, 'jsonl')
      const sessionsRoot = join(target, 'sessions')
      assert.equal(await realpath(sessionsRoot), sessionsRoot)
      const artifact = await realpath(copiedSession.location.path)
      assert.equal(artifact, copiedSession.location.path)
      const artifactPath = relative(sessionsRoot, artifact)
      assert.ok(artifactPath && !isAbsolute(artifactPath) && artifactPath !== '..' && !artifactPath.startsWith('..' + sep),
        'replacement may remove only a session artifact in the isolated target')
      await unlink(artifact)
      const seeded = await readSdk('seed-target', replacement)
      targetHistories.delete(replaced.id)
      targetHistories.set(replacement.id, seeded.events)
      const alteredCatalog = [...sourceCatalog.filter(id => id !== replaced.id), replacement.id].sort()
      assert.deepEqual(seeded.catalog, alteredCatalog, 'the only catalog change is replacing B with C')
      assert.deepEqual((await readSdk('target', first)).events, sourceHistories.get(first.id))
      console.log('The staged JSONL copy listed both source IDs. The modified target SDK lists A and C and reads their histories.')
    }
    if (backend === 'sqlite') {
      assert.deepEqual(await readSdk('inaccessible-target'), {
        id: first.id, stat: 'SESSION_STORAGE_IDENTITY', open: 'SESSION_STORAGE_IDENTITY',
      })
      console.log('The copied SQLite provider lists the original ID and rejects stat and open with SESSION_STORAGE_IDENTITY.')
    }

    await launch()
    const completed = await waitFor('Desktop migration to commit or roll back', async () => {
      const record = await readJournal()
      return ['complete', 'rolled-back'].includes(record?.phase) && record
    }, 180_000)
    assert.equal(completed.id, copied.id)
    if (backend === 'sqlite' && completed.phase === 'complete') {
      const page = await openRuntimePage()
      const sessions = await rpc(page, 'session.list', {})
      assert.equal(sessions.items.filter(item => item.sessionId === first.id).length, 1)
      const read = await rpcResult(page, 'session.events', historyRequest(first.id))
      assert.equal(read?.ok, false, 'Desktop exposed the copied SQLite history')
      console.log(`Desktop committed the unreadable SQLite copy and still listed the session. Its history RPC returned ${read.error.code}.`)
    }
    if (replaceSession && completed.phase === 'complete') {
      const page = await assertRuntimeHistories(targetHistories)
      const read = await rpcResult(page, 'session.events', historyRequest(replaced.id))
      assert.equal(read?.ok, false, 'the committed target cannot read the original B session')
      assert.equal(read.error.code, 'session/not-found')
      console.log(`Desktop committed the A/C catalog and read A and C. The original B history RPC returned ${read.error.code}.`)
    }
    assert.equal(completed.phase, shouldRollBack ? 'rolled-back' : 'complete',
      replaceSession ? 'Desktop rejects a same-count target catalog with a missing original ID' : `${backend} target decision`)
    if (shouldRollBack) {
      assert.deepEqual(await readFile(selection), previous, 'rollback restores the exact Home selection')
      await waitForRelaunch()
      const failure = replaceSession ? 'DESKTOP_SESSION_CATALOG_MISMATCH' : 'SESSION_STORAGE_IDENTITY'
      const log = await readFile(runtimeLog, 'utf8')
      assert.ok(log.includes(`Relocated session storage verification failed (${failure})`),
        `target logged the expected relocation error ${failure}`)
      await launch()
    }
    assert.equal((await readDesktopDataLocation(userData)).home, shouldRollBack ? source : target)
    await assertRuntimeHistories(sourceHistories)
    await close()
    for (const session of originals) {
      const sdkSource = await readSdk('source', session)
      assert.deepEqual(sdkSource.catalog.filter(id => fixtureIds.has(id)), [...sourceHistories.keys()].sort())
      assert.deepEqual(sdkSource.events, sourceHistories.get(session.id))
    }
    if (!shouldRollBack) {
      assert.match(await readFile(runtimeLog, 'utf8'), /\[migration\] verified relocated session catalog count=[1-9]\d*/u)
      assert.deepEqual((await readSdk('target')).events, sourceHistories.get(first.id))
    }
    console.log(`Desktop read every original event across ${sourceHistories.size} sessions in the ${shouldRollBack ? 'restored source' : 'committed target'} (${backend}).`)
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
    await verifyMigration('jsonl', temp, origin, { replaceSession: true })
    await verifyMigration('jsonl', temp, origin)
    await verifyMigration('sqlite', temp, origin)
  } finally {
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
  }
}
