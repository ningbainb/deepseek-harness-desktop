import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, parse, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { COMMUNITY_HOME_MARKER } from '../src/community-home-migration.mjs'
import { DESKTOP_DISTRIBUTION_IDENTITY } from '../src/distribution-identity.mjs'
import { terminateChildProcessTree } from '../src/runtime-controller.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

assert.equal(process.platform, 'win32', 'This source E2E uses Windows native process termination')
const appDir = dirname(import.meta.dirname)
const main = join(appDir, 'src', 'main.mjs')
const temp = await realpath(tmpdir())
assert.equal(parse(temp).root.toLowerCase(), parse(appDir).root.toLowerCase(), 'Load the Windows test build environment first')
const root = await realpath(await mkdtemp(join(temp, 'dsh-evolution-home-migration-')))
assert.match(relative(temp, root), /^dsh-evolution-home-migration-[^\\/]+$/u)

const osHome = join(root, 'os-home')
const userData = join(root, 'user-data')
const legacyHome = join(osHome, '.dsh')
const targetHome = join(osHome, DESKTOP_DISTRIBUTION_IDENTITY.defaultHomeDirectoryName)
const markerPath = join(targetHome, COMMUNITY_HOME_MARKER)
const journalPath = join(userData, 'community-home-migration-v4.json')
const barrierPath = join(root, 'interruption.json')
const interruptEntry = join(root, 'interrupt.mjs')
const initialStates = ['DISCOVERED', 'PREFLIGHT_OK', 'SOURCE_QUIESCENT', 'SNAPSHOT_READY', 'INTENT_EXTRACTED', 'TARGET_PREPARED']
const completedStates = [...initialStates, 'PACKAGES_VALIDATED', 'DATA_VALIDATED', 'TARGET_HEALTHY', 'COMMITTED', 'CLEANUP_PENDING']
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const jsonBytes = value => `${JSON.stringify(value, null, 2)}\n`
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

async function waitFor(description, predicate, timeout = 90_000) {
  const deadline = Date.now() + timeout
  do {
    const result = await predicate()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}

const createdAt = Date.UTC(2026, 0, 1)
const principal = { id: randomUUID(), kind: 'local-profile', createdAt }
const memory = {
  id: randomUUID(), principalId: principal.id, scope: 'global',
  content: 'Synthetic Windows Community Home migration memory.', tags: ['migration-fixture'],
  pinned: true, source: 'explicit', createdAt, updatedAt: createdAt,
}
const memoryDirectory = join('memory', principal.id)
const ownershipPath = join('user-scope', 'ownership.json')
const seedOwnership = { version: 1, principals: [principal], devices: [], grants: [] }
const seeds = new Map([
  [COMMUNITY_HOME_MARKER, jsonBytes({ schemaVersion: 1, owner: 'deepseek-harness-community', health: 'verified' })],
  [join('user-scope', 'principal.json'), jsonBytes({ version: 1, principal })],
  [ownershipPath, jsonBytes({ ...seedOwnership, sessions: [] })],
  [join(memoryDirectory, 'memories.json'), jsonBytes({ version: 1, items: [memory] })],
])
const sourceHashes = Object.fromEntries([...seeds].map(([path, bytes]) => [path, sha256(bytes)]))

async function assertFixtureHashes(home, paths) {
  for (const path of paths) {
    assert.equal(sha256(await readFile(join(home, path))), sourceHashes[path], `Original bytes of ${join(home, path)}`)
  }
}

const isolatedEnv = {
  HOME: osHome, USERPROFILE: osHome, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
  DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'), TEMP: join(root, 'temp'),
}
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|(?:HTTP|HTTPS|ALL|NO)_PROXY$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(name))),
  ...isolatedEnv,
  HOMEDRIVE: parse(osHome).root.slice(0, 2), HOMEPATH: osHome.slice(2),
  TMP: isolatedEnv.TEMP, TMPDIR: isolatedEnv.TEMP, CI: 'true', DO_NOT_TRACK: '1',
  DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
  DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED',
}

// The first Electron process runs production migration through its regular entry point.
// Only the return to Desktop startup is held, after the journal and target are on disk.
const interruption = `
import assert from 'node:assert/strict'
import { rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { CommunityHomeMigration } from ${JSON.stringify(pathToFileURL(join(appDir, 'src', 'community-home-migration.mjs')).href)}
assert.equal(homedir(), ${JSON.stringify(osHome)})
assert.equal(process.env.DSH_HOME, undefined)
const prepare = CommunityHomeMigration.prototype.prepare
CommunityHomeMigration.prototype.prepare = async function () {
  assert.equal(this.sourceHome, ${JSON.stringify(legacyHome)})
  assert.equal(this.targetHome, ${JSON.stringify(targetHome)})
  assert.equal(this.journalPath, ${JSON.stringify(journalPath)})
  const result = await prepare.call(this)
  assert.equal(result.state, 'TARGET_PREPARED')
  assert.equal(result.migrated, true)
  assert.equal(result.classification, 'legacy-community')
  await writeFile(${JSON.stringify(`${barrierPath}.tmp`)}, JSON.stringify({ pid: process.pid, transactionId: result.transactionId }))
  await rename(${JSON.stringify(`${barrierPath}.tmp`)}, ${JSON.stringify(barrierPath)})
  await new Promise(() => setInterval(() => {}, 1_000))
}
await import(${JSON.stringify(pathToFileURL(main).href)})
`

let deniedRequests = 0
const proxy = createServer((_request, response) => {
  deniedRequests += 1
  response.writeHead(403, { Connection: 'close' }).end()
})
proxy.on('connect', (_request, socket) => {
  deniedRequests += 1
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
})

let interruptedChild
let app
let output = ''
console.log(`Windows Community Home migration evidence directory ${root}`)
try {
  await Promise.all(Object.values(isolatedEnv).map(path => mkdir(path, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  for (const [path, bytes] of seeds) {
    const filename = join(legacyHome, path)
    await mkdir(dirname(filename), { recursive: true })
    await writeFile(filename, bytes, { flag: 'wx' })
  }
  await writeFile(interruptEntry, interruption, { flag: 'wx' })

  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const proxyOrigin = `http://127.0.0.1:${proxy.address().port}`
  Object.assign(env, {
    HTTP_PROXY: proxyOrigin, HTTPS_PROXY: proxyOrigin, ALL_PROXY: proxyOrigin, NODE_USE_ENV_PROXY: '1',
    NO_PROXY: '127.0.0.1,localhost,::1,dsh.internal',
  })
  const chromiumArgs = [
    `--proxy-server=${proxyOrigin}`, '--proxy-bypass-list=127.0.0.1;localhost;[::1];dsh.internal',
    '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability', '--disable-sync', '--no-first-run',
  ]

  interruptedChild = spawn(electronPath, [interruptEntry, ...chromiumArgs], {
    cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let spawnError
  interruptedChild.once('error', error => { spawnError = error })
  for (const stream of [interruptedChild.stdout, interruptedChild.stderr]) {
    stream.on('data', data => { output = (output + data).slice(-24_000) })
  }
  const barrier = await waitFor('the durable TARGET_PREPARED interruption point', async () => {
    if (spawnError) throw spawnError
    assert.equal(interruptedChild.exitCode, null, 'Electron exited before reaching the barrier')
    try { return await readJson(barrierPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  })
  assert.equal(barrier.pid, interruptedChild.pid, 'The barrier identifies the owned test process')
  const preparedBytes = await readFile(journalPath)
  const prepared = JSON.parse(preparedBytes)
  const preparedMarker = await readJson(markerPath)
  assert.equal(prepared.id, barrier.transactionId)
  assert.equal(prepared.state, 'TARGET_PREPARED')
  assert.equal(prepared.classification, 'legacy-community')
  assert.equal(prepared.sourceHome, legacyHome)
  assert.equal(prepared.targetHome, targetHome)
  assert.deepEqual(prepared.history.map(entry => entry.state), initialStates)
  assert.equal(preparedMarker.transactionId, prepared.id)
  assert.equal(preparedMarker.health, 'pending')

  const interruptedPids = await ownedProcessIds(interruptedChild.pid)
  assert.equal(interruptedChild.exitCode, null)
  await terminateChildProcessTree(interruptedChild)
  await waitFor('the interrupted Electron process tree to exit', async () =>
    interruptedChild.exitCode !== null && await ownedProcessesStopped(interruptedPids), 15_000)
  assert.notEqual(interruptedChild.exitCode, 0, 'The migration process was forcibly interrupted')
  await writeFile(join(root, 'prepared-journal.json'), preparedBytes)
  assert.deepEqual(await readFile(journalPath), preparedBytes, 'The interrupted launch did not advance the journal')
  assert.deepEqual(await readJson(markerPath), preparedMarker)
  await assertFixtureHashes(legacyHome, seeds.keys())
  const copiedPaths = [...seeds.keys()].filter(path => path !== COMMUNITY_HOME_MARKER)
  await assertFixtureHashes(targetHome, copiedPaths)

  // Restart the real entry point directly with the same isolated Home and no barrier.
  app = await electron.launch({ executablePath: electronPath, args: [main, ...chromiumArgs], cwd: appDir, env, timeout: 180_000 })
  const restartedPid = app.process().pid
  const page = await app.firstWindow({ timeout: 180_000 })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
  await page.locator('[data-dsh-frame]').waitFor({ timeout: 180_000 })
  const committed = await waitFor('the recovered migration to commit', async () => {
    const journal = await readJson(journalPath)
    return journal.state === 'CLEANUP_PENDING' ? journal : undefined
  }, 30_000)

  assert.equal(committed.id, prepared.id, 'The normal restart continued the same migration transaction')
  assert.equal(committed.sourceRetained, true)
  assert.equal(committed.manualRecoveryRequired, false)
  assert.deepEqual(committed.history.map(entry => entry.state), completedStates)
  assert.deepEqual(committed.history.slice(0, initialStates.length), prepared.history)
  assert.equal(committed.history.find(entry => entry.state === 'TARGET_HEALTHY').runtimeHealthVerified, true)
  const verifiedMarker = await readJson(markerPath)
  assert.equal(verifiedMarker.health, 'verified')
  assert.equal(verifiedMarker.transactionId, prepared.id)

  const runtimeMemory = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-memory/items?view=manage&refresh=1')
    return { status: response.status, body: await response.json() }
  })
  assert.equal(runtimeMemory.status, 200)
  assert.equal(runtimeMemory.body.ok, true)
  const recovered = runtimeMemory.body.items.find(item => item.id === memory.id)
  assert.equal(recovered?.content, memory.content)
  assert.equal(recovered.scope, memory.scope)
  assert.deepEqual(recovered.tags, memory.tags)

  const restartedPids = await ownedProcessIds(restartedPid)
  await closeIsolatedElectron(app)
  app = undefined
  await waitFor('the restarted Electron process tree to exit', () => ownedProcessesStopped(restartedPids), 15_000)
  const database = new DatabaseSync(join(targetHome, memoryDirectory, 'memories.v1.sqlite'), { readOnly: true })
  try {
    assert.deepEqual(JSON.parse(database.prepare('SELECT payload FROM memory_snapshot WHERE id = 1').get().payload).items, [memory])
  } finally {
    database.close()
  }
  await assertFixtureHashes(legacyHome, seeds.keys())
  await assertFixtureHashes(targetHome, copiedPaths.filter(path => path !== ownershipPath))
  // Normal UI startup may create sessions owned by the copied local principal.
  const { sessions, ...ownership } = await readJson(join(targetHome, ownershipPath))
  assert.deepEqual(ownership, seedOwnership)
  assert.ok(Array.isArray(sessions) && sessions.every(item => item.createdByPrincipalId === principal.id))

  await writeFile(join(root, 'evidence.json'), jsonBytes({
    passed: true, platform: process.platform, transactionId: committed.id,
    interruptedPids, interruptionExitCode: interruptedChild.exitCode, restartedPid,
    journalStates: committed.history.map(entry => entry.state), runtimeHealthVerified: true,
    sourceHashes, runtimeMemoryId: recovered.id, deniedRequests,
  }))
  console.log(`Resumed Community Home transaction ${committed.id} after forced Windows process termination and read migrated memory through the source Runtime.`)
} catch (error) {
  if (output) await writeFile(join(root, 'interrupted-electron.log'), output)
  throw error
} finally {
  try {
    if (interruptedChild?.pid && interruptedChild.exitCode === null) await terminateChildProcessTree(interruptedChild)
    if (app) await closeIsolatedElectron(app)
  } finally {
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
  }
}
