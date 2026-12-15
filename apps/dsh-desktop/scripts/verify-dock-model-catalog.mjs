import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { dismissFirstRunModelChooserWhenShown, openDockSetting, useChineseFixtureLocale, visitDockDestination } from './dock-settings-fixture.mjs'
import { dismissRuntimeOnboarding } from './dismiss-onboarding-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { isValueModeCatalogInitiator } from './model-catalog-origin-fixture.mjs'
import { isModelCatalogPath } from '../src/model-catalog-route.mjs'

async function verifyValueModeSetup(page) {
  const preset = page.locator('button[aria-haspopup="menu"][title="选择新任务使用的 Agent 预设"]')
  const menuItem = page.getByRole('menuitem').getByText('性价比模式', { exact: true }).filter({ visible: true }).last()
  const deadline = performance.now() + 30_000
  // Dismissing a first-run prompt can also close the already-open preset menu.
  // Reopen it through the public button if that happens during startup.
  for (;;) {
    const remaining = deadline - performance.now()
    assert.ok(remaining > 0, 'Value Mode did not appear in the preset menu')
    const timeout = Math.min(2_500, remaining)
    try {
      // The preset seat can mount after the first-run chooser disappears.
      if (await preset.getAttribute('aria-expanded', { timeout }) !== 'true') await preset.click({ timeout })
      await menuItem.click({ timeout })
      break
    } catch (error) {
      if (error.name !== 'TimeoutError' || performance.now() >= deadline) throw error
    }
  }
  const guide = page.locator('[data-value-mode-hero-onboarding]')
  const picker = page.locator('[data-value-mode-model-picker]')
  const modelButtons = guide.getByRole('button', { name: /^(更换|选择)$/u })
  await modelButtons.nth(0).click()
  await picker.locator('[data-model-provider="dock-test"][data-model-id="dock-test-model"]').click()
  await modelButtons.nth(1).click()
  await picker.locator('[data-model-provider="deepseek-official"]').first().click()
  await guide.getByRole('button', { name: /^更强/u }).click()
  const mutationFields = request => {
    const path = new URL(request.url()).pathname
    if (request.method() !== 'POST' || !/^\/api\/(?:settings|dsh-web-ui-settings)\/mutate$/u.test(path)) return []
    const body = request.postDataJSON()
    const args = body?.payload?.args
    return (args?.request ?? args ?? body)?.ops?.map(operation => operation.path?.[0]) ?? []
  }
  const [request] = await Promise.all([
    page.waitForRequest(request => mutationFields(request).includes('expert')),
    guide.getByRole('button', { name: '完成配置并开启', exact: true }).click(),
  ])
  assert.deepEqual(mutationFields(request), ['expert', 'executor', 'strategy', 'enabled'])
  await guide.waitFor({ state: 'hidden' })
}

const appDir = fileURLToPath(new URL('..', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-dock-catalog-'))
const dshHome = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE?.trim()
const fetchGate = join(temporary, 'runtime-fetch-gate.txt')
const timings = {}
const errors = []
const catalogDiagnostics = []
const requests = []
const nativeCatalogRequests = []
const configurationDiagnostics = []
const diagnosticOutput = process.env.DSH_DESKTOP_DOCK_CATALOG_DIAGNOSTICS
let app
let settings
let failed = false
try {
  await Promise.all([mkdir(dshHome), mkdir(userData)])
  await writeFile(fetchGate, 'open')
  // Only synthetic provider credentials; configured models require no paid inference.
  await writeFile(join(dshHome, 'settings.yaml'), JSON.stringify({
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/official', apiKeyEnv: 'DOCK_CATALOG_TEST_KEY' },
    'llm-pi-ai': { providers: { 'dock-test': { baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'DOCK_CATALOG_TEST_KEY', api: 'openai-completions', displayName: 'Dock Test', models: [{ id: 'dock-test-model', name: 'Dock Test Model' }] } } },
  }))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  app = await electron.launch({ executablePath: executable || electronPath, args: executable ? [] : [join(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_HOME: dshHome, DSH_DESKTOP_USER_DATA: userData, DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE: fetchGate, DOCK_CATALOG_TEST_KEY: 'synthetic-dock-key' } })
  await useChineseFixtureLocale(app)
  const main = await app.firstWindow()
  await main.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissRuntimeOnboarding(main)
  await dismissFirstRunModelChooserWhenShown(main)
  await verifyValueModeSetup(main)
  let start = performance.now()
  const opened = await openDockSetting(app, main, 'value-mode')
  const dock = opened.dock
  settings = opened.settings
  await settings.locator('[data-value-mode-card] [role="switch"][aria-checked="true"]').waitFor()
  await settings.getByText('dock-test / dock-test-model', { exact: true }).waitFor()
  assert.equal(await settings.getByRole('button', { name: /^更强/u }).getAttribute('aria-pressed'), 'true',
    'the independent settings view reads back the setup sent by the main window')
  // Preserve Chromium's public initiator evidence without altering the fetch,
  // cache lifetime, invalidation events, or the exact repeat-open assertion.
  const network = await app.context().newCDPSession(settings)
  await network.send('Network.enable')
  await network.send('Debugger.enable')
  await network.send('Debugger.setAsyncCallStackDepth', { maxDepth: 32 })
  network.on('Network.requestWillBeSent', event => {
    const path = new URL(event.request.url).pathname
    if (!isModelCatalogPath(path)) return
    let method
    try { method = JSON.parse(event.request.postData ?? '{}').method } catch {}
    const advisory = isValueModeCatalogInitiator(event.initiator.stack)
    if (advisory) requests.push(path)
    else nativeCatalogRequests.push(path)
    catalogDiagnostics.push({ path, method, timestamp: event.timestamp,
      advisory,
      initiator: event.initiator.type,
      frames: event.initiator.stack?.callFrames?.slice(0, diagnosticOutput ? 32 : 8).map(frame => ({ functionName: frame.functionName, url: frame.url, lineNumber: frame.lineNumber, ...(diagnosticOutput ? { columnNumber: frame.columnNumber } : {}) })),
      ...(diagnosticOutput ? { parentStack: event.initiator.stack?.parent } : {}),
    })
  })
  timings.coldDockMs = Math.round(performance.now() - start)
  settings.on('pageerror', error => errors.push(error.message))
  const picker = settings.locator('[data-value-mode-model-picker]')
  const relay = picker.locator('[data-model-provider="dock-test"][data-model-id="dock-test-model"]')
  assert.equal(await settings.locator('[data-dsh-pet-root]').count(), 0, 'the Dock model page does not mount a pet')
  assert.equal(await settings.locator('[data-dsh-dock-pet-rail]').count(), 0, 'the Dock model page has no unused pet rail')
  const assertPickerInForm = async () => {
    const geometry = await settings.evaluate(() => ({
      form: document.querySelector('[data-dsh-dock-settings]').getBoundingClientRect().toJSON(),
      dialog: document.querySelector('[data-value-mode-model-picker] [role="dialog"]').getBoundingClientRect().toJSON(),
      close: document.querySelector('[data-value-mode-model-picker] [aria-label="关闭模型选择器"]').getBoundingClientRect().toJSON(),
    }))
    assert.ok(geometry.dialog.left >= geometry.form.left && geometry.dialog.right <= geometry.form.right,
      `model dialog must stay inside the settings column: ${JSON.stringify(geometry)}`)
    assert.ok(geometry.close.left >= geometry.form.left && geometry.close.right <= geometry.form.right,
      'model dialog close control remains inside the full-width settings form')
  }
  const open = async name => {
    const started = performance.now()
    await settings.getByRole('button', { name, exact: true }).click()
    await relay.waitFor({ timeout: 15_000 })
    await assertPickerInForm()
    return Math.round(performance.now() - started)
  }
  timings.firstPickerMs = await open('更换专家主控模型')
  if (diagnosticOutput) configurationDiagnostics.push({ stage: 'first-picker', at: Date.now(),
    settings: await readFile(join(dshHome, 'settings.yaml'), 'utf8'),
    patch: await readFile(join(dshHome, 'profiles/desktop/cordis.patch.yml'), 'utf8') })
  assert.ok(requests.length > 0, 'real native model catalog was requested')
  assert.ok(requests.every(path => path === '/api/models/catalog'), 'Value Mode uses the SDK models endpoint')
  assert.equal(await picker.locator('[role="alert"]').count(), 0)
  const firstCount = requests.length
  await picker.getByRole('button', { name: '关闭模型选择器', exact: true }).click()
  timings.repeatPickerMs = await open('更换专家主控模型')
  if (diagnosticOutput) configurationDiagnostics.push({ stage: 'repeat-picker', at: Date.now(),
    settings: await readFile(join(dshHome, 'settings.yaml'), 'utf8'),
    patch: await readFile(join(dshHome, 'profiles/desktop/cordis.patch.yml'), 'utf8') })
  assert.equal(requests.length, firstCount, 'opening the same catalog again reuses the advisory read')
  await relay.click()
  await picker.waitFor({ state: 'hidden' })
  await settings.getByText('dock-test / dock-test-model', { exact: true }).waitFor()
  await open('更换副模型子代理执行模型')
  const official = picker.locator('[data-model-provider="deepseek-official"]').first()
  assert.ok(await official.count(), 'official and configured relay models coexist')
  await official.click()
  await picker.waitFor({ state: 'hidden' })
  await settings.waitForFunction(() => document.querySelector('[data-value-mode-card] [role="switch"]')?.disabled === false)
  assert.equal(await settings.getByRole('switch', { name: '开启性价比模式' }).isEnabled(), true, 'both selected model roles persisted')

  const settingsUrl = settings.url()
  let navigations = 0
  settings.on('framenavigated', frame => { if (frame === settings.mainFrame()) navigations++ })
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/extensions.html'))
    const view = window.contentView.children.find(view => view.webContents?.getURL().includes('desktop-dock-setting='))
    globalThis.dockCatalogVisibility = []
    const setVisible = view.setVisible.bind(view)
    view.setVisible = visible => { globalThis.dockCatalogVisibility.push(visible); setVisible(visible) }
  })
  timings.warmTabsMs = []
  for (const id of ['personal-prompt', 'particle-theme', 'value-mode', 'personal-prompt', 'value-mode']) {
    start = performance.now()
    if (id === 'particle-theme') await visitDockDestination(dock, id + '-tab')
    else await dock.evaluate(id => window.dshDesktop.selectDockSetting(id), id)
    await settings.locator('[data-dsh-dock-settings="' + id + '"]').waitFor()
    await dock.locator('#dock-settings-state').waitFor({ state: 'hidden' })
    timings.warmTabsMs.push(Math.round(performance.now() - start))
    assert.equal(settings.url(), settingsUrl, 'tab switches keep the same runtime document')
  }
  assert.equal(navigations, 0, 'warm settings never reload the runtime document')
  assert.ok((await app.evaluate(() => globalThis.dockCatalogVisibility)).every(value => value === true), 'warm settings do not flash a hidden page')

  // Hold only the native advisory catalog RPC, then verify bounded UI failure and retry.
  await writeFile(fetchGate, 'stall')
  // The second picker intentionally reused the 30-second advisory cache.
  // Expire that cache before exercising the real Runtime timeout path.
  await settings.waitForTimeout(30_100)
  await settings.getByRole('button', { name: /^更省/ }).click()
  await settings.waitForFunction(() => [...document.querySelectorAll('[data-value-mode-card] button')].some(button => button.textContent.startsWith('更省') && button.getAttribute('aria-pressed') === 'true'))
  await settings.getByRole('button', { name: /^更省/ }).getAttribute('aria-pressed').then(value => assert.equal(value, 'true'))
  await settings.getByRole('button', { name: '更换专家主控模型', exact: true }).click()
  await picker.getByRole('alert').filter({ hasText: '超时' }).waitFor({ timeout: 16_000 })
  assert.equal(await picker.getByText('加载已配置模型列表中...', { exact: true }).count(), 0, 'timeout settles the spinner')
  await writeFile(fetchGate, 'open')
  await picker.getByRole('button', { name: '重试', exact: true }).click()
  await relay.waitFor({ timeout: 15_000 })
  await assertPickerInForm()
  await picker.getByRole('button', { name: '关闭模型选择器', exact: true }).click()
  const dockWindow = await app.browserWindow(dock)
  const originalBounds = await dockWindow.evaluate(window => window.getBounds())
  await dockWindow.evaluate(window => window.setSize(680, 680))
  await settings.waitForFunction(() => innerWidth < 600)
  await open('更换专家主控模型')
  await picker.getByRole('button', { name: '关闭模型选择器', exact: true }).click()
  await dockWindow.evaluate((window, bounds) => window.setBounds(bounds), originalBounds)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: true, mode: executable ? 'packaged-electron' : 'development-electron', timings, modelCatalogRequests: requests.length, nativeModelCatalogRequests: nativeCatalogRequests.length, initiatorBoundary: 'Actual Chromium async fetchModels frame in the Value Mode bundle; native read/readCatalog/refresh tracked separately', warmNavigations: navigations, atomicSetup: true, timeoutRetry: true, paidRequests: 0 }))
} catch (error) {
  failed = true
  console.error('Dock catalog request initiators', JSON.stringify(catalogDiagnostics))
  console.error('Dock catalog configuration snapshots', JSON.stringify(configurationDiagnostics))
  console.error('Dock catalog runtime evidence', temporary,
    (await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')).slice(-8000))
  console.error('Dock catalog window surfaces', app?.windows().map(page => page.url()))
  console.error('Dock catalog fixture', { errors, page: await settings?.evaluate(() => ({
    url: location.href,
    readyState: document.readyState,
    dialog: document.querySelector('[data-value-mode-model-picker]')?.textContent,
    pane: document.querySelector('[data-dsh-dock-settings]')?.getAttribute('data-dsh-dock-settings'),
    alerts: [...document.querySelectorAll('[role="alert"]')].map(item => item.textContent),
    body: document.body?.innerText.slice(0, 1800),
  })).catch(() => undefined) })
  if (process.env.DSH_DESKTOP_DOCK_SCREENSHOTS) {
    await settings?.screenshot({ path: join(process.env.DSH_DESKTOP_DOCK_SCREENSHOTS, 'model-catalog-failure.png') }).catch(() => {})
  }
  throw error
} finally {
  if (diagnosticOutput) await writeFile(diagnosticOutput, JSON.stringify({ failed, timings, catalogDiagnostics, configurationDiagnostics }, null, 2) + '\n')
  await writeFile(fetchGate, 'open').catch(() => {})
  await app?.close()
  if (!failed) await rm(temporary, { recursive: true, force: true })
}
