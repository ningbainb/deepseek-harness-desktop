import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createFixtureSession } from '../../../shared/tests/session-fixture.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import { parseStartupTimings } from './startup-metrics.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { openNativeSettings } from './native-settings-fixture.mjs'
import { useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { verifyReleaseGuideNavigation } from './release-guide-navigation-fixture.mjs'
import { getReleaseGuide } from '../src/release-guide.mjs'
import { SECONDARY_WINDOW_PARTITION } from '../src/electron-app.mjs'
import { DEFAULT_STARTUP_TIMEOUT_MS } from '../src/runtime-controller.mjs'
import { COMMUNITY_QQ_GROUP, COMMUNITY_QQ_URL } from '../src/community-links.mjs'
import { appendSessionLogText, findSessionLogs, readSessionLogText, waitForSessionLog } from './session-log-fixture.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const screenshotArgument = process.argv.find((argument) => argument.toLowerCase().endsWith('.png'))
const screenshot = screenshotArgument ? resolve(screenshotArgument) : undefined
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const runtimeReadyTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-window-chrome-e2e-'))
const userData = resolve(temporary, 'user-data')
const dshHome = resolve(temporary, 'dsh-home')
const traceDirectory = process.env.DSH_DESKTOP_WINDOW_CHROME_TRACE_DIRECTORY
  ? resolve(process.env.DSH_DESKTOP_WINDOW_CHROME_TRACE_DIRECTORY) : undefined
const releaseGuideScreenshotDir = process.env.DSH_DESKTOP_RELEASE_GUIDE_SCREENSHOT_DIR
  ? resolve(process.env.DSH_DESKTOP_RELEASE_GUIDE_SCREENSHOT_DIR) : undefined
const diagnostic = { temporary, stage: 'startup' }
const settingsActivationErrors = []
const releaseGuideEvidence = []
let electronApp
let page

async function releaseGuideModelButton(guide) {
  const [version, locale] = await Promise.all([guide.getAttribute('data-version'), guide.getAttribute('lang')])
  const model = getReleaseGuide(version)?.[locale]?.items.find(item => item.actionKind === 'models')
  assert.ok(model?.actionLabel, 'The current localized release guide must offer a model settings action')
  return guide.getByRole('button', { name: model.actionLabel, exact: true })
}

async function waitForRuntimeWindow(application, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = application.windows().find((candidate) => /^dsh-runtime:\/\/app\//u.test(candidate.url()))
    if (page !== undefined) return page
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
  }
  throw new Error('runtime window did not appear before the E2E timeout')
}

function attachRendererDiagnostics(window) {
  window.on('pageerror', (error) => console.error(`renderer error: ${error.message}`))
  window.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      const location = message.location()
      const suffix = location.url ? ` (${location.url}:${location.lineNumber}:${location.columnNumber})` : ''
      const detail = message.text()
      if (detail.includes('@ningbainb/dsh-client-ui-web-ui-settings: failed:')) settingsActivationErrors.push(detail)
      console.error(`renderer console ${message.type()}: ${detail}${suffix}`)
    }
  })
}

async function assertReleaseGuideLayout(guide) {
  const layout = await guide.evaluate((root) => {
    const panel = root.querySelector('[role="dialog"]')
    const list = root.querySelector('.dsh-rg-grid')
    const cards = [...list.querySelectorAll('article')]
    const rects = cards.map((el) => el.getBoundingClientRect())
    const bounds = panel.getBoundingClientRect()
    const narrow = matchMedia('(max-width: 580px)').matches
    const expectedColumns = narrow ? 1 : 2
    const columns = new Set(rects.map(rect => Math.round(rect.left))).size
    const cardActions = [...list.querySelectorAll('.dsh-rg-action')]
    const actionsBelowCopy = cardActions.every(action => {
      const copy = action.closest('article').querySelector('.dsh-rg-copy')
      return action.getBoundingClientRect().top >= copy.getBoundingClientRect().bottom - 1
    })
    return {
      expectedColumns,
      columns,
      rowsSeparated: rects.every((rect, index) => index < expectedColumns || rect.top >= rects[index - expectedColumns].bottom - 1),
      insideWindow: bounds.top >= 0 && bounds.bottom <= innerHeight + 1 &&
        bounds.left >= 0 && bounds.right <= innerWidth + 1,
      horizontalOverflow: list.scrollWidth - list.clientWidth,
      actionsBelowCopy,
      actionCount: cardActions.length,
      background: getComputedStyle(panel).backgroundColor,
    }
  })
  assert.equal(layout.columns, layout.expectedColumns, JSON.stringify(layout))
  assert.equal(layout.rowsSeparated, true, JSON.stringify(layout))
  assert.equal(layout.insideWindow, true, JSON.stringify(layout))
  assert.ok(layout.horizontalOverflow <= 1, JSON.stringify(layout))
  assert.ok(layout.actionCount > 0 && layout.actionsBelowCopy, JSON.stringify(layout))
  assert.notEqual(layout.background, 'rgba(0, 0, 0, 0)')
}

try {
  await seedPrimaryRuntimePermissionForTest({ userData })
  const launchOptions = {
    executablePath: packagedExecutable || electronPath,
    // Chrome reads the document language at mount. Keep both launches in
    // the locale under test, including on English Windows runners.
    args: ['--lang=zh-CN', ...(packagedExecutable ? [] : [resolve(appDir, 'src', 'main.mjs')])],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_USER_DATA: userData,
      DSH_HOME: dshHome,
      // Window geometry is independent of the network updater. Keep this E2E
      // deterministic and leave packaged updater integrity to pack:verify.
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_AGENTS_HOME: resolve(temporary, 'agents-home'),
    },
  }
  electronApp = await electron.launch(launchOptions)
  await useChineseFixtureLocale(electronApp)
  electronApp.process().stdout?.on('data', (chunk) => process.stdout.write(chunk))
  electronApp.process().stderr?.on('data', (chunk) => process.stderr.write(chunk))
  const startupPage = await electronApp.firstWindow()
  for (const window of electronApp.windows()) {
    attachRendererDiagnostics(window)
  }
  electronApp.on('window', attachRendererDiagnostics)
  try {
    page = await waitForRuntimeWindow(electronApp, runtimeReadyTimeoutMs)
  } catch (error) {
    const runtimeLog = await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8').catch(() => '')
    console.error(`runtime did not become ready; recent log:\n${runtimeLog.slice(-4_000) || '(no runtime log)'}`)
    console.error(`startup surface:\n${(await startupPage.locator('body').innerText().catch(() => '')).slice(-2_000) || '(unavailable)'}`)
    throw error
  }
  try {
    await page.waitForSelector('#dsh-desktop-window-chrome')
  } catch (error) {
    console.error(`window chrome missing at ${page.url()}: ${(await page.locator('body').innerText()).slice(0, 1_000)}`)
    throw error
  }
  await page.waitForSelector('style[data-plugin="@ningbainb/dsh-client-ui-mode-switcher"]', {
    state: 'attached',
    timeout: runtimeReadyTimeoutMs,
  })
  // Plugin CSS can arrive before React mounts the frame measured below.
  try {
    await page.locator('[data-dsh-frame]').waitFor({ state: 'visible', timeout: runtimeReadyTimeoutMs })
  } catch (error) {
    console.error('window frame not ready', JSON.stringify(await page.evaluate(() => ({
      url: location.href,
      ready: document.readyState,
      body: document.body.innerText.slice(0, 4000),
      plugins: [...document.querySelectorAll('style[data-plugin]')].map(element => element.dataset.plugin),
      rightbarCount: document.querySelectorAll('[data-rightbar-col]').length,
      sidebarHostCount: document.querySelectorAll('[data-dsh-better-sidebar]').length,
      shellContext: window.dshDesktop?.shellContext,
      sidebarResources: performance.getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => name.includes('sidebar')),
      bootEntries: window.__DSH_BOOT__?.entries?.filter((entry) => entry.id.includes('sidebar')).map((entry) => ({
        id: entry.id,
        inject: entry.inject,
      })),
    }))))
    const sidebarInventory = await page.evaluate(async () => {
      const response = await fetch('/api/pluginInventory/list', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: crypto.randomUUID(),
          method: 'pluginInventory/list',
          payload: { args: {} },
        }),
      })
      const body = await response.json().catch(() => undefined)
      return {
        status: response.status,
        entries: body?.result?.value?.entries?.filter((entry) =>
          entry.moduleName?.includes('better-sidebar') || entry.entryId?.includes('better-sidebar')),
        error: body?.result?.error,
      }
    }).catch((probeError) => ({ error: String(probeError) }))
    console.error(`sidebar inventory: ${JSON.stringify(sidebarInventory)}`)
    const runtimeLog = await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8').catch(() => '')
    console.error(`window frame runtime log:\n${runtimeLog.slice(-8_000) || '(no runtime log)'}`)
    throw error
  }
  const workspacePath = resolve(temporary, 'window-chrome-workspace')
  await mkdir(workspacePath)
  const workspace = await page.evaluate(async path => {
    const response = await fetch('/api/workspace/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'workspace/create',
        payload: { args: { request: { path } } } }),
    })
    return { status: response.status, body: await response.json() }
  }, workspacePath)
  assert.equal(workspace.status, 200)
  assert.equal(workspace.body.result.ok, true)
  const workspaceValue = workspace.body.result.value
  const workspaceId = workspaceValue.workspace?.workspaceId ?? workspaceValue.workspaceId
  assert.equal(typeof workspaceId, 'string')
  const session = await page.evaluate(async workspaceId => {
    const response = await fetch('/api/session/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'session/create',
        payload: { args: { request: { workspaceId } } } }),
    })
    return { status: response.status, body: await response.json() }
  }, workspaceId)
  assert.equal(session.status, 200)
  assert.equal(session.body.result.ok, true)
  assert.equal(typeof session.body.result.value.sessionId, 'string')
  const sessionId = session.body.result.value.sessionId
  const renamed = await page.evaluate(async sessionId => {
    const response = await fetch('/api/session/rename', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'session/rename',
        payload: { args: { request: { sessionId, title: 'Window chrome controls fixture' } } } }),
    })
    return { status: response.status, body: await response.json() }
  }, sessionId)
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.result.ok, true)
  diagnostic.sessionId = sessionId
  if (traceDirectory) diagnostic.beforeShutdownCheckpoint = await readFile(resolve(dshHome, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error))
  await waitForSessionLog(resolve(dshHome, 'sessions'), sessionId)
  await electronApp.close()
  const logs = await findSessionLogs(resolve(dshHome, 'sessions'))
  const histories = await Promise.all(logs.map(async path => ({ path, text: await readSessionLogText(path) })))
  const matchingLogs = histories.filter(history => JSON.parse(history.text.split('\n', 1)[0]).id === sessionId)
  assert.equal(matchingLogs.length, 1)
  const logPath = matchingLogs[0].path
  const lines = matchingLogs[0].text.trimEnd().split(/\r?\n/u)
  assert.equal(JSON.parse(lines[0]).id, sessionId)
  const prefix = lines.slice(1).filter(Boolean).map(line => JSON.parse(line))
  const fixtureSession = createFixtureSession(SessionId(sessionId), prefix)
  fixtureSession.append('turn/start', { turn: 1 })
  fixtureSession.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Window chrome controls fixture' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  fixtureSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const appended = fixtureSession.snapshotEvents().slice(prefix.length)
  assert.equal(appended.length, 4)
  assert.deepEqual(appended.map(event => event.seq), Array.from({ length: 4 }, (_value, index) => prefix.length + index))
  await appendSessionLogText(logPath, appended.map(event => JSON.stringify(event)).join('\n') + '\n')
  for (const history of histories.filter(history => history.path !== logPath)) {
    assert.equal(await readSessionLogText(history.path), history.text)
  }
  await writeFile(resolve(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [] }))
  diagnostic.stage = 'relaunch'
  electronApp = await electron.launch(launchOptions)
  await useChineseFixtureLocale(electronApp)
  page = await waitForRuntimeWindow(electronApp, runtimeReadyTimeoutMs)
  attachRendererDiagnostics(page)
  await page.locator('[data-dsh-frame]').waitFor({ state: 'visible', timeout: runtimeReadyTimeoutMs })
  const group = page.getByRole('treeitem').filter({ hasText: 'window-chrome-workspace' }).first()
  await group.waitFor({ state: 'visible', timeout: 30_000 })
  if (traceDirectory) diagnostic.groupBeforeSelection = await group.evaluate(element => ({
    expanded: element.getAttribute('aria-expanded'), text: element.textContent,
  }))
  if (await group.getAttribute('aria-expanded') !== 'true') await group.dispatchEvent('click')
  if (traceDirectory) diagnostic.groupAfterSelection = await group.evaluate(element => ({
    expanded: element.getAttribute('aria-expanded'), text: element.textContent,
  }))
  const sessions = await page.evaluate(async () => {
    const response = await fetch('/api/session/list', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'session/list',
        payload: { args: { _request: {} } } }),
    })
    return { status: response.status, body: await response.json() }
  })
  assert.equal(sessions.status, 200)
  assert.equal(sessions.body.result.ok, true)
  const summary = sessions.body.result.value.items.find(item =>
    (item.id ?? item.sessionId) === session.body.result.value.sessionId)
  assert.ok(summary)
  diagnostic.listedSession = summary
  diagnostic.stage = 'restored-session-row'
  const sessionRow = page.getByRole('treeitem').filter({ hasText: 'Window chrome controls fixture' }).last()
  await sessionRow.waitFor({ state: 'visible', timeout: 30_000 })
  diagnostic.stage = 'window-controls'
  await sessionRow.dispatchEvent('click')
  await page.locator('[data-composer-card="true"]').waitFor({ state: 'visible' })
  const starPrompt = page.locator('#dsh-desktop-star-prompt')
  const introContinueButton = page.getByRole('button', { name: /^(?:继续|Continue)$/u })
  const introDialog = page.getByRole('dialog').filter({ has: introContinueButton })
  if (await introDialog.isVisible()) {
    assert.equal(await page.locator('#dsh-desktop-star-prompt[data-open="true"]').count(), 0)
    await assertDialogUsesSafeViewport(introDialog)
    await introDialog.getByRole('button', { name: /^(?:继续|Continue)$/u }).click()
    await introDialog.waitFor({ state: 'hidden' })
  }
  assert.equal(await page.locator('#dsh-desktop-star-prompt[data-open="true"]').count(), 0,
    'opening an existing session does not count toward the Star prompt')
  const starPromptProgress = await page.evaluate(async id => {
    const outcomes = []
    for (const turn of [2, 3, 4]) outcomes.push(await window.dshDesktop.recordStarPromptSuccess(id, turn))
    return outcomes
  }, sessionId)
  assert.deepEqual(starPromptProgress, [false, false, true], 'only the third new success opens the Star prompt')
  await page.locator('#dsh-desktop-star-prompt[data-open="true"]').waitFor({ state: 'visible', timeout: 10_000 })
  const starDialog = starPrompt.getByRole('dialog')
  await assertDialogUsesSafeViewport(starDialog)
  await starDialog.getByRole('button', { name: '先继续使用', exact: true }).click()
  await starPrompt.waitFor({ state: 'hidden' })
  const sidebarExpand = page.locator('[data-sidebar-right-expand]:visible')
  if (await sidebarExpand.count()) await sidebarExpand.click()
  try {
    await page.locator('[class*="_toggleCluster"]:visible, [data-sidebar-right-panel] [data-dockkit-strip-chrome]:visible').first().waitFor({ state: 'visible', timeout: runtimeReadyTimeoutMs })
  } catch (error) {
    console.error('native layout controls', JSON.stringify(await page.evaluate(() =>
      [...document.querySelectorAll('[data-sidebar-right-panel] button, [data-sidebar-right-expand]')].map(button => ({
        label: button.getAttribute('aria-label'),
        bounds: button.getBoundingClientRect().toJSON(),
        ancestors: (() => {
          const ancestors = []
          for (let element = button.parentElement; element && ancestors.length < 4; element = element.parentElement) {
            ancestors.push({ className: element.className, attributes: [...element.attributes]
              .filter(attribute => attribute.name.startsWith('data-')).map(attribute => [attribute.name, attribute.value]) })
          }
          return ancestors
        })(),
      })))))
    if (screenshot) await page.screenshot({ path: screenshot })
    throw error
  }
  const state = await page.evaluate(() => ({
    chromeCount: document.querySelectorAll('#dsh-desktop-window-chrome').length,
    chromeText: document.querySelector('#dsh-desktop-window-chrome')?.textContent,
    backdropFilter: getComputedStyle(document.querySelector('#dsh-desktop-window-chrome')).backdropFilter,
    iconCount: document.querySelectorAll('.dsh-window-chrome-icon').length,
    menusRight: document.querySelector('.dsh-window-chrome-menus')?.getBoundingClientRect().right,
    paddingTop: getComputedStyle(document.body).paddingTop,
    rootBounds: (() => {
      const bounds = document.querySelector('body > #root')?.getBoundingClientRect()
      return bounds ? { top: bounds.top, bottom: bounds.bottom, height: bounds.height } : undefined
    })(),
    frameBounds: (() => {
      const bounds = document.querySelector('[data-dsh-frame]')?.getBoundingClientRect()
      return bounds ? { top: bounds.top, bottom: bounds.bottom, height: bounds.height } : undefined
    })(),
    theme: document.documentElement.dataset.dshDesktopChromeTheme,
    runtimeQuery: (() => {
      const query = new URL(location.href).searchParams
      return {
        mode: query.get('dsh-desktop-mode'),
        platform: query.get('dsh-desktop-platform'),
      }
    })(),
    shellContext: window.dshDesktop?.shellContext,
    locationSearch: location.search,
    sidebarToggles: [...document.querySelectorAll('[data-dsh-panel-host] button')].filter(button => !button.closest('[data-dsh-desktop-layout-relocated="true"]')).map((button) => {
      const rect = button.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        hitChrome: Boolean(hit?.closest('#dsh-desktop-window-chrome')),
      }
    }),
    layoutCluster: (() => {
      const cluster = [...document.querySelectorAll('[class*="_toggleCluster"], [data-sidebar-right-panel] [data-dockkit-strip-chrome]')]
        .find(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
      if (!cluster) return undefined
      const style = getComputedStyle(cluster)
      const rect = cluster.getBoundingClientRect()
      // Chromium can subtract two float coordinates with DPI residuals.
      // Compare exact sizes at Chromium's 1/64 CSS px layout precision.
      const layoutPixels = value => Math.round(value * 64) / 64
      const buttons = [...cluster.querySelectorAll(':scope > button')].map(button => {
        const buttonRect = button.getBoundingClientRect()
        return {
          width: layoutPixels(buttonRect.width),
          height: layoutPixels(buttonRect.height),
          centerDelta: buttonRect.top + buttonRect.height / 2 - (rect.top + rect.height / 2),
        }
      })
      return {
        controls: buttons.length,
        buttons,
        width: layoutPixels(rect.width),
        height: layoutPixels(rect.height),
        padding: style.padding,
        borderRadius: style.borderRadius,
        borderWidth: style.borderWidth,
        outlineStyle: style.outlineStyle,
        boxShadow: style.boxShadow,
      }
    })(),
    url: location.href,
  }))
  const requiredChromeEntries = [
    '工具',
    '内置终端Ctrl+Alt+T',
    '扩展坞Ctrl+Shift+X',
    '从其他 AI 工具导入',
    '鲸屿捉虫',
    '图鉴与衣橱',
    '3D 工作室',
    '帮助',
    '加入社群',
    '提交建议',
    'GitHub 项目',
    '隐私政策',
    '导出诊断日志',
    '检查更新',
  ]
  for (const entry of requiredChromeEntries) {
    assert.ok(state.chromeText?.includes(entry), `window chrome is missing menu entry: ${entry}`)
  }
  assert.equal(state.theme, 'light')
  assert.equal(state.backdropFilter, 'none')
  assert.equal(state.iconCount, 0)
  const viewportWidth = await page.evaluate(() => innerWidth)
  const viewportHeight = await page.evaluate(() => innerHeight)
  assert.ok(
    Number(state.menusRight) <= viewportWidth - 139,
    `Top menus overlap the native caption area: ${JSON.stringify({ menusRight: state.menusRight, viewportWidth })}`,
  )
  assert.equal(state.paddingTop, '32px')
  assert.deepEqual(state.shellContext, { mode: 'advanced', platform: process.platform })
  assert.ok(state.runtimeQuery.mode === null || state.runtimeQuery.mode === 'advanced')
  assert.ok(state.runtimeQuery.platform === null || state.runtimeQuery.platform === process.platform)
  assert.equal(new URLSearchParams(state.locationSearch).has('token'), false)
  if (state.sidebarToggles.length > 0) {
    assert.ok(
      state.sidebarToggles.every((toggle) => toggle.top >= 32 && !toggle.hitChrome),
      `right-sidebar toggles overlap the native title bar: ${JSON.stringify(state.sidebarToggles)}`,
    )
  }
  if (!state.layoutCluster) {
    const controls = await page.evaluate(() =>
      [...document.querySelectorAll('button')].filter(button => {
        const bounds = button.getBoundingClientRect()
        return bounds.width > 0 && bounds.height > 0 && bounds.top < 100
      }).map(button => ({
        label: button.getAttribute('aria-label'), title: button.getAttribute('title'),
        className: button.className, slot: button.getAttribute('data-slot'),
        parentClass: button.parentElement?.className,
        parentSlot: button.parentElement?.getAttribute('data-slot'),
        parentAttributes: [...button.parentElement?.attributes ?? []]
          .filter(attribute => attribute.name.startsWith('data-')).map(attribute => [attribute.name, attribute.value]),
        ancestors: (() => {
          const ancestors = []
          for (let element = button.parentElement; element && ancestors.length < 6; element = element.parentElement) {
            ancestors.push({ className: element.className, data: [...element.attributes]
              .filter(attribute => attribute.name.startsWith('data-')).map(attribute => [attribute.name, attribute.value]) })
          }
          return ancestors
        })(),
      })))
    console.error('layout control inventory', JSON.stringify(controls))
    if (screenshot) await page.screenshot({ path: screenshot })
  }
  assert.ok(state.layoutCluster, 'native layout toggle cluster is missing')
  assert.ok(state.layoutCluster.controls >= 2, JSON.stringify(state.layoutCluster))
  assert.equal(state.layoutCluster.padding, '2px')
  assert.equal(state.layoutCluster.borderRadius, '9px')
  assert.equal(state.layoutCluster.borderWidth, '1px')
  assert.equal(state.layoutCluster.outlineStyle, 'none')
  assert.equal(state.layoutCluster.boxShadow, 'none')
  assert.equal(state.layoutCluster.height, 28)
  assert.ok(state.layoutCluster.buttons.every(button => button.width === 22 && button.height === 22), JSON.stringify(state.layoutCluster))
  assert.ok(state.layoutCluster.buttons.every(button => Math.abs(button.centerDelta) <= 0.5), JSON.stringify(state.layoutCluster))
  assert.ok(state.rootBounds && state.rootBounds.top >= 31, `root overlaps title bar: ${JSON.stringify(state.rootBounds)}`)
  assert.ok(state.rootBounds.bottom <= viewportHeight + 1, `root exceeds safe viewport: ${JSON.stringify(state.rootBounds)}`)
  const positionedRootFrames = await page.evaluate(async () => {
    const root = document.querySelector('body > #root')
    const originalStyle = root.getAttribute('style')
    const ownedInset = root.classList.contains('dsh-desktop-viewport-root')
    const frames = []
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    try {
      for (const position of ['absolute', 'fixed']) {
        root.style.setProperty('position', position)
        root.style.setProperty('top', '0px')
        root.style.setProperty('left', '0px')
        root.style.setProperty('width', '100%')
        for (let i = 0; i < 12; i++) {
          const mutation = document.createElement('span')
          mutation.hidden = true
          root.append(mutation)
          await paint()
          frames.push({ position, top: root.getBoundingClientRect().top })
          mutation.remove()
        }
      }
    } finally {
      if (originalStyle === null) root.removeAttribute('style')
      else root.setAttribute('style', originalStyle)
      if (!ownedInset) root.classList.remove('dsh-desktop-viewport-root')
      await paint()
    }
    return frames
  })
  assert.equal(positionedRootFrames.length, 24)
  assert.ok(positionedRootFrames.every(frame => frame.top >= 31 && frame.top <= 33),
    `positioned root caption inset must remain stable across mutations: ${JSON.stringify(positionedRootFrames)}`)
  assert.ok(state.frameBounds && state.frameBounds.top >= 31, `frame overlaps title bar: ${JSON.stringify(state.frameBounds)}`)
  assert.ok(state.frameBounds.bottom <= viewportHeight + 1, `frame exceeds safe viewport: ${JSON.stringify(state.frameBounds)}`)
  assert.equal(state.chromeCount, 1)
  const stickyReasoningState = await page.evaluate(() => {
    const scrollport = document.createElement('div')
    scrollport.style.cssText = 'position:fixed;left:20px;top:80px;width:360px;height:140px;overflow:auto;z-index:-1'
    const think = document.createElement('div')
    think.dataset.variant = 'think'
    const disclosure = document.createElement('div')
    disclosure.dataset.open = ''
    const header = document.createElement('div')
    header.dataset.disclosureRow = 'true'
    header.style.height = '28px'
    const body = document.createElement('div')
    body.style.height = '520px'
    disclosure.append(header, body)
    think.append(disclosure)
    scrollport.append(think)
    document.body.append(scrollport)
    const beforeTop = header.getBoundingClientRect().top
    scrollport.scrollTop = 180
    const afterTop = header.getBoundingClientRect().top
    const expectedTop = scrollport.getBoundingClientRect().top + 8
    const position = getComputedStyle(header).position
    scrollport.remove()
    return { afterTop, beforeTop, expectedTop, position }
  })
  assert.equal(stickyReasoningState.position, 'sticky')
  assert.ok(Math.abs(stickyReasoningState.afterTop - stickyReasoningState.expectedTop) <= 1, JSON.stringify(stickyReasoningState))
  assert.ok(stickyReasoningState.afterTop > stickyReasoningState.beforeTop - 180, JSON.stringify(stickyReasoningState))
  assert.equal(await page.evaluate(() => {
    const popup = window.open('about:blank', '_blank')
    const allowed = popup !== null
    if (popup) popup.opener = null
    popup?.close()
    return allowed
  }), true)
  const whatsNewButton = page.locator('[data-dsh-whats-new-button="true"]')
  await page.locator('[data-dsh-whats-new-button="true"][data-unread="true"]').waitFor({ state: 'visible', timeout: 5_000 })
  const whatsNewDotVisible = await whatsNewButton.locator('.dsh-window-chrome-unread-dot').evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return getComputedStyle(el).display !== 'none' && rect.width >= 5 && rect.height >= 5
  })
  assert.equal(whatsNewDotVisible, true, 'unread corner badge must be visible before viewing release guide')
  assert.equal(await whatsNewButton.getAttribute('aria-haspopup'), 'dialog')
  assert.match(await whatsNewButton.getAttribute('aria-label'), /未读|unread/iu)
  if (releaseGuideScreenshotDir) {
    await mkdir(releaseGuideScreenshotDir, { recursive: true })
    await page.screenshot({ path: resolve(releaseGuideScreenshotDir, 'topbar-badge-light.png') })
  }
  await whatsNewButton.click()
  const releaseGuide = page.locator('#dsh-desktop-release-guide')
  await page.locator('#dsh-desktop-release-guide[data-open="true"]').waitFor({ state: 'visible', timeout: 5_000 })
  const guideLocale = await releaseGuide.getAttribute('lang')
  const expectedHighlights = getReleaseGuide()[guideLocale].items.map(item => item.title)
  assert.deepEqual(await releaseGuide.locator('.dsh-rg-card h3').allTextContents(), expectedHighlights)
  await assertReleaseGuideLayout(releaseGuide)
  assert.equal(await whatsNewButton.getAttribute('data-unread'), 'false')
  assert.doesNotMatch(await whatsNewButton.getAttribute('aria-label'), /未读|unread/iu)
  assert.equal(await whatsNewButton.locator('.dsh-window-chrome-unread-dot').isVisible(), false)
  if (releaseGuideScreenshotDir) {
    await page.waitForTimeout(300)
    await page.screenshot({ path: resolve(releaseGuideScreenshotDir, 'release-guide-light.png') })
  }
  releaseGuideEvidence.push(await verifyReleaseGuideNavigation({
    page, guide: releaseGuide, screenshots: releaseGuideScreenshotDir, sample: 'light',
  }))
  // Keep the same window and dialog while exercising the narrow responsive layout.
  const viewportSession = await page.context().newCDPSession(page)
  try {
    await viewportSession.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 480, deviceScaleFactor: 1, mobile: false })
    await page.waitForFunction(() => innerWidth === 375)
    await assertReleaseGuideLayout(releaseGuide)
    if (releaseGuideScreenshotDir) await page.screenshot({ path: resolve(releaseGuideScreenshotDir, 'release-guide-narrow.png') })
    releaseGuideEvidence.push(await verifyReleaseGuideNavigation({
      page, guide: releaseGuide, screenshots: releaseGuideScreenshotDir, sample: 'narrow', keyboard: true,
    }))
  } finally {
    await viewportSession.send('Emulation.clearDeviceMetricsOverride')
    await viewportSession.detach()
  }
  await releaseGuide.getByRole('dialog').focus()
  await page.keyboard.press('Shift+Tab')
  assert.equal(await releaseGuide.locator('.dsh-rg-primary').evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Tab')
  assert.equal(await releaseGuide.locator('.dsh-rg-close').evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  await releaseGuide.waitFor({ state: 'hidden', timeout: 5_000 })
  assert.equal(await whatsNewButton.evaluate(el => el === document.activeElement), true)
  const toolsButton = page.getByRole('button', { name: '工具', exact: true })
  await toolsButton.click()
  assert.equal(await toolsButton.getAttribute('aria-expanded'), 'true')
  const toolsMenu = page.getByRole('menu', { name: '工具' })
  await toolsMenu.waitFor({ state: 'visible' })
  assert.deepEqual(await toolsMenu.getByRole('menuitem').allTextContents(), [
    '内置终端Ctrl+Alt+T',
    '扩展坞Ctrl+Shift+X',
    '从其他 AI 工具导入',
    '鲸屿捉虫',
    '图鉴与衣橱',
    '3D 工作室',
  ])
  if (screenshot) await page.screenshot({ path: screenshot })
  const extensionPagePromise = electronApp.waitForEvent('window')
  await toolsMenu.getByRole('menuitem', { name: '扩展坞' }).click()
  const extensionPage = await extensionPagePromise
  await extensionPage.waitForURL(/extensions\.html/u)
  await extensionPage.getByRole('heading', { name: '拓展坞', exact: true }).waitFor({ state: 'visible' })
  const extensionSession = await electronApp.evaluate(({ BrowserWindow, session }, partition) => {
    const windows = BrowserWindow.getAllWindows()
    const main = windows.find((window) => window.webContents.getURL().startsWith('dsh-runtime://app/'))
    const secondary = windows.find((window) => window.webContents.getURL().includes('extensions.html'))
    return {
      distinct: Boolean(main && secondary && main.webContents.session !== secondary.webContents.session),
      mainUsesDefault: main?.webContents.session === session.defaultSession,
      secondaryUsesExpected: secondary?.webContents.session === session.fromPartition(partition),
    }
  }, SECONDARY_WINDOW_PARTITION)
  assert.deepEqual(extensionSession, {
    distinct: true,
    mainUsesDefault: true,
    secondaryUsesExpected: true,
  })
  await extensionPage.close()

  const helpButton = page.getByRole('button', { name: '帮助', exact: true })
  await helpButton.click()
  assert.equal(await helpButton.getAttribute('aria-expanded'), 'true')
  const helpMenu = page.getByRole('menu', { name: '帮助' })
  await helpMenu.waitFor({ state: 'visible' })
  assert.deepEqual(await helpMenu.getByRole('menuitem').allTextContents(), [
    '加入社群',
    '提交建议',
    'GitHub 项目',
    '隐私政策',
    '导出诊断日志',
    '检查更新',
  ])
  const helpMenuBounds = await helpMenu.boundingBox()
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert.ok(helpMenuBounds && helpMenuBounds.x >= 0 && helpMenuBounds.y >= 32)
  assert.ok(helpMenuBounds.x + helpMenuBounds.width <= viewport.width)
  assert.ok(helpMenuBounds.y + helpMenuBounds.height <= viewport.height)
  const communityPagePromise = electronApp.waitForEvent('window')
  assert.deepEqual(await page.evaluate(() => Promise.all([
    window.dshDesktop.helpAction('community'),
    window.dshDesktop.helpAction('community'),
  ])), [true, true])
  const communityPage = await communityPagePromise
  await communityPage.waitForURL(/community\.html/u)
  const communityQr = communityPage.locator('#community-qr[src^="data:image/jpeg;base64,"]')
  await communityQr.waitFor({ state: 'visible' })
  await communityQr.evaluate(image => image.decode())
  assert.equal(await communityPage.locator('#join-community').getAttribute('href'), COMMUNITY_QQ_URL)
  assert.equal(await communityPage.locator('#community-group-number').textContent(), COMMUNITY_QQ_GROUP)
  assert.equal(await communityPage.locator('#qr-status').isVisible(), false)
  assert.equal(electronApp.windows().filter((window) => window.url().includes('community.html')).length, 1)
  assert.equal(await communityPage.getByRole('button', { name: '帮助' }).count(), 0)
  assert.equal(await communityPage.getByRole('button', { name: '工具' }).count(), 0)
  assert.equal(await communityPage.locator('[data-dsh-whats-new-button]').count(), 0)
  const communitySession = await electronApp.evaluate(({ BrowserWindow, session }, partition) => {
    const windows = BrowserWindow.getAllWindows()
    const main = windows.find((window) => window.webContents.getURL().startsWith('dsh-runtime://app/'))
    const secondary = windows.find((window) => window.webContents.getURL().includes('community.html'))
    return {
      distinct: Boolean(main && secondary && main.webContents.session !== secondary.webContents.session),
      mainUsesDefault: main?.webContents.session === session.defaultSession,
      secondaryUsesExpected: secondary?.webContents.session === session.fromPartition(partition),
    }
  }, SECONDARY_WINDOW_PARTITION)
  assert.deepEqual(communitySession, {
    distinct: true,
    mainUsesDefault: true,
    secondaryUsesExpected: true,
  })
  await communityPage.close()
  await page.waitForFunction(() => window.__skinRuntime?.controller)
  assert.equal(await page.evaluate(async () => window.__skinRuntime.controller.switchTo(null, null)), null)
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-dsh-skin')
    && document.documentElement.style.getPropertyValue('--dsh-desktop-chrome-bg') === '')
  await page.evaluate(() => {
    delete document.documentElement.dataset.dshDesktopTheme
    document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.colorScheme = 'light'
    document.body.style.backgroundColor = 'rgb(250, 250, 250)'
  })
  await page.waitForFunction(() => document.documentElement.dataset.dshDesktopChromeTheme === 'light')
  assert.equal(await page.locator('#dsh-desktop-window-chrome').evaluate((element) => getComputedStyle(element).backgroundColor), 'rgb(247, 248, 250)')
  await page.evaluate(() => {
    document.body.style.removeProperty('background-color')
    document.body.setAttribute('data-ds-dark-theme', '')
  })
  await page.waitForFunction(() => document.documentElement.dataset.dshDesktopChromeTheme === 'dark')
  assert.equal(await page.locator('#dsh-desktop-window-chrome').evaluate((element) => getComputedStyle(element).backgroundColor), 'rgb(7, 17, 23)')
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dshDesktop.helpAction('release-guide'))
  await page.locator('#dsh-desktop-release-guide[data-open="true"]').waitFor({ state: 'visible', timeout: 5_000 })
  await assertReleaseGuideLayout(releaseGuide)
  if (releaseGuideScreenshotDir) {
    await page.waitForTimeout(300)
    await page.screenshot({ path: resolve(releaseGuideScreenshotDir, 'release-guide-dark.png') })
  }
  releaseGuideEvidence.push(await verifyReleaseGuideNavigation({
    page, guide: releaseGuide, screenshots: releaseGuideScreenshotDir, sample: 'dark',
  }))
  await page.keyboard.press('Escape')
  await releaseGuide.waitFor({ state: 'hidden', timeout: 5_000 })
  async function assertDialogUsesSafeViewport(dialog) {
    await dialog.waitFor({ state: 'visible' })
    const handle = await dialog.elementHandle()
    if (handle) {
      await page.waitForFunction(
        (el) => {
          const top = el.parentElement?.getBoundingClientRect().top
          return typeof top === 'number' && top >= 31
        },
        handle,
        { timeout: 5000 },
      ).catch(() => {})
    }
    const state = await dialog.evaluate((element) => {
      const layer = element.parentElement
      const style = layer ? getComputedStyle(layer) : undefined
      return {
        chromeEnabled: document.documentElement.dataset.dshDesktopWindowChrome,
        chromeHeight: getComputedStyle(document.documentElement)
          .getPropertyValue('--dsh-desktop-window-chrome-height'),
        layerClass: layer?.className,
        layerId: layer?.id,
        layerPosition: style?.position,
        layerTop: layer?.getBoundingClientRect().top,
        layerCssTop: style?.top,
        layerHeight: style?.height,
        layerTransform: style?.transform,
        layerDisplay: style?.display,
        layerConnected: layer?.isConnected,
        layerWidth: layer?.getBoundingClientRect().width,
        dialogLabel: element.getAttribute('aria-label'),
        layerMarginTop: style?.marginTop,
        ancestors: (() => {
          const entries = []
          for (let node = layer?.parentElement; node; node = node.parentElement) {
            const css = getComputedStyle(node)
            entries.push({ tag: node.tagName, id: node.id, className: node.className,
              top: node.getBoundingClientRect().top, transform: css.transform,
              translate: css.translate, filter: css.filter, contain: css.contain })
          }
          return entries
        })(),
      }
    })
    assert.match(String(state.layerClass), /dsh-desktop-modal-layer/u)
    assert.ok(Number(state.layerTop) >= 31, `modal layer starts under the title bar: ${JSON.stringify(state)}`)
  }
  const settingsDialog = await openNativeSettings(page)
  await assertDialogUsesSafeViewport(settingsDialog)
  const dynamicModal = await page.evaluate(async () => {
    const layer = document.createElement('div'), dialog = document.createElement('div')
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none'
    dialog.style.cssText = 'width:100px;height:100px'
    layer.append(dialog)
    document.body.append(layer)
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    try {
      await paint()
      const before = layer.classList.contains('dsh-desktop-modal-layer')
      dialog.setAttribute('role', 'dialog')
      await paint()
      const afterRole = layer.classList.contains('dsh-desktop-modal-layer')
      const top = layer.getBoundingClientRect().top
      dialog.removeAttribute('role')
      layer.classList.remove('dsh-desktop-modal-layer')
      await paint()
      const afterRemoval = layer.classList.contains('dsh-desktop-modal-layer')
      dialog.setAttribute('aria-modal', 'true')
      await paint()
      return { before, afterRole, top, afterRemoval, afterAria: layer.classList.contains('dsh-desktop-modal-layer') }
    } finally { layer.remove() }
  })
  assert.equal(dynamicModal.before, false)
  assert.equal(dynamicModal.afterRole, true)
  assert.ok(dynamicModal.top >= 31, JSON.stringify(dynamicModal))
  assert.equal(dynamicModal.afterRemoval, false)
  assert.equal(dynamicModal.afterAria, true)
  const compactDialog = await page.evaluate(async () => {
    const dialog = document.createElement('section')
    dialog.setAttribute('role', 'dialog')
    dialog.style.cssText = 'position:fixed;left:20px;top:80px;width:320px;height:280px'
    document.body.append(dialog)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const result = {
      marked: dialog.classList.contains('dsh-desktop-modal-layer'),
      bounds: dialog.getBoundingClientRect().toJSON(),
    }
    dialog.remove()
    return result
  })
  assert.equal(compactDialog.marked, false, JSON.stringify(compactDialog))
  assert.ok(compactDialog.bounds.height <= 281, JSON.stringify(compactDialog))
  const nativeWindowState = await electronApp.evaluate(({ app, BrowserWindow, Menu, nativeImage }) => {
    const window = BrowserWindow.getAllWindows()[0]
    const helpMenu = Menu.getApplicationMenu()?.items.find((item) => item.label === '帮助')
    const toolsMenu = Menu.getApplicationMenu()?.items.find((item) => item.label === '工具')
    const extensionDockMenu = toolsMenu?.submenu?.items.find((item) => item.label === '扩展坞')
    const updateMenu = helpMenu?.submenu?.items.find((item) => item.label === '检查更新')
    const packagedIcon = app.isPackaged
      ? nativeImage.createFromPath(`${process.resourcesPath}\\app-icon.png`)
      : undefined
    return {
      appName: app.getName(),
      closable: window.isClosable(),
      hasUpdateMenu: Boolean(updateMenu),
      hasExtensionDockMenu: Boolean(extensionDockMenu),
      packagedIconValid: packagedIcon ? !packagedIcon.isEmpty() : true,
      maximizable: window.isMaximizable(),
      menuBarVisible: window.isMenuBarVisible(),
      minimizable: window.isMinimizable(),
    }
  })
  assert.deepEqual(nativeWindowState, {
    appName: 'DeepSeek Harness Desktop',
    closable: true,
    hasUpdateMenu: true,
    hasExtensionDockMenu: true,
    packagedIconValid: true,
    maximizable: true,
    menuBarVisible: false,
    minimizable: true,
  })
  const runtimeBin = resolve(temporary, 'user-data', 'runtime-bin')
  const pnpmShim = await readFile(resolve(runtimeBin, 'pnpm.cmd'), 'utf8')
  assert.match(pnpmShim, /ELECTRON_RUN_AS_NODE=1/u)
  const runtimeExecutable = await electronApp.evaluate(() => process.execPath)
  if (/[\u0080-\uFFFF%]/u.test(runtimeExecutable) || pnpmShim.includes('dsh-pnpm-unicode.ps1')) {
    assert.match(pnpmShim, /powershell\.exe" [^\r\n]+ -File "%~dp0dsh-pnpm-unicode\.ps1" %\*/u)
    const delegated = await readFile(resolve(runtimeBin, 'dsh-pnpm-unicode.ps1'), 'utf8')
    const quotedExecutable = `'${runtimeExecutable.replaceAll("'", "''")}'`
    assert.ok(delegated.startsWith(`\uFEFF& ${quotedExecutable} `), 'Unicode runner preserves the packaged Electron path')
    assert.match(delegated, /[\\/]pnpm\.(?:mjs|cjs)' @args\r?\nexit \$LASTEXITCODE\r?\n$/u)
  } else {
    assert.match(pnpmShim, /pnpm\.(?:mjs|cjs)/u)
  }
  // The Desktop overlay reads the Runtime document language. Exercise the
  // other shipped locale within this isolated window, without changing the OS.
  const previousLanguage = await page.locator('html').getAttribute('lang')
  try {
    await page.locator('html').evaluate(node => { node.lang = 'en' })
    await whatsNewButton.click()
    await page.locator('#dsh-desktop-release-guide[lang="en"][data-open="true"]').waitFor({ state: 'visible' })
    await (await releaseGuideModelButton(releaseGuide)).waitFor()
    releaseGuideEvidence.push(await verifyReleaseGuideNavigation({
      page, guide: releaseGuide, screenshots: releaseGuideScreenshotDir, sample: 'en',
    }))
    await releaseGuide.locator('.dsh-rg-primary').click()
    await releaseGuide.waitFor({ state: 'hidden' })
  } finally {
    await page.locator('html').evaluate((node, value) => {
      if (value === null) node.removeAttribute('lang')
      else node.lang = value
    }, previousLanguage)
  }
  await whatsNewButton.click()
  await releaseGuide.locator('.dsh-rg-grid').waitFor({ state: 'visible' })
  await (await releaseGuideModelButton(releaseGuide)).click()
  await releaseGuide.waitFor({ state: 'hidden' })
  const modelPageDeadline = Date.now() + 60_000
  let modelSettings
  while (Date.now() < modelPageDeadline) {
    const candidate = electronApp.windows().find(window => window.url().includes('desktop-dock-setting='))
    if (candidate && await candidate.locator('[data-dsh-dock-settings="models"]').isVisible().catch(() => false)) {
      modelSettings = candidate
      break
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 200))
  }
  assert.ok(modelSettings, 'Choosing a model in the reopened guide must open the real model settings')
  await modelSettings.locator('[data-dsh-plugin="model-capabilities"]').last().waitFor({ state: 'visible' })
  assert.deepEqual(settingsActivationErrors, [], 'the settings plugin must activate in every Desktop window')
  const runtimeLog = await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8')
  const startupTimings = parseStartupTimings(runtimeLog)
  console.log(`startup timings ${JSON.stringify(startupTimings)}`)
  console.log(`verified runtime window chrome at ${state.url}`)
  diagnostic.stage = 'complete'
  if (releaseGuideScreenshotDir) {
    await writeFile(resolve(releaseGuideScreenshotDir, 'release-guide-catalog.json'), JSON.stringify(releaseGuideEvidence, null, 2) + '\n')
  }
} catch (error) {
  diagnostic.error = error.stack
  throw error
} finally {
  if (traceDirectory) {
    try {
      await mkdir(traceDirectory, { recursive: true })
      diagnostic.finalCheckpoint = diagnostic.sessionId
        ? await readFile(resolve(dshHome, 'storages', 'session_projcache', 'sessions', `${diagnostic.sessionId}.json`), 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error)) : undefined
      if (page && !page.isClosed()) {
        diagnostic.sidebar = await page.locator('[role="treeitem"]').evaluateAll(elements => elements.map(element => ({
          text: element.textContent, expanded: element.getAttribute('aria-expanded'),
          hidden: element.hidden, visible: Boolean(element.getClientRects().length),
        })))
        diagnostic.surface = await page.locator('body').innerText({ timeout: 5_000 })
        await page.screenshot({ path: resolve(traceDirectory, 'last-page.png'), timeout: 5_000 })
      }
      await writeFile(resolve(traceDirectory, 'state.json'), `${JSON.stringify(diagnostic, null, 2)}\n`)
      await writeFile(resolve(traceDirectory, 'runtime.log'), await readFile(resolve(userData, 'logs', 'runtime.log'), 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error)))
    } catch (error) { console.error('window chrome diagnostic capture failed', error.message) }
  }
  await electronApp?.close()
  if (process.env.DSH_DESKTOP_KEEP_TEST_HOME === '1') console.log(`Retained isolated window chrome fixture: ${temporary}`)
  else await rm(temporary, { recursive: true, force: true })
}
