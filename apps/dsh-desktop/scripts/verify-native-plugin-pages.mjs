import assert from 'node:assert/strict'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { openDockSetting } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
import { openInstalledFeatures, setBuiltinFeatureEnabled, verifyBuiltinFeatures } from './builtin-feature-health-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { saveDockSettingsDrafts } from '../src/dock-settings-view.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-native-plugin-pages-'))
const screenshots = resolve(temporary, 'screenshots')
const userData = resolve(temporary, 'user-data')
const dshHome = resolve(temporary, 'dsh-home')
await mkdir(screenshots)
let app
let activeSettings
const settingsMutations = []

async function startDesktop() {
  app = await electron.launch({ executablePath: process.env.DSH_DESKTOP_E2E_EXECUTABLE || electronPath, timeout: 600_000,
    args: process.env.DSH_DESKTOP_E2E_EXECUTABLE ? [] : [resolve(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_DESKTOP_USER_DATA: userData, DSH_HOME: dshHome, DSH_AGENTS_HOME: resolve(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', NATIVE_PAGE_TEST_KEY: 'synthetic-native-key', DSH_DESKTOP_VERIFY_UPDATER: '0', DSH_DESKTOP_OPEN_EXTENSIONS: '1' } })
  const main = await app.firstWindow({ timeout: 600_000 })
  // Profile projection precedes Runtime's own startup budget on a cold HDD.
  await main.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
  return main
}

async function stopDesktop() {
  if (!app) return
  const pids = await ownedProcessIds(app.process().pid)
  await closeIsolatedElectron(app)
  app = undefined
  const deadline = Date.now() + 30_000
  while (!await ownedProcessesStopped(pids)) {
    assert.ok(Date.now() < deadline, 'The previous desktop and Runtime must exit before the next launch')
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

try {
  await Promise.all([mkdir(userData), mkdir(dshHome)])
  await writeFile(resolve(dshHome, 'settings.yaml'), JSON.stringify({
    'llm-pi-ai': { providers: { 'native-test': { baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'NATIVE_PAGE_TEST_KEY', api: 'openai-completions', displayName: 'Native Test', models: [{ id: 'native-test-model', name: 'Native Test Model' }] } } },
  }))
  await writeFile(resolve(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  const main = await startDesktop()
  const errors = []
  main.on('pageerror', error => errors.push(error.message))
  for (const [id, text] of [['appearance', /皮肤|Skin/], ['models', /模型|Models/], ['usage', /用量|Usage/], ['sessions', /归档|Archive/]]) {
    const { settings } = await openDockSetting(app, main, id)
    activeSettings = settings
    settings.on('request', request => {
      if (/(?:\/|\.)mutate$/u.test(new URL(request.url()).pathname)) settingsMutations.push({ phase: 'request', path: new URL(request.url()).pathname })
    })
    settings.on('requestfailed', request => {
      if (/(?:\/|\.)mutate$/u.test(new URL(request.url()).pathname)) settingsMutations.push({ phase: 'failed', failure: request.failure()?.errorText })
    })
    settings.on('response', async response => {
      if (!/(?:\/|\.)mutate$/u.test(new URL(response.url()).pathname)) return
      const payload = await response.json().catch(() => undefined)
      const outcomes = []
      const inspect = value => {
        if (value === null || typeof value !== 'object') return
        for (const [key, child] of Object.entries(value)) {
          if (['ok', 'code', 'message', 'revision'].includes(key) && ['string', 'boolean', 'number'].includes(typeof child)) outcomes.push({ key, value: child })
          else if (child !== null && typeof child === 'object') inspect(child)
        }
      }
      inspect(payload)
      settingsMutations.push({ status: response.status(), outcomes })
    })
    settings.on('pageerror', error => errors.push(error.message))
    const section = settings.locator(`[data-dsh-dock-settings="${id}"] > section:not([hidden])`)
    await section.getByText(text).first().waitFor({ timeout: 30_000 })
    assert.ok(await section.locator('button, input, select').count(), `${id} has live controls`)
    assert.equal(await settings.evaluate(() => typeof window.dshDesktop), 'undefined', 'runtime settings remain unprivileged')
    assert.equal(await settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${id} fits its pane`)
    if (id === 'models') {
      await settings.evaluate(() => {
        const original = window.fetch.bind(window)
        window.__nativeSettingsRequests = []
        window.fetch = (...args) => {
          const path = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href).pathname
          const result = original(...args)
          if (path.includes('/settings/')) {
            const entry = { path, started: performance.now() }
            window.__nativeSettingsRequests.push(entry)
            result.then(response => { entry.status = response.status; entry.finished = performance.now() },
              error => { entry.error = error.name; entry.finished = performance.now() })
          }
          return result
        }
      })
      const panels = section.locator('[data-dsh-plugin="model-capabilities"][data-dsh-part="panel"]')
      const capabilities = panels.last()
      await capabilities.waitFor({ timeout: 30_000 })
      const capabilityToggle = capabilities.locator('[data-dsh-part="toggle"]')
      if (await capabilityToggle.getAttribute('aria-expanded') !== 'true') await capabilityToggle.click()
      const configuredModel = capabilities.locator('[data-dsh-part="model-toggle"]').filter({ hasText: 'native-test-model' })
      await configuredModel.waitFor({ timeout: 30_000 })
      await configuredModel.click()
      await capabilities.locator('[data-dsh-part="image-input"] input').check()
      await capabilities.locator('[data-dsh-part="save"]').click()
      await waitForAsyncPageFunction(settings, async () => {
        const payload = await (await fetch('/api/dsh-web-ui-settings/describe', { method: 'POST' })).json()
        return payload.value?.namespaces?.find(entry => entry.ns === 'llm-pi-ai')?.value?.providers?.['native-test']?.models?.[0]?.input?.includes('image') === true
      })
      await settings.waitForFunction(panel => panel.getAttribute('data-dock-dirty') === 'false', await capabilities.elementHandle())
      await capabilities.locator('[data-dsh-part="image-input"] input').uncheck()
      assert.equal(await capabilities.getAttribute('data-dock-dirty'), 'true')
      await capabilities.locator('[data-dsh-part="toggle"]').click()
      assert.equal(await capabilities.locator('[data-dsh-part="image-input"] input').isVisible(), false, 'collapsed draft stays hidden until reopened')
      await settings.evaluate(() => {
        window.__nativeDockSaveDiagnostic = []
        document.addEventListener('click', event => {
          const button = event.target.closest?.('[data-dock-save]')
          if (!button || window.__nativeDockSaveDiagnostic.length >= 8) return
          const fiberKey = Object.keys(button).find(key => key.startsWith('__reactFiber$'))
          let fiber = button[fiberKey]
          while (fiber && fiber.type?.name !== 'CapabilitiesPanel') fiber = fiber.return
          const state = fiber?.memoizedState
          window.__nativeDockSaveDiagnostic.push({ trusted: event.isTrusted, disabled: button.disabled,
            connected: button.isConnected, hidden: button.hidden, phase: state?.memoizedState?.kind,
            revision: state?.next?.memoizedState?.revision, dirty: state?.next?.next?.memoizedState !== null,
            save: state?.next?.next?.next?.next?.next?.memoizedState?.kind })
        }, true)
      })
      const collapsedSaved = await settings.evaluate(`(${saveDockSettingsDrafts.toString()})()`)
      if (!collapsedSaved) console.error('Collapsed capability save diagnostic:', JSON.stringify(await settings.evaluate(() => window.__nativeDockSaveDiagnostic)))
      assert.equal(collapsedSaved, true, 'Save and close also handles collapsed capability drafts')
      await waitForAsyncPageFunction(settings, async () => {
        const payload = await (await fetch('/api/dsh-web-ui-settings/describe', { method: 'POST' })).json()
        return payload.value?.namespaces?.find(entry => entry.ns === 'llm-pi-ai')?.value?.providers?.['native-test']?.models?.[0]?.input?.join() === 'text'
      })
      await capabilities.locator('[data-dsh-part="toggle"]').click()
      console.log('PASS model capability edit persisted through the official settings service')
    }
    await settings.screenshot({ path: resolve(screenshots, `${id}.png`) })
    console.log(`PASS native Dock page: ${id}`)
  }
  const skinState = await main.evaluate(async () => (await fetch('/api/skin-center/v2/catalog')).json())
  assert.equal(skinState.ok, true)
  const skinIds = new Set(skinState.skins.map(entry => entry.manifest.id))
  for (const id of ['blue-fantasy', 'cyber-night', 'dragon-heir', 'furina', 'harbor', 'maid-atelier', 'matrix', 'miku', 'minecraft', 'mint', 'summer-liquid-glass', 'trading', 'whale-mom', 'whale-song', 'xp']) assert.ok(skinIds.has(id), `preserved skin: ${id}`)
  const { dock, settings } = await openDockSetting(app, main, 'appearance')
  const initialMainSkin = await main.getAttribute('html', 'data-dsh-skin')
  let mainNavigations = 0
  main.on('framenavigated', frame => { if (frame === main.mainFrame()) mainNavigations++ })
  const card = settings.getByText('Cyber Night', { exact: true }).locator('xpath=../..')
  await card.getByRole('button', { name: /^(?:试穿|Try on)$/i }).click()
  await settings.waitForFunction(() => document.documentElement.getAttribute('data-dsh-skin') === 'cyber-night')
  assert.equal(await main.getAttribute('html', 'data-dsh-skin'), initialMainSkin, 'try-on does not change the main document')
  await card.getByRole('button', { name: /^(?:应用|启用|Apply|Enable)$/i }).click()
  await main.waitForFunction(() => document.documentElement.getAttribute('data-dsh-skin') === 'cyber-night')
  await dock.waitForFunction(() => document.documentElement.hasAttribute('data-dsh-desktop-palette'))
  const chromeColor = await main.evaluate(() => document.documentElement.style.getPropertyValue('--dsh-desktop-chrome-bg'))
  console.log(`Committed skin caption color: ${chromeColor}`)
  assert.notEqual(chromeColor, '#f7f8fa', 'skin surface differs from the stock chrome')
  await dock.waitForFunction(expected => document.documentElement.style.getPropertyValue('--harness-bg') === expected, chromeColor)
  assert.equal(await dock.evaluate(() => document.documentElement.style.getPropertyValue('--harness-bg')), chromeColor)
  await dock.screenshot({ path: resolve(screenshots, 'skin-synchronized-dock.png') })
  console.log('PASS all 15 skins preserved; preview isolated and committed skin synchronized without reload')
  await settings.evaluate(async () => window.__skinRuntime.controller.switchTo(null, null))
  await main.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-skin'))
  await dock.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-desktop-palette'))
  assert.equal(mainNavigations, 0, 'skin changes preserve the live main document')
  const palette = { background: '#142536', foreground: '#edf4fb', accent: '#719acf', border: '#3c5066' }
  await main.evaluate(async palette => window.dshDesktop.setWindowChromeTheme('dark', palette), palette)
  assert.ok(dock, 'Dock window remains open')
  await dock.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--harness-bg').trim() === '#142536')
  await main.evaluate(async () => window.dshDesktop.setWindowChromeTheme('dark', null))
  await dock.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-desktop-palette'))
  await dock.locator('#plugins-hub-tab').click()
  const inventoryTimings = []
  main.on('requestfinished', request => {
    const path = new URL(request.url()).pathname
    if (!/^\/api\/(?:pluginInventory\/list|pluginManager\/(?:listBundles|listPlugins))$/u.test(path)) return
    const { responseEnd } = request.timing()
    inventoryTimings.push({ path, milliseconds: Math.round(responseEnd) })
  })
  const openedExperimentalAt = performance.now()
  await dock.locator('#plugins-home [data-native-destination="experimental-plugins"]').click()
  const officialExperiments = main.locator('[data-plugin-panel] :is([data-mine-group="experimental"], [data-plugin-group="more"])')
  try {
    await officialExperiments.waitFor({ timeout: 45_000 })
  } catch (error) {
    const pluginPanel = await main.evaluate(() => {
      const panel = document.querySelector('[data-plugin-panel]')
      return {
        mounted: Boolean(panel),
        tabs: [...(panel?.querySelectorAll('[role="tab"]') ?? [])]
          .map(tab => ({ id: tab.id, selected: tab.getAttribute('aria-selected') })),
        groups: [...(panel?.querySelectorAll('[data-plugin-group], [data-mine-group]') ?? [])].map(group => group.dataset.mineGroup ?? group.dataset.pluginGroup),
        status: [...(panel?.querySelectorAll('[role="status"], [role="alert"]') ?? [])]
          .map(element => element.textContent.trim().slice(0, 160)),
      }
    }).catch(() => ({ unavailable: true }))
    const dockError = await dock.locator('#toast').evaluate(element =>
      element.classList.contains('error') ? element.textContent.trim() : null).catch(() => null)
    await main.screenshot({ path: resolve(screenshots, 'official-experimental-plugins-failure.png') }).catch(() => {})
    throw new Error(`Experimental plugins did not open: ${JSON.stringify({ pluginPanel, dockError, inventoryTimings })}`, { cause: error })
  }
  const voiceToggle = officialExperiments.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-voice-input-bundle"]').getByRole('switch')
  await voiceToggle.waitFor({ timeout: 10_000 })
  assert.equal(await voiceToggle.getAttribute('aria-checked'), 'false', 'opening official experimental plugins preserves enablement')
  assert.equal(await voiceToggle.isEnabled(), true, 'official plugin retains an interactive switch')
  await main.screenshot({ path: resolve(screenshots, 'official-experimental-plugins.png') })
  console.log(`PASS Dock opens official experimental plugins in ${Math.round(performance.now() - openedExperimentalAt)}ms ${JSON.stringify(inventoryTimings)}`)
  assert.deepEqual(errors, [], 'native pages have no renderer errors')
  const installed = await openInstalledFeatures(dock, main)
  const initial = await verifyBuiltinFeatures(main, installed, true)
  const statsPackage = '@ningbainb/dsh-live-stats'
  const gitPackage = '@ningbainb/dsh-client-ui-git-graph'
  await installed.locator('[data-plugin-package="' + statsPackage + '"]').screenshot({ path: resolve(screenshots, 'live-stats-default-on.png') })
  const gitOff = await setBuiltinFeatureEnabled(main, installed, gitPackage, false)
  const gitOn = await setBuiltinFeatureEnabled(main, installed, gitPackage, true)
  const statsOff = await setBuiltinFeatureEnabled(main, installed, statsPackage, false)
  await stopDesktop()
  const restarted = await startDesktop()
  const reopened = await openDockSetting(app, restarted, 'usage')
  activeSettings = reopened.settings
  const reopenedList = await openInstalledFeatures(reopened.dock, restarted)
  const afterRestart = await verifyBuiltinFeatures(restarted, reopenedList, false)
  await reopenedList.locator('[data-plugin-package="' + statsPackage + '"]').screenshot({ path: resolve(screenshots, 'live-stats-saved-off.png') })
  await writeFile(resolve(temporary, 'builtin-feature-health.json'), JSON.stringify({ initial, gitOff, gitOn, statsOff, afterRestart }, null, 2) + '\n')
  console.log('PASS ' + initial.members.length + ' owned features have matching live fibers and Installed switches. Git off/on and saved statistics off survived a full restart.')
  console.log(`PASS native plugin pages and palette synchronization; artifacts: ${temporary}`)
} catch (error) {
  console.error(`Native plugin page evidence: ${temporary}`)
  const appearances = await Promise.all((app?.windows() ?? []).map(page => page.evaluate(() => ({
    url: location.href,
    skin: document.documentElement.getAttribute('data-dsh-skin'),
    palette: document.documentElement.getAttribute('data-dsh-desktop-palette'),
    chrome: document.documentElement.style.getPropertyValue('--dsh-desktop-chrome-bg'),
    dock: document.documentElement.style.getPropertyValue('--harness-bg'),
    background: getComputedStyle(document.body).getPropertyValue('--dsw-alias-bg-layer-1'),
  })).catch(() => ({ url: page.url(), unavailable: true }))))
  console.error(`Native window appearances: ${JSON.stringify(appearances)}`)
  console.error(`Settings mutations: ${JSON.stringify(settingsMutations)}`)
  console.error('Native settings requests:', JSON.stringify(await activeSettings?.evaluate(() => window.__nativeSettingsRequests).catch(() => undefined)))
  console.error('Native settings readback:', JSON.stringify(await activeSettings?.evaluate(async () => {
    const response = await fetch('/api/dsh-web-ui-settings/describe', { method: 'POST', signal: AbortSignal.timeout(5_000) })
    const payload = await response.json()
    const entry = payload.value?.namespaces?.find(row => row.ns === 'llm-pi-ai')
    return { status: response.status, ok: payload.ok, revision: entry?.revision,
      models: entry?.value?.providers?.['native-test']?.models?.map(model => ({ id: model.id, input: model.input })) }
  }).catch(error => ({ error: error.message }))))
  console.error('Native dirty forms:', JSON.stringify(await activeSettings?.evaluate(() => [...document.querySelectorAll('[data-dock-dirty="true"]')].map(form => ({
    plugin: form.getAttribute('data-dsh-plugin'),
    saveControls: [...form.querySelectorAll('[data-dock-save]')].map(button => ({ disabled: button.disabled, hidden: button.hidden })),
    alerts: [...form.querySelectorAll('[role="alert"]')].map(alert => alert.textContent),
  }))).catch(() => undefined)))
  const collapsedDraft = activeSettings?.locator('[data-dock-dirty="true"] [data-dsh-part="toggle"][aria-expanded="false"]').first()
  if (collapsedDraft && await collapsedDraft.count()) await collapsedDraft.click().catch(() => {})
  console.error((await activeSettings?.locator('body').innerText().catch(() => '') ?? '').slice(0, 8000))
  await activeSettings?.screenshot({ path: resolve(screenshots, 'failure.png') }).catch(() => {})
  console.error(await readFile(resolve(temporary, 'user-data', 'logs', 'desktop.log'), 'utf8').catch(() => ''))
  throw error
} finally {
  await stopDesktop()
}
