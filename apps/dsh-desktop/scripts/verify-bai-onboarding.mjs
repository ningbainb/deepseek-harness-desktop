import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { baiRequestShape } from './bai-request-shape.mjs'
import { composerInputSelector } from './native-session-navigation-fixture.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporary = await mkdtemp(join(tmpdir(), 'dsh-bai-onboarding-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const catalogPath = join(temporary, 'synthetic-bai-catalog.json')
const evidence = { temporary, firstRun: false, browserLinks: [], dialog: false, authorizationCompleted: false, realInferenceAttempted: false }
function assertBaiHandoff(target) {
  const url = new URL(target)
  assert.equal(url.origin, 'https://api.1521003.xyz')
  assert.equal(url.pathname, '/dsh-desktop-connect.html')
  assert.equal(url.search, '')
  const parameters = new URLSearchParams(url.hash.slice(1))
  assert.match(parameters.get('state'), /^[a-f0-9]{64}$/u)
  assert.ok(Number(parameters.get('port')) > 0)
  assert.equal(parameters.has('apiKey'), false)
  return { origin: url.origin, pathname: url.pathname }
}

let application
let page
async function openDesktop() {
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  application = await electron.launch({ executablePath: executable || electronPath,
    args: executable ? [] : [join(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: dshHome, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1' } })
  application.process().stderr?.on('data', chunk => process.stderr.write(chunk))
  const fixtureLocale = process.env.DSH_DESKTOP_E2E_BAI_LOCALE
  if (fixtureLocale) {
    assert.ok(['zh-CN', 'en-US'].includes(fixtureLocale))
    await application.context().addInitScript(locale => {
      Object.defineProperty(navigator, 'language', { configurable: true, get: () => locale })
      Object.defineProperty(navigator, 'languages', { configurable: true, get: () => [locale] })
    }, fixtureLocale)
  }
  await application.evaluate(async ({ shell }) => {
    globalThis.baiBrowserLinks = []
    shell.openExternal = async target => { globalThis.baiBrowserLinks.push(target) }
  })
  const deadline = Date.now() + 600_000
  while (Date.now() < deadline) {
    page = application.windows().find(candidate => /^dsh-runtime:\/\/app\//u.test(candidate.url()))
    if (page) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(page, 'isolated runtime becomes ready')
  evidence.locale = await page.evaluate(() => navigator.language)
  page.on('pageerror', error => console.error(error.message))
  await page.locator('[data-dsh-relay-access-root]').waitFor({ state: 'attached', timeout: 120_000 })
}

async function closeDesktop() {
  if (!application) return
  const child = application.process()
  await closeIsolatedElectron(application)
  application = undefined
  page = undefined
  const deadline = Date.now() + 30_000
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'the previous desktop must exit before restarting')
}

try {
  await Promise.all([mkdir(userData), mkdir(dshHome)])
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(catalogPath, JSON.stringify({ body: { data: [{ id: 'bai-fixture-one', name: 'Bai Fixture One' }, { id: 'deepseek-flash', name: 'DeepSeek Flash' }] } }))
  await writeFile(join(dshHome, 'cordis.patch.yml'), JSON.stringify([
    { id: 'ui-settings-account', config: { step: 'done', completion: 'skipped' } },
    { insert: [{ id: 'isolated-bai-host-probe', name: pathToFileURL(join(import.meta.dirname, 'bai-host-probe.mjs')).href,
      config: { expectedHome: dshHome, catalogPath } }] },
  ]))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await openDesktop()
  const status = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-relay/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    if (!response.ok) throw new Error(`bai status HTTP ${response.status}`)
    return response.json()
  })
  assert.equal(status.configured, false, 'new user has no stored bai authorization')
  assert.equal(status.firstRun, true, `untouched SDK profile is recognized: ${JSON.stringify(status)}`)
  evidence.firstRun = true
  assert.deepEqual(await application.evaluate(() => globalThis.baiBrowserLinks), [], 'passive startup does not open the browser')
  await dismissRuntimeOnboarding(page)
  const firstRunChooser = page.locator('[data-dsh-first-run-chooser]')
  await firstRunChooser.waitFor({ state: 'visible', timeout: 30_000 })
  await firstRunChooser.getByRole('button', { name: /^(?:稍后再说|Maybe later)$/u }).click()
  await firstRunChooser.waitFor({ state: 'hidden' })
  assert.deepEqual(await application.evaluate(() => globalThis.baiBrowserLinks), [], 'deferring model setup does not open the browser')
  const entry = page.locator('button[data-dsh-relay-model-entry]').first()
  await entry.waitFor({ state: 'visible', timeout: 30_000 })
  await entry.filter({ hasText: /聚合中转（登录解锁模型）|Relay \(sign in to unlock\)|bai（登录后获取模型）|bai \(models after sign-in\)/u }).waitFor({ state: 'visible', timeout: 60_000 })
  assert.equal(await page.locator('[data-composer-card] [data-dsh-relay-connect]').count(), 0, 'chat has no independent bai promotion button')
  await entry.click()
  await page.getByRole('menuitem', { name: /^(模型|Model)/u }).waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal(await page.locator('[role="menu"] [data-dsh-relay-connect]').count(), 0, 'chat chooser has no independent bai promotion entry')
  assert.deepEqual(await application.evaluate(() => globalThis.baiBrowserLinks), [], 'opening the chooser does not force bai login')
  assert.equal(await page.locator('[data-dsh-relay-access-root] [role="dialog"]').count(), 0)
  const modelsMenu = page.getByRole('menuitem', { name: /^(模型|Model)/u })
  const relayMenuName = /^(?:聚合中转（bai）：登录 \/ 充值|Relay \(bai\): sign in \/ top up)$/u
  const relayMenuItem = page.getByRole('menuitem', { name: relayMenuName })
  assert.equal(await relayMenuItem.count(), 0, 'the root menu stays focused on model and effort choices')
  await modelsMenu.click()
  await relayMenuItem.waitFor()
  assert.equal(await relayMenuItem.count(), 1)
  await page.getByRole('menu').filter({ has: relayMenuItem }).screenshot({ path: join(temporary, 'bai-model-list-access.png') })
  assert.deepEqual(await application.evaluate(() => globalThis.baiBrowserLinks), [], 'browsing available models does not open a website')
  await relayMenuItem.click()
  const dialog = page.locator('[data-dsh-relay-access-root] [role="dialog"]')
  const cancelConnection = dialog.getByRole('button', { name: /取消连接|Cancel connection/u })
  await cancelConnection.waitFor({ state: 'visible', timeout: 30_000 })
  const directoryLinks = await application.evaluate(() => globalThis.baiBrowserLinks)
  assert.equal(directoryLinks.length, 1, 'the model directory remains an explicit sign-in path after deferring setup')
  evidence.directoryHandoff = assertBaiHandoff(directoryLinks[0])
  await cancelConnection.click()
  await cancelConnection.waitFor({ state: 'hidden' })
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  // Replay first-run setup in this fixture after separately checking the defer path.
  await page.evaluate(() => localStorage.removeItem('dsh.firstRunChooser.dismissed.v1'))
  await page.reload()
  await dismissRuntimeOnboarding(page)
  await firstRunChooser.waitFor({ state: 'visible', timeout: 30_000 })
  const providerCards = firstRunChooser.locator('article')
  assert.equal(await providerCards.count(), 3, 'keep all three first-run provider cards')
  assert.equal(await providerCards.nth(1).locator('[data-first-run-primary]').count(), 1, 'bai remains the middle card')
  const cardLayout = await providerCards.evaluateAll(cards => ({
    wide: matchMedia('(min-width: 721px)').matches,
    cards: cards.map(card => {
      const bounds = card.getBoundingClientRect()
      const style = getComputedStyle(card)
      return { left: bounds.left, top: bounds.top, bordered: parseFloat(style.borderLeftWidth) >= 1 && style.borderLeftStyle === 'solid' }
    }),
  }))
  assert.ok(cardLayout.cards.every(card => card.bordered), 'all three provider choices have their own border')
  const [official, bai, local] = cardLayout.cards
  if (cardLayout.wide) {
    assert.ok(official.left < bai.left && bai.left < local.left && official.top === bai.top && bai.top === local.top)
  } else {
    assert.ok(official.top < bai.top && bai.top < local.top)
  }
  await firstRunChooser.screenshot({ path: join(temporary, 'bai-first-run-chooser.png') })
  const start = firstRunChooser.getByRole('button', { name: /^(?:一键登录并解锁|Sign in & unlock)$/u })
  await start.click()
  const waitingForAuthorization = dialog.getByRole('status').filter({ hasText: /浏览器.*授权|(?:authorize|confirm).*browser|browser.*(?:authorize|confirm)/iu })
  await cancelConnection.waitFor({ state: 'visible', timeout: 30_000 })
  const firstRunLinks = await application.evaluate(() => globalThis.baiBrowserLinks)
  assert.equal(firstRunLinks.length, directoryLinks.length + 1, 'one click from first-run setup opens exactly one new browser handoff')
  evidence.firstRunHandoff = assertBaiHandoff(firstRunLinks.at(-1))
  await dialog.screenshot({ path: join(temporary, 'bai-first-run-handoff.png') })
  await cancelConnection.click()
  await cancelConnection.waitFor({ state: 'hidden' })
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  const editor = page.locator(composerInputSelector).first()
  await editor.fill('bai-default-without-session-selection')
  await editor.press('Enter')
  await dialog.waitFor({ state: 'visible', timeout: 30_000 })
  await waitingForAuthorization.waitFor({ timeout: 30_000 })
  const browserDeadline = Date.now() + 30_000
  while (await application.evaluate(() => globalThis.baiBrowserLinks.length) === firstRunLinks.length && Date.now() < browserDeadline) {
    await page.waitForTimeout(100)
  }
  const links = await application.evaluate(() => globalThis.baiBrowserLinks)
  assert.equal(links.length, firstRunLinks.length + 1, 'one send starts exactly one additional browser handoff')
  evidence.browserLinks.push(assertBaiHandoff(links.at(-1)))
  evidence.dialog = true
  assert.equal(await editor.evaluate(element => 'value' in element ? element.value : element.textContent), 'bai-default-without-session-selection')
  evidence.defaultBai = { pendingCaption: true, chooserUnblocked: true, signInRequired: true, draftRetained: true }
  await page.screenshot({ path: join(temporary, 'bai-sign-in-guidance.png') })
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).click()
  await dialog.getByRole('button', { name: /充值|Top up/u }).click()
  const updated = await application.evaluate(() => globalThis.baiBrowserLinks)
  assert.equal(updated.length, links.length + 1)
  assert.equal(updated.at(-1), 'https://api.1521003.xyz/wallet')
  evidence.browserLinks.push({ origin: 'https://api.1521003.xyz', pathname: '/wallet' })
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  await editor.fill('bai-first-turn-fixture')
  await editor.press('Enter')
  await dialog.waitFor({ state: 'visible', timeout: 60_000 })
  await waitingForAuthorization.waitFor({ state: 'visible', timeout: 30_000 })
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).waitFor({ state: 'visible', timeout: 30_000 })
  const retainedDraft = await editor.evaluate(element => 'value' in element ? element.value : element.textContent)
  assert.equal(retainedDraft, 'bai-first-turn-fixture')
  assert.equal((await application.evaluate(() => globalThis.baiBrowserLinks)).length, updated.length + 1)
  evidence.firstSend = { signInRequired: true, draftRetained: true }
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).click()
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  const probe = async (operation, body = {}) => page.evaluate(async ({ operation, body }) => {
    const prefix = ['metrics', 'revoke'].includes(operation) ? '/api/isolated-bai/' : '/api/dsh-relay/'
    const response = await fetch(prefix + operation, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }, { operation, body })
  const configured = await probe('configure', { apiKey: 'synthetic-bai-initial-key' })
  assert.equal(configured.status, 200, JSON.stringify(configured.body))
  assert.deepEqual((await probe('metrics')).body.default, { provider: 'project-relay', model: 'deepseek-flash' })
  await page.locator('button[data-dsh-relay-model-entry][data-dsh-relay-provider="project-relay"]').first().waitFor({ state: 'visible', timeout: 60_000 })
  assert.equal((await probe('status')).body.configured, true)
  const updatedCatalog = JSON.stringify({ body: { data: [{ id: 'bai-fixture-one', name: 'Bai Fixture One Updated' }, { id: 'bai-fixture-two', name: 'Bai Fixture Two' }] } })
  await writeFile(catalogPath, updatedCatalog)
  assert.equal((await probe('refresh')).status, 200)
  assert.equal((await probe('status')).body.modelCount, 2)
  const beforeManagement = await application.evaluate(() => globalThis.baiBrowserLinks.length)
  await entry.click()
  await modelsMenu.click()
  await relayMenuItem.click()
  const refreshModels = dialog.getByRole('button', { name: /^(?:立即更新模型|Refresh models now)$/u })
  await refreshModels.waitFor()
  assert.equal(await application.evaluate(() => globalThis.baiBrowserLinks.length), beforeManagement, 'connected accounts manage their models without a fresh browser sign-in')
  const beforeFailure = (await probe('metrics')).body.modelRequests
  const previousCatalog = (await probe('status')).body.models
  await writeFile(catalogPath, JSON.stringify({ status: 503, body: {} }))
  await refreshModels.click()
  await dialog.getByText(/同步未完成|Sync incomplete/u).waitFor()
  const lastSync = dialog.getByRole('status').locator('time')
  await lastSync.waitFor({ state: 'visible' })
  assert.ok(Number.isFinite(Date.parse(await lastSync.getAttribute('datetime'))), 'cached list has a real last successful sync time')
  const cachedAt = Date.parse(await lastSync.getAttribute('datetime'))
  assert.equal((await probe('metrics')).body.modelRequests, beforeFailure + 2, 'one bounded discovery retry for a gateway outage')
  assert.deepEqual((await probe('status')).body.models, previousCatalog)
  assert.equal((await probe('status')).body.configured, true)
  assert.equal(await refreshModels.isEnabled(), true)
  await dialog.screenshot({ path: join(temporary, 'bai-cached.png') })
  await writeFile(catalogPath, updatedCatalog)
  await refreshModels.click()
  await dialog.getByText(/已连接，可在模型选择器中使用|Models are available in the model selector/u).waitFor()
  assert.equal((await probe('metrics')).body.modelRequests, beforeFailure + 3, 'successful discovery is not repeated')
  assert.ok(Date.parse(await lastSync.getAttribute('datetime')) > cachedAt, 'a recovered connection shows the new successful sync time')
  await dialog.screenshot({ path: join(temporary, 'bai-recovered.png') })
  await writeFile(catalogPath, JSON.stringify({ status: 401, body: {} }))
  await refreshModels.click()
  await dialog.getByText(/授权已失效|Authorization expired/u).waitFor()
  assert.equal(await lastSync.count(), 0, 'expired credentials are not shown as a usable cached connection')
  await dialog.getByRole('button', { name: /重新授权|Authorize again/u }).waitFor()
  assert.equal((await probe('metrics')).body.modelRequests, beforeFailure + 4, 'authentication rejection is not retried')
  assert.equal((await probe('metrics')).body.inferenceRequests, 0, 'model discovery never starts an inference')
  assert.equal(await application.evaluate(() => globalThis.baiBrowserLinks.length), beforeManagement, 'manual refresh never opens the browser')
  await dialog.screenshot({ path: join(temporary, 'bai-sign-in-again.png') })
  await writeFile(catalogPath, updatedCatalog)
  assert.equal((await probe('refresh')).status, 200)
  evidence.catalogRecovery = { temporaryFailureAttempts: 2, authFailureAttempts: 1, retainedModels: previousCatalog.length }
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  evidence.directoryManagement = true
  await page.locator('button[data-dsh-relay-model-entry][data-dsh-relay-provider="project-relay"]').first().click()
  await page.getByRole('menuitem', { name: /^(模型|Model)/u }).click()
  await page.getByRole('menuitemradio', { name: /Bai Fixture Two/u }).waitFor({ state: 'visible', timeout: 60_000 })
  await page.getByRole('menuitemradio', { name: /Bai Fixture Two/u }).click()
  await page.getByRole('menuitemradio', { name: /Bai Fixture Two/u }).waitFor({ state: 'hidden', timeout: 60_000 })
  await page.locator('button[data-dsh-relay-model-entry][data-dsh-relay-provider="project-relay"]').filter({ hasText: 'Bai Fixture Two' }).waitFor({ state: 'visible', timeout: 60_000 })
  await writeFile(catalogPath, JSON.stringify({ status: 401, body: {} }))
  assert.equal((await probe('refresh')).status, 502)
  const failedRefresh = (await probe('status')).body
  assert.equal(failedRefresh.modelCount, 2)
  assert.equal(failedRefresh.credentialConfigured, true)
  assert.equal(failedRefresh.configured, false)
  assert.equal(failedRefresh.sync.error, 'relay-auth')
  await writeFile(catalogPath, updatedCatalog)
  assert.equal((await probe('refresh')).status, 200, 'recover the model catalog before independently testing inference HTTP 401')
  assert.equal((await probe('status')).body.configured, true, 'catalog authentication recovered without removing the retained Key')
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/dsh-relay/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()).configured), true, 'the send guard reads the same production route state as catalog recovery')
  await editor.fill('bai-runtime-invalid-key-fixture')
  await editor.press('Enter')
  await dialog.waitFor({ state: 'visible', timeout: 60_000 })
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByText(/^(?:API 密钥无效|Invalid API key|AUTH)$/u).first().waitFor({ state: 'visible', timeout: 30_000 })
  await waitingForAuthorization.waitFor({ state: 'visible', timeout: 30_000 })
  const rejectedCalls = (await probe('metrics')).body
  assert.equal(rejectedCalls.inferenceRequests, 2, 'the prompt and official first-prompt title both use locally simulated HTTP 401, no real provider traffic')
  assert.equal(rejectedCalls.logicalCalls.length, 2, 'exactly two SDK calls must reach the simulated provider')
  assert.equal(rejectedCalls.logicalCalls.filter(call => call.purpose === 'session-title').length, 1, 'exactly one official title request')
  assert.equal(rejectedCalls.logicalCalls.filter(call => call.purpose === 'conversation').length, 1, 'exactly one user prompt request')
  const providerSettings = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-web-ui-settings/describe', { method: 'POST' })
    return { status: response.status, body: await response.json() }
  })
  assert.equal(providerSettings.status, 200)
  const relayProvider = providerSettings.body.value.namespaces.find(entry => entry.ns === 'llm-pi-ai').value.providers['project-relay']
  assert.equal(relayProvider.models.some(model => model.id === 'bai-fixture-two'), true, 'the effective provider settings must retain the selected model')
  assert.equal(rejectedCalls.inferenceCalls.every(call => Number.isSafeInteger(call.maxTokens) && call.maxTokens > 0), true,
    'every provider HTTP request must explicitly carry its positive output limit')
  assert.deepEqual(baiRequestShape(rejectedCalls.inferenceCalls, relayProvider.defaultMaxTokens),
    baiRequestShape(rejectedCalls.logicalCalls, relayProvider.defaultMaxTokens), 'the provider must receive the exact SDK-selected models and effective public token limits')
  assert.equal((await probe('status')).body.credentialConfigured, true, 'a rejected Key is retained for recovery, not silently erased')
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).click()
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  evidence.runtimeAuth = { mockedHttp401: true, loginOpened: true, credentialRetained: true }
  const authRecords = (await probe('diagnostics')).body.traces
  assert.equal(authRecords.filter(item => item.result === 'auth' && item.status === 401).length, 2)
  assert.equal((await probe('revoke')).status, 200, 'simulate logout through the official credential service, retaining the catalog')
  assert.deepEqual((await probe('diagnostics')).body.traces, [], 'account changes clear recent request metadata')
  const signedOut = await page.evaluate(async () => (await fetch('/api/dsh-relay/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json())
  assert.equal(signedOut.configured, false)
  assert.equal(signedOut.credentialConfigured, false)
  assert.equal(signedOut.modelCount, 2)
  await editor.fill('bai-explicit-unauthorized-fixture')
  await editor.press('Enter')
  await dialog.waitFor({ state: 'visible', timeout: 60_000 })
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal(await editor.evaluate(element => 'value' in element ? element.value : element.textContent), 'bai-explicit-unauthorized-fixture')
  await dialog.getByRole('button', { name: /取消连接|Cancel connection/u }).click()
  await dialog.getByRole('button', { name: /关闭|Close/u }).click()
  evidence.explicitBai = { unauthorizedGuidance: true, draftRetained: true }
  evidence.syntheticCatalog = { configured: true, defaultVerified: true, refreshedCount: 2, retainedAfterUnauthorized: true,
    modelRequests: (await probe('metrics')).body.modelRequests }
  assert.equal((await probe('metrics')).body.inferenceRequests, 2, 'missing-key send adds no further inference attempts')
  await page.screenshot({ path: join(temporary, 'bai-synthetic-models.png') })

  await editor.fill('bai-return-to-draft')
  await editor.press('Enter')
  await cancelConnection.waitFor({ state: 'visible', timeout: 30_000 })
  const latestHandoff = await application.evaluate(() => globalThis.baiBrowserLinks.at(-1))
  const destination = assertBaiHandoff(latestHandoff)
  const handoffParameters = new URLSearchParams(new URL(latestHandoff).hash.slice(1))
  const owningWindow = await application.browserWindow(page)
  const ownerId = await owningWindow.evaluate(window => window.id)
  const windowIdsBefore = await application.evaluate(({ app, BrowserWindow }) => {
    globalThis.baiNewWindows = []
    app.on('browser-window-created', (_event, window) => { globalThis.baiNewWindows.push(window.id) })
    return BrowserWindow.getAllWindows().map(window => window.id).sort()
  })
  await owningWindow.evaluate(window => window.minimize())
  assert.equal(await owningWindow.evaluate(window => window.isMinimized()), true)
  const callback = await fetch(`http://127.0.0.1:${handoffParameters.get('port')}/complete`, {
    method: 'POST', redirect: 'error', headers: { origin: destination.origin },
    body: new URLSearchParams({ state: handoffParameters.get('state'), apiKey: 'synthetic-bai-return-key' }),
    signal: AbortSignal.timeout(30_000),
  })
  assert.equal(callback.status, 200, 'the real isolated loopback callback accepts the pending request')
  assert.equal(callback.headers.get('cache-control'), 'no-store')
  const returnedPage = await callback.text()
  assert.match(returnedPage, /切回刚才打开的 DSH 窗口/u)
  assert.doesNotMatch(returnedPage, /dsh-community:\/\//u)
  // Observe in the main process before Playwright clicks or brings the page to front.
  const restored = await application.evaluate(async ({ BrowserWindow }, id) => {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const window = BrowserWindow.fromId(id)
      if (window?.isVisible() && !window.isMinimized()) return true
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return false
  }, ownerId)
  assert.equal(restored, true, 'the Host receipt restores the original minimized window without a registered protocol')
  assert.deepEqual(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.id).sort()), windowIdsBefore)
  assert.deepEqual(await application.evaluate(() => globalThis.baiNewWindows), [], 'no extra native window opens during the return')
  const returnToDraft = dialog.getByRole('button', { name: /^(?:返回 DSH|Back to DSH)$/u })
  await returnToDraft.waitFor({ state: 'visible', timeout: 30_000 })
  await dialog.screenshot({ path: join(temporary, 'bai-connected.png') })
  await returnToDraft.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await editor.evaluate(element => 'value' in element ? element.value : element.textContent), 'bai-return-to-draft')
  assert.equal((await probe('status')).body.configured, true)
  assert.equal((await probe('metrics')).body.inferenceRequests, 2, 'authorizing and returning never auto-send the draft')
  evidence.syntheticCallback = { completed: true, originalWindowRestored: true, newWindows: 0, draftRetained: true, modelCount: (await probe('status')).body.modelCount }

  const selectedRow = page.locator('[role="treeitem"][data-row-key^="session:"][aria-selected="true"]')
  const historyRowKey = await selectedRow.getAttribute('data-row-key')
  assert.ok(historyRowKey?.startsWith('session:'))
  assert.equal((await probe('revoke')).status, 200, 'restart the fixture signed out with its historic 401')
  assert.equal((await probe('status')).body.credentialConfigured, false)
  await closeDesktop()
  await openDesktop()
  await dismissRuntimeOnboarding(page)
  const historyRow = page.locator(`[role="treeitem"][data-row-key=${JSON.stringify(historyRowKey)}]`)
  await historyRow.waitFor({ state: 'visible', timeout: 30_000 })
  if (await historyRow.getAttribute('aria-selected') !== 'true') await historyRow.click()
  await page.getByText(/^(?:API 密钥无效|Invalid API key|AUTH)$/u).first().waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal(await page.evaluate(() => localStorage.getItem('dsh.firstRunChooser.dismissed.v1')), '1')
  assert.equal(await page.locator('[data-dsh-first-run-chooser]').count(), 0)
  const restoredAccess = page.locator('[data-dsh-relay-access-root] [role="dialog"]')
  assert.equal(await restoredAccess.count(), 0, 'replaying the old 401 must not prompt for login')
  const restoredPicker = page.locator('button[data-dsh-relay-model-entry][aria-haspopup="menu"]').first()
  await restoredPicker.click()
  await page.getByRole('menuitem', { name: /^(模型|Model)/u }).click()
  const restoredEntry = page.getByRole('menuitem', { name: relayMenuName })
  await restoredEntry.waitFor()
  assert.equal(await restoredEntry.count(), 1)
  assert.deepEqual(await application.evaluate(() => globalThis.baiBrowserLinks), [], 'restoring the historic session never opens a browser')
  await restoredEntry.click()
  const restoredCancel = restoredAccess.getByRole('button', { name: /取消连接|Cancel connection/u })
  await restoredCancel.waitFor()
  const intentional = await application.evaluate(() => globalThis.baiBrowserLinks)
  assert.equal(intentional.length, 1)
  assertBaiHandoff(intentional[0])
  await restoredCancel.click()
  evidence.historyRestart = { oldAuthVisible: true, automaticBrowserLaunches: 0, deliberateHandoffs: 1 }

  await restoredCancel.waitFor({ state: 'hidden' })
  await restoredAccess.getByRole('button', { name: /关闭|Close/u }).click()
  assert.equal((await probe('configure', { apiKey: 'synthetic-bai-interruption' })).status, 200)
  const composer = page.locator(composerInputSelector).first()
  await composer.fill('bai-interrupted-response-fixture')
  await composer.press('Enter')
  const interrupted = page.locator('[data-dsh-relay-interruption]')
  for (const stage of ['live', 'reloaded']) {
    if (stage === 'reloaded') {
      await page.reload()
      await dismissRuntimeOnboarding(page)
      await historyRow.waitFor({ state: 'visible', timeout: 30_000 })
      if (await historyRow.getAttribute('aria-selected') !== 'true') await historyRow.click()
    }
    await interrupted.waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await interrupted.locator('details').getAttribute('open'), null)
    await interrupted.getByText(/^(?:查看中断前的回复|View partial reply)$/u).click()
    await interrupted.locator('pre').waitFor({ state: 'visible' })
    assert.equal(await interrupted.locator('pre').textContent(), 'Partial reply before disconnect')
    assert.equal((await probe('metrics')).body.interruptionRequests, 1, stage + ' inspection never replays the prompt')
  }
  await interrupted.screenshot({ path: join(temporary, 'relay-interrupted-reply.png') })
  const retry = page.getByRole('button', { name: /^(?:重试|Retry)$/u }).last()
  await retry.evaluate(button => { for (let i = 0; i < 10; i++) button.click() })
  await page.getByText('Explicit retry completed', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal((await probe('metrics')).body.interruptionRequests, 2, 'a burst of retry clicks produces one manual retry')
  assert.equal(await historyRow.getAttribute('aria-selected') === 'true', false, 'retry opens a separate conversation')
  await historyRow.click()
  await interrupted.waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal((await probe('metrics')).body.interruptionRequests, 2)
  assert.equal(await application.evaluate(() => globalThis.baiBrowserLinks.length), 1, 'a transport interruption never opens sign-in')
  evidence.interruptedReply = { recoveredAfterReload: true, automaticReplays: 0, manualRetries: 1, originalRetained: true }

  // A single conversation can include discovery, title generation and a
  // legitimate retry. Match individual model POSTs against the host trace.
  const submit = async kind => {
    await composer.fill('bai-verified-' + kind + '-fixture')
    await composer.press('Enter')
  }
  await submit('retry')
  await page.getByText('Recovered after rate limit', { exact: true }).first().waitFor({ timeout: 60_000 })
  const invalidKey = page.getByText(/^(?:API 密钥无效|Invalid API key|API key is invalid|AUTH)$/u)
  const historicErrors = await invalidKey.count()
  await submit('quota')
  const quota = page.locator('[data-dsh-relay-rejection="account-quota"]').last()
  await quota.getByRole('button', { name: /查看账户余额|Check account balance/u }).waitFor({ timeout: 30_000 })
  await quota.screenshot({ path: join(temporary, 'relay-unfunded.png') })
  await page.screenshot({ path: join(temporary, 'relay-unfunded-window.png') })
  assert.equal(await invalidKey.count(), historicErrors, 'a valid unfunded key must not receive an invalid-key label')
  await page.getByText('QUOTA', { exact: true }).last().waitFor({ timeout: 10_000 })
  assert.equal(await restoredAccess.count(), 0, 'an unfunded account must not open login')
  await submit('token')
  const token = page.locator('[data-dsh-relay-rejection="key-quota"]').last()
  await token.getByRole('button', { name: /管理 API Key|Manage API keys/u }).waitFor({ timeout: 30_000 })
  assert.equal(await restoredAccess.count(), 0, 'a key spending limit must not open login')
  const { attempts } = (await probe('metrics')).body
  assert.equal(attempts.retry.length, 2, 'one automatic retry for HTTP 429')
  assert.equal(attempts.quota.length, 1, 'no replay for 403 insufficient_user_quota')
  assert.equal(attempts.token.length, 1, 'no replay for insufficient_token_quota wrapped in HTTP 500')
  const ids = Object.values(attempts).flat()
  assert.equal(new Set(ids).size, 4)
  const traces = (await probe('diagnostics')).body.traces
  const find = id => traces.find(row => row.id === id)
  for (const id of ids) {
    assert.match(id, /^[0-9a-f-]{36}$/u)
    assert.equal(find(id)?.attached, true)
    assert.equal(find(id)?.purpose, 'chat')
  }
  assert.equal(find(attempts.retry[0]).result, 'rate-limit')
  assert.equal(find(attempts.retry[1]).result, 'completed')
  assert.equal(find(attempts.retry[1]).attempt, 2)
  assert.equal(find(attempts.retry[1]).firstId, attempts.retry[0])
  assert.equal(find(attempts.quota[0]).result, 'account-quota')
  assert.equal(find(attempts.quota[0]).upstreamId, '20261227101812345678AbcDef')
  assert.equal(find(attempts.token[0]).result, 'key-quota')
  assert.ok(traces.some(item => item.result === 'interrupted' && item.firstOutputMs !== undefined))
  assert.doesNotMatch(JSON.stringify(traces), /synthetic-bai|bai-verified|Insufficient|Partial reply|Bearer/u)
  await restoredPicker.click()
  await page.getByRole('menuitem', { name: /^(模型|Model)/u }).click()
  await restoredEntry.click()
  const diagnostics = restoredAccess.locator('[data-dsh-relay-diagnostics]')
  await diagnostics.locator('summary').click()
  await diagnostics.getByText(attempts.token[0], { exact: true }).first().waitFor({ timeout: 15_000 })
  await restoredAccess.screenshot({ path: join(temporary, 'relay-diagnostics.png') })
  await diagnostics.locator('summary').click()
  const countBeforeQuota = (await probe('status')).body.modelCount
  await writeFile(catalogPath, JSON.stringify({ status: 403, body: { error: { code: 'insufficient_user_quota' } } }))
  await restoredAccess.getByRole('button', { name: /^(?:立即更新模型|Refresh models now)$/u }).click()
  await restoredAccess.getByText(/查看余额后再同步模型|Check your balance before syncing models/u).first().waitFor()
  const retained = (await probe('status')).body
  assert.equal(retained.configured, true)
  assert.equal(retained.modelCount, countBeforeQuota)
  assert.equal(retained.sync.error, 'relay-account-quota')
  await restoredAccess.screenshot({ path: join(temporary, 'relay-catalog-quota.png') })
  assert.deepEqual((await probe('metrics')).body.attempts, attempts, 'reading diagnostics does not start any inference')
  assert.equal(await application.evaluate(() => globalThis.baiBrowserLinks.length), 1, 'no extra tabs for quota or diagnostics')
  evidence.relayDiagnostics = { userQuota: 1, maskedTokenQuota: 1, rateLimitAttempts: 2,
    matchedClientIds: ids.length, accountReset: true, noImplicitBrowser: true, noSensitivePayloads: true, catalogPreserved: true }

  await writeFile(join(temporary, 'evidence.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
} catch (error) {
  if (page) {
    const probeMetrics = await page.evaluate(async () => (await fetch('/api/isolated-bai/metrics', { method: 'POST' })).json()).catch(() => undefined)
    console.error(JSON.stringify({ probeMetrics }))
    const profileShape = await page.evaluate(async () => {
      const result = await (await fetch('/api/dsh-web-ui-settings/describe', { method: 'POST' })).json()
      const descriptor = result.value?.namespaces?.find(entry => entry.ns === 'llm-pi-ai')
      return descriptor && {
        ns: descriptor.ns,
        providerFields: Object.entries(descriptor.value?.providers ?? {}).map(([id, provider]) => ({ id, fields: Object.keys(provider) })),
        baseProviderFields: Object.entries(descriptor.base?.providers ?? {}).map(([id, provider]) => ({ id, fields: Object.keys(provider) })),
        userProviderFields: Object.entries(descriptor.user?.providers ?? {}).map(([id, provider]) => ({ id, fields: Object.keys(provider) })),
        secrets: descriptor.secrets,
      }
    }).catch(() => undefined)
    console.error(JSON.stringify({ profileShape }))
  }
  if (page) await page.screenshot({ path: join(temporary, 'failure.png') }).catch(() => {})
  console.error(`bai onboarding evidence retained at ${temporary}`)
  throw error
} finally {
  await closeDesktop()
}
