import assert from 'node:assert/strict'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { expandSidebarTools } from './sidebar-tools-fixture.mjs'
import { dismissVisibleStarPrompt, OPEN_STAR_PROMPT_SELECTOR } from './dismiss-onboarding-fixture.mjs'
import { createCodexGrantFixture } from './model-catalog-fixture.mjs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-discovery-surfaces-e2e-'))
const output = resolve(process.env.DSH_DESKTOP_E2E_SCREENSHOT ?? resolve(temporary, 'discovery-surfaces-preview.png'))
const dockOutput = process.env.DSH_DESKTOP_E2E_DOCK_SCREENSHOT
  ? resolve(process.env.DSH_DESKTOP_E2E_DOCK_SCREENSHOT)
  : undefined
const pluginDockOutput = process.env.DSH_DESKTOP_E2E_PLUGIN_SCREENSHOT
  ? resolve(process.env.DSH_DESKTOP_E2E_PLUGIN_SCREENSHOT)
  : undefined
const skillDockOutput = process.env.DSH_DESKTOP_E2E_SKILL_SCREENSHOT
  ? resolve(process.env.DSH_DESKTOP_E2E_SKILL_SCREENSHOT)
  : dockOutput
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const marketInstallId = process.env.DSH_DESKTOP_E2E_MARKET_INSTALL_ID
if (marketInstallId !== undefined && !/^[A-Za-z0-9_-]{20}$/u.test(marketInstallId)) {
  throw new Error('DSH_DESKTOP_E2E_MARKET_INSTALL_ID must be one opaque 20-character market identifier')
}
const runtimeReadyTimeoutMs = Number(process.env.DSH_DESKTOP_E2E_TIMEOUT_MS)
  || (packagedExecutable || process.env.CI ? 120_000 : 90_000)
let electronApp
let page
let extensionWindow

async function diagnosticFiles(root) {
  const files = await readdir(root, { recursive: true }).catch(() => [])
  const diagnostics = []
  for (const relative of files) {
    if (/[\\/]node_modules[\\/]/u.test(relative) || diagnostics.length >= 50) continue
    const path = resolve(root, relative)
    const metadata = await stat(path).catch(() => undefined)
    if (!metadata?.isFile() || metadata.size > 256_000) continue
    if (!/\.(?:json|jsonl|log|txt)$/iu.test(relative)) continue
    const content = await readFile(path, 'utf8').catch(() => '')
    diagnostics.push({ relative, content: content.slice(-8_000) })
  }
  return diagnostics
}

async function dismissFirstRunSurfaces(page) {
  const continueButton = page.getByRole('button', { name: /^(?:继续|Continue)$/u })
  const introDialog = page.getByRole('dialog').filter({ has: continueButton })

  for (let attempt = 0; attempt < 16; attempt += 1) {
    await page.waitForTimeout(250)
    if (await introDialog.isVisible().catch(() => false)) {
      const action = continueButton.last()
      if (await action.isEnabled().catch(() => false)) {
        await action.click({ force: true, timeout: 2_000 }).catch(() => {})
      }
      continue
    }
    if (await dismissVisibleStarPrompt(page)) continue
    if (attempt >= 7) break
  }

  assert.equal(await introDialog.isVisible().catch(() => false), false, 'intro dialog remained visible')
  assert.equal(await page.locator(OPEN_STAR_PROMPT_SELECTOR).count(), 0, 'Star prompt remained open')
}

try {
  // The SDK only lists providers with a grant. Keep the visibility check isolated.
  await mkdir(resolve(temporary, 'dsh-home'), { recursive: true })
  await writeFile(resolve(temporary, 'dsh-home', '.credentials.yaml'), JSON.stringify(createCodexGrantFixture()), { mode: 0o600 })
  electronApp = await electron.launch({
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [resolve(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_USER_DATA: resolve(temporary, 'user-data'),
      DSH_HOME: resolve(temporary, 'dsh-home'),
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
    },
  })
  page = await electronApp.firstWindow()
  page.on('pageerror', error => console.error(`renderer error: ${error.message}`))
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: runtimeReadyTimeoutMs })
  await page.waitForSelector('style[data-plugin="@ningbainb/dsh-client-ui-web-ui-settings"]', {
    state: 'attached',
    timeout: runtimeReadyTimeoutMs,
  })
  await page.waitForSelector('style[data-plugin="@deepseek-ai/dsh-client-ui-model-selection"]', {
    state: 'attached',
    timeout: runtimeReadyTimeoutMs,
  })
  await dismissFirstRunModelChooserWhenShown(page)
  await dismissFirstRunSurfaces(page)

  const chatGptAuth = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-chatgpt-auth/state', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return { status: response.status, result: await response.json() }
  })
  assert.equal(chatGptAuth.status, 200, JSON.stringify(chatGptAuth))
  assert.equal(chatGptAuth.result?.ok, true, JSON.stringify(chatGptAuth))
  assert.equal(chatGptAuth.result?.value?.available, true, JSON.stringify(chatGptAuth))
  assert.equal(chatGptAuth.result?.value?.writable, true, JSON.stringify(chatGptAuth))
  assert.ok(
    chatGptAuth.result?.value?.methods?.some(method => method.id === 'oauth'),
    `ChatGPT OAuth is absent from the authorization bridge: ${JSON.stringify(chatGptAuth)}`,
  )

  const chatGptBrowserProbe = await page.evaluate(async () => {
    const post = async (path, body = {}) => {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: response.status, result: await response.json() }
    }

    let snapshot = await post('/api/dsh-chatgpt-auth/begin', { loginMode: 'browser' })
    const deadline = Date.now() + 15_000
    while (
      Date.now() < deadline
      && snapshot.result?.value?.phase !== 'failed'
      && snapshot.result?.value?.notice?.url === undefined
    ) {
      await new Promise(resolve => setTimeout(resolve, 250))
      snapshot = await post('/api/dsh-chatgpt-auth/state')
    }
    await post('/api/dsh-chatgpt-auth/cancel')
    return snapshot
  })
  assert.equal(chatGptBrowserProbe.status, 200, JSON.stringify(chatGptBrowserProbe))
  assert.equal(chatGptBrowserProbe.result?.ok, true, JSON.stringify(chatGptBrowserProbe))
  assert.notEqual(chatGptBrowserProbe.result?.value?.phase, 'failed', JSON.stringify(chatGptBrowserProbe))
  assert.ok(chatGptBrowserProbe.result?.value?.notice?.url, JSON.stringify(chatGptBrowserProbe))
  assert.notEqual(chatGptBrowserProbe.result?.value?.prompt?.kind, 'select', JSON.stringify(chatGptBrowserProbe))

  const nudge = page.getByText(/插件、技能和桌面核心功能在这里|Plugins, skills, and core Desktop features are here/u)
  await nudge.waitFor({ state: 'visible' })
  const nudgeGeometry = await nudge.locator('..').evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return {
      parentIsBody: element.parentElement === document.body,
      left: bounds.left,
      top: bounds.top,
      right: bounds.right,
      bottom: bounds.bottom,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    }
  })
  assert.equal(nudgeGeometry.parentIsBody, true, JSON.stringify(nudgeGeometry))
  assert.ok(nudgeGeometry.left >= 0 && nudgeGeometry.top >= 0, JSON.stringify(nudgeGeometry))
  assert.ok(
    nudgeGeometry.right <= nudgeGeometry.viewportWidth && nudgeGeometry.bottom <= nudgeGeometry.viewportHeight,
    JSON.stringify(nudgeGeometry),
  )

  const workspacePath = resolve(temporary, 'discovery-workspace')
  await mkdir(workspacePath)
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async (_parent, options) => {
      if (!options?.properties?.includes('openDirectory')) throw new Error('expected a directory-only native picker')
      return { canceled: false, filePaths: [path] }
    }
  }, workspacePath)
  const selectWorkspace = page.getByRole('button', { name: /选择工作区|Choose workspace/iu }).first()
  await selectWorkspace.click()
  const directoryDialog = page.getByRole('dialog', { name: /^(选择工作区|Choose workspace)$/iu })
  await directoryDialog.waitFor({ state: 'visible' })
  await directoryDialog.getByRole('button', { name: /点击选择项目文件夹|Choose a project folder/iu }).click()
  await page.waitForFunction(() => document.querySelector('[data-dsh-project-dialog] form input')?.value === 'discovery-workspace')
  await directoryDialog.getByRole('button', { name: /^(创建项目|Create project)$/iu }).click()
  await directoryDialog.waitFor({ state: 'hidden' })

  await selectWorkspace.click()
  const search = directoryDialog.locator('[data-dsh-project-search]')
  await search.fill('discovery-workspace')
  await search.press('ArrowDown')
  await page.waitForFunction(() => document.activeElement?.matches('[data-dsh-project-dialog] section button')
    && document.activeElement.textContent.includes('discovery-workspace'))
  await page.keyboard.press('Escape')
  assert.equal(await search.inputValue(), '')
  await search.press('Escape')
  await directoryDialog.waitFor({ state: 'hidden' })

  const modelTrigger = page.locator('[data-slot="conversation.input.model"] button').first()
  await modelTrigger.waitFor({ state: 'visible' })
  await modelTrigger.click()
  const modelMenu = page.getByRole('menu', { name: /模型选择器|Model selector/u })
  await modelMenu.waitFor({ state: 'visible' })
  await modelMenu.getByRole('menuitem', { name: /^(模型|Models)/u }).click()
  await modelMenu.getByRole('menuitemradio').first().waitFor({ state: 'visible' })

  const groups = await modelMenu.locator('section').evaluateAll((elements) => elements.map((element) => ({
    name: element.getAttribute('aria-label') || element.querySelector('[class*="providerTitle"]')?.textContent?.trim(),
    models: Array.from(element.querySelectorAll('[role="menuitemradio"]')).map(model => model.textContent?.trim()),
  })))
  const codex = groups.find(group => /codex/iu.test(group.name ?? ''))
  assert.ok(codex, `OpenAI Codex provider is absent from the model selector: ${JSON.stringify(groups)}`)
  assert.ok(codex.models.length > 0, `OpenAI Codex has no selectable models: ${JSON.stringify(codex)}`)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expandSidebarTools(page)
  const pluginManagementTrigger = page.getByRole('button', { name: /^(?:插件|Plugins)$/u })
  const skillManagementTrigger = page.getByRole('button', { name: /^(?:技能中心|Skill Center)$/u })
  await pluginManagementTrigger.waitFor({ state: 'visible' })
  await skillManagementTrigger.waitFor({ state: 'visible' })
  assert.equal(await pluginManagementTrigger.count(), 1, 'Desktop must expose exactly one plugin-management shortcut')
  assert.equal(await skillManagementTrigger.count(), 1, 'Desktop must expose exactly one skill-management shortcut')
  assert.equal(await pluginManagementTrigger.getAttribute('data-dsh-desktop-management-entry'), 'plugins')
  assert.equal(await skillManagementTrigger.getAttribute('data-dsh-desktop-management-entry'), 'skills')
  assert.equal(await page.locator('[data-dsh-skill-explorer-entry]').isVisible(), true)
  const dockEntryTrigger = page.getByRole('button', { name: /打开拓展坞|Open Extension Dock/u })
  await dockEntryTrigger.waitFor({ state: 'visible' })
  const dockEntryGeometry = await dockEntryTrigger.evaluate((button) => {
    const bounds = button.getBoundingClientRect()
    const icon = button.querySelector('img')?.getBoundingClientRect()
    const ancestry = []
    let current = button.parentElement
    for (let depth = 0; current !== null && depth < 5; depth += 1, current = current.parentElement) {
      const rect = current.getBoundingClientRect()
      const style = getComputedStyle(current)
      ancestry.push({
        tag: current.tagName,
        className: current.className,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        overflow: style.overflow,
        display: style.display,
        flexWrap: style.flexWrap,
      })
    }
    return {
      wide: button.parentElement?.getAttribute('data-wide'),
      text: button.textContent?.trim(),
      left: bounds.left,
      right: bounds.right,
      top: bounds.top,
      bottom: bounds.bottom,
      icon: icon === undefined ? undefined : { left: icon.left, right: icon.right, top: icon.top, bottom: icon.bottom },
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      ancestry,
    }
  })
  assert.equal(dockEntryGeometry.wide, 'wide', JSON.stringify(dockEntryGeometry))
  assert.match(dockEntryGeometry.text ?? '', /打开拓展坞|Open Extension Dock/u)
  const actionSlot = dockEntryGeometry.ancestry.find(ancestor => /footerActions/u.test(String(ancestor.className)))
  assert.ok(actionSlot, JSON.stringify(dockEntryGeometry))
  // A display:contents slot has no box. Check the containing footer in both axes.
  const footerActions = actionSlot.display === 'contents'
    ? dockEntryGeometry.ancestry.find(ancestor => /footArea/u.test(String(ancestor.className))) : actionSlot
  assert.ok(footerActions, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.top >= footerActions.top && dockEntryGeometry.bottom <= footerActions.bottom, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.left >= footerActions.left, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.right <= footerActions.right, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.icon, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.icon.left >= dockEntryGeometry.left, JSON.stringify(dockEntryGeometry))
  assert.ok(dockEntryGeometry.icon.right <= dockEntryGeometry.right, JSON.stringify(dockEntryGeometry))
  await page.screenshot({ path: output })

  const nativeManagement = await page.locator('html[data-dsh-model-settings="ready"]').count() === 1
  const openPlugins = async () => {
    await pluginManagementTrigger.click()
    if (!nativeManagement) return
    const panel = page.locator('[data-plugin-panel]')
    await panel.waitFor({ state: 'visible' })
    await panel.getByText(/^(已安装|Installed)$/u).first().waitFor()
    await panel.getByText(/^(发现|Discover)$/u).first().waitFor()
    await dockEntryTrigger.click()
  }
  const extensionWindowPromise = electronApp.waitForEvent('window', {
    predicate: candidate => candidate.url().includes('extensions.html'),
    timeout: 10_000,
  }).catch(() => electronApp.windows().find(candidate => candidate.url().includes('extensions.html')))
  await openPlugins()
  extensionWindow = await extensionWindowPromise
  assert.ok(extensionWindow, 'plugin-management shortcut did not open extensions.html')
  if (nativeManagement) await extensionWindow.locator('#plugins-hub-tab').click()
  await extensionWindow.locator(nativeManagement ? '#plugins-home' : '#plugins').waitFor({ state: 'visible' })
  await extensionWindow.waitForFunction(() => document.querySelector('#plugins-hub-tab')?.getAttribute('aria-selected') === 'true')
  assert.equal(await extensionWindow.locator('#plugins-hub-tab').getAttribute('aria-selected'), 'true')
  if (pluginDockOutput) await extensionWindow.screenshot({ path: pluginDockOutput })

  await page.bringToFront()
  await skillManagementTrigger.click()
  await extensionWindow.locator('#skills').waitFor({ state: 'visible' })
  await extensionWindow.waitForFunction(() => document.querySelector('#skills-tab')?.getAttribute('aria-selected') === 'true')
  assert.equal(await extensionWindow.locator('#skills-tab').getAttribute('aria-selected'), 'true')
  assert.equal(
    electronApp.windows().filter(candidate => candidate.url().includes('extensions.html')).length,
    1,
    'management shortcuts must reuse the singleton Extension Dock window',
  )
  if (skillDockOutput) await extensionWindow.screenshot({ path: skillDockOutput })

  await page.bringToFront()
  if (nativeManagement) await dockEntryTrigger.click()
  else await pluginManagementTrigger.click()
  if (nativeManagement) await extensionWindow.locator('#plugins-hub-tab').click()
  await extensionWindow.locator(nativeManagement ? '#plugins-home' : '#plugins').waitFor({ state: 'visible' })
  assert.equal(await extensionWindow.locator('#plugins-hub-tab').getAttribute('aria-selected'), 'true')

  let installedMarketPlugin
  if (marketInstallId !== undefined) {
    await extensionWindow.locator('#market-tab').click()
    const marketPlugin = await extensionWindow.evaluate(async (id) => {
      const catalog = await window.dshDesktop.listCommunityMarket()
      return catalog.plugins.find((plugin) => plugin.id === id)
    }, marketInstallId)
    assert.ok(marketPlugin, `market plugin ${marketInstallId} is absent from the live catalog`)
    await extensionWindow.locator('#market-query').fill(marketPlugin.name)
    const installButton = extensionWindow.locator(`[data-install-market-plugin="${marketInstallId}"]`)
    await installButton.waitFor({ state: 'visible' })
    const mainNavigations = []
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) mainNavigations.push(frame.url())
    })
    await installButton.click()
    const activationMessage = extensionWindow.locator('#activation-message')
    await activationMessage.filter({ hasText: /已安装并通过启动检查/u }).waitFor({
      state: 'visible',
      timeout: runtimeReadyTimeoutMs,
    })
    assert.ok(page.url().startsWith('dsh-runtime://app/'), `market install left the main Runtime surface: ${page.url()}`)
    assert.equal(
      mainNavigations.some(url => url.startsWith('file:')),
      false,
      `market install flashed the startup surface: ${JSON.stringify(mainNavigations)}`,
    )
    installedMarketPlugin = marketPlugin.name
  }

  console.log(JSON.stringify({
    nudgeGeometry,
    dockEntryGeometry,
    codexProvider: codex.name,
    codexModels: codex.models,
    chatGptAuth: {
      available: chatGptAuth.result.value.available,
      writable: chatGptAuth.result.value.writable,
      methods: chatGptAuth.result.value.methods.map(method => method.id),
      browserModeReachedCallbackWait: chatGptBrowserProbe.result.value.notice?.url !== undefined,
      browserModePromptKind: chatGptBrowserProbe.result.value.prompt?.kind,
    },
    installedMarketPlugin,
    screenshot: output,
    dockScreenshot: skillDockOutput,
    pluginDockScreenshot: pluginDockOutput,
  }))
} catch (error) {
  console.error(JSON.stringify({
    failure: error instanceof Error ? error.message : String(error),
    pageUrl: page?.url(),
    pageText: await page?.locator('body').innerText().catch(() => undefined),
    extensionText: await extensionWindow?.locator('body').innerText().catch(() => undefined),
    userData: await diagnosticFiles(resolve(temporary, 'user-data')),
    dshHome: await diagnosticFiles(resolve(temporary, 'dsh-home')),
  }))
  throw error
} finally {
  await electronApp?.close()
  if (process.env.DSH_DESKTOP_KEEP_E2E === '1') console.error(`preserved E2E state: ${temporary}`)
  else await rm(temporary, { recursive: true, force: true })
}
