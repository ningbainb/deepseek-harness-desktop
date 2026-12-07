import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { _electron as electron } from 'playwright'
import { parseDocument } from 'yaml'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { fileSha256 } from './file-sha256-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'

const previousDesktopVersion = '6.2.3'
const launchTimeout = 600_000
const memoryItemsPath = '/api/dsh-memory/items'
const fixtureKey = 'DSH_LOCAL_SEARCH_FIXTURE_KEY'

function sameWindowsPath(left, right) {
  return isAbsolute(left ?? '') && resolve(left).toLowerCase() === resolve(right).toLowerCase()
}

function isStrictDescendant(parent, path) {
  const by = relative(parent, path)
  return by !== '' && by !== '..' && !by.startsWith('..' + sep) && !isAbsolute(by)
}

export async function inspectEvolutionPreviousDesktop(executable) {
  assert.equal(process.platform, 'win32', 'The round trip uses a native Windows Desktop binary')
  assert.ok(isAbsolute(executable ?? '') && /\.exe$/iu.test(executable), 'An absolute 6.2.3 executable path is required')
  const executablePath = await realpath(executable)
  const asarPath = await realpath(join(dirname(executablePath), 'resources', 'app.asar'))
  assert.ok(isStrictDescendant(dirname(executablePath), asarPath), 'The old application archive must belong to its executable')
  const [executableInfo, asarInfo] = await Promise.all([stat(executablePath), stat(asarPath)])
  assert.ok(executableInfo.isFile() && executableInfo.size > 0 && asarInfo.isFile() && asarInfo.size > 0)
  const [executableSha256, asarSha256] = await Promise.all([fileSha256(executablePath), fileSha256(asarPath)])
  return Object.freeze({
    executablePath, asarPath, executableSha256, asarSha256,
    executableBytes: executableInfo.size, asarBytes: asarInfo.size,
  })
}

async function isolatedEnvironment(environment, home, userData) {
  const [temp, isolatedHome, isolatedUserData] = await Promise.all([realpath(tmpdir()), realpath(home), realpath(userData)])
  const root = dirname(isolatedHome)
  assert.match(temp, /^d:[\\/]/iu, 'Dot-source scripts/use-build-env.ps1 first so isolated data stays on D:')
  assert.ok(isStrictDescendant(temp, root) && sameWindowsPath(dirname(isolatedUserData), root)
    && !sameWindowsPath(isolatedHome, isolatedUserData), 'Home and userData must be distinct siblings under the isolated build temp root')
  const [homeInfo, userDataInfo] = await Promise.all([stat(isolatedHome), stat(isolatedUserData)])
  assert.ok(homeInfo.isDirectory() && userDataInfo.isDirectory())
  const documents = join(root, 'documents')
  const patch = parseDocument(await readFile(join(isolatedHome, 'cordis.patch.yml'), 'utf8'))
  assert.equal(patch.errors.length, 0, 'The isolated Home patch must parse')
  const workspacePatches = patch.toJS()?.filter?.(row => row?.id === 'workspace-controller')
  assert.ok(workspacePatches?.length === 1 && sameWindowsPath(workspacePatches[0]?.config?.documentsDirectory, documents),
    'The first-use workspace must use the isolated Documents override')
  const profile = join(root, 'profile')
  const roaming = join(root, 'roaming')
  const local = join(root, 'local')
  const scratch = join(root, 'scratch')
  const agents = join(root, 'agents')
  await Promise.all([documents, profile, roaming, local, scratch, agents].map(path => mkdir(path, { recursive: true })))
  for (const path of [documents, profile, roaming, local, scratch, agents]) {
    assert.ok(isStrictDescendant(root, await realpath(path)), 'Every isolated writable path must stay inside the fixture root')
  }
  const env = { ...environment }
  const localKey = env[fixtureKey]
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|DEEPSEEK|OPENAI|ANTHROPIC|BAI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|NODE_USE_ENV_PROXY$|(?:HTTP|HTTPS|ALL|NO)_PROXY$)|(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)(?:_|$)/iu.test(key)) delete env[key]
  }
  if (localKey !== undefined) {
    assert.match(localKey, /^synthetic-[A-Za-z0-9-]+$/u, 'Only the synthetic fixture key may cross into the older Desktop')
    env[fixtureKey] = localKey
  }
  return {
    ...env, DSH_HOME: isolatedHome, DSH_DESKTOP_USER_DATA: isolatedUserData, DSH_AGENTS_HOME: agents,
    DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
    HOME: profile, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local,
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, NO_PROXY: '127.0.0.1,localhost',
  }
}

export async function launchEvolutionPreviousDesktop(artifact, { environment, home, userData }) {
  const current = await inspectEvolutionPreviousDesktop(artifact.executablePath)
  assert.deepEqual(current, artifact, 'The old executable and application archive must match their inspected identity')
  const env = await isolatedEnvironment(environment, home, userData)
  let app
  let page
  try {
    app = await electron.launch({
      executablePath: artifact.executablePath, args: [], cwd: dirname(artifact.executablePath), env, timeout: launchTimeout,
    })
    const proof = await app.evaluate(({ app }) => ({
      version: app.getVersion(), packaged: app.isPackaged, appPath: app.getAppPath(), executablePath: app.getPath('exe'),
      userData: app.getPath('userData'), home: process.env.DSH_HOME,
    }))
    assert.equal(proof.version, previousDesktopVersion)
    assert.equal(proof.packaged, true)
    assert.ok(sameWindowsPath(proof.executablePath, artifact.executablePath) && sameWindowsPath(proof.appPath, artifact.asarPath),
      'The native process must use the inspected legacy executable and application archive')
    assert.ok(sameWindowsPath(proof.home, env.DSH_HOME) && sameWindowsPath(proof.userData, env.DSH_DESKTOP_USER_DATA),
      'The native process must use this fixture’s isolated Home and userData')
    await useChineseFixtureLocale(app)
    page = await app.firstWindow({ timeout: launchTimeout })
    await dismissFirstRunModelChooserWhenShown(page)
    for (const [selector, name] of [
      ['#dsh-desktop-release-guide[data-open="true"]', /^(?:开始使用|Get started|关闭|Close|×)$/u],
      ['#dsh-desktop-star-prompt[data-open="true"]', /^(?:先继续使用|Continue for now|关闭|Close|×)$/u],
    ]) {
      await page.addLocatorHandler(page.locator(selector), async overlay => {
        await overlay.getByRole('button', { name }).first().click()
      })
    }
    await page.waitForURL(/^(?:dsh-runtime:\/\/app\/|http:\/\/127\.0\.0\.1:\d+\/)/u, { timeout: launchTimeout })
    await page.locator('[data-dsh-frame]').waitFor({ state: 'visible', timeout: launchTimeout })
    await dismissRuntimeOnboarding(page)
    return { app, page, proof: { ...proof, executableSha256: artifact.executableSha256, asarSha256: artifact.asarSha256 } }
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: join(env.DSH_DESKTOP_USER_DATA, 'previous-desktop-failure.png'), timeout: 5_000 }).catch(() => {})
    }
    try { if (app) await closeIsolatedElectron(app, { child: app.process() }) }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Legacy round-trip launch and cleanup failed') }
    throw error
  }
}

async function scopedMemoryRequest(page, sessionId, request) {
  assert.ok(typeof sessionId === 'string' && sessionId.length > 0)
  const { status, value } = await page.evaluate(async ({ path, sessionId, request }) => {
    const response = await fetch(path + '?' + new URLSearchParams({ sessionId }), request === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
    return { status: response.status, value: await response.json().catch(() => undefined) }
  }, { path: memoryItemsPath, sessionId, request })
  assert.equal(status, 200, `Scoped memory request failed (${value?.code ?? status})`)
  assert.equal(value?.ok, true)
  return value
}

export async function saveEvolutionScopedMemory(page, sessionId, content, replacement) {
  const request = { operation: 'save', scope: 'session', sessionId, content }
  if (replacement !== undefined) {
    assert.ok(typeof replacement.id === 'string' && Number.isSafeInteger(replacement.updatedAt))
    Object.assign(request, { id: replacement.id, expectedUpdatedAt: replacement.updatedAt })
  }
  const { item } = await scopedMemoryRequest(page, sessionId, request)
  assert.ok(item && typeof item.id === 'string' && item.scope === 'session' && item.sessionId === sessionId)
  if (replacement !== undefined) assert.equal(item.id, replacement.id)
  return item
}

export async function readEvolutionScopedMemories(page, sessionId) {
  const { items } = await scopedMemoryRequest(page, sessionId)
  assert.ok(Array.isArray(items))
  assert.ok(items.every(item => item.scope !== 'session' || item.sessionId === sessionId),
    'The isolated query must not expose another session’s memory')
  return items.filter(item => item.scope === 'session')
}
