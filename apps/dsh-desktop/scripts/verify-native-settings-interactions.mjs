import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { parse } from 'yaml'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { installSidebarLedgerDiagnostic, captureSidebarLedgerDiagnostic } from './sidebar-ledger-diagnostic-fixture.mjs'

const appDir = resolve(import.meta.dirname, '..')
const startupTimeout = Math.max(120000, Number(process.env.DSH_DESKTOP_E2E_TIMEOUT_MS) || 120000)
const temporary = await mkdtemp(join(tmpdir(), 'dsh-native-settings-interactions-'))
const home = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const screenshots = process.env.DSH_DESKTOP_SETTINGS_SCREENSHOTS || join(temporary, 'screenshots')
await mkdir(home)
await mkdir(screenshots, { recursive: true })
await seedPrimaryRuntimePermissionForTest({ userData })
await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
await writeFile(join(home, 'cordis.patch.yml'), '- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n')
const sidebarDiagnostic = process.env.DSH_DESKTOP_SIDEBAR_LEDGER_DIAGNOSTIC === '1'
if (sidebarDiagnostic) await installSidebarLedgerDiagnostic(home)
let app
let page
const rendererErrors = []
const consoleEvents = []

async function waitForSavedLinkOpening(expected) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const text = await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8').catch(() => '')
    const entries = text ? parse(text) : undefined
    if (Array.isArray(entries) && entries.find(entry => entry.id === 'ui-chat')?.config?.linkOpening === expected) return
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  assert.fail(`Official settings must persist linkOpening=${expected} in the isolated Home`)
}

try {
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  app = await electron.launch({ executablePath: executable || electronPath,
    ...(sidebarDiagnostic ? { timeout: startupTimeout } : {}),
    args: executable ? [] : [join(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: home, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0' } })
  if (sidebarDiagnostic) console.log('sidebar diagnostic Electron root', app.process().pid)
  await useChineseFixtureLocale(app)
  page = await app.firstWindow()
  await dismissFirstRunModelChooserWhenShown(page)
  if (sidebarDiagnostic) page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) consoleEvents.push({ type: message.type(), text: message.text().slice(0, 8000) })
  })
  page.on('pageerror', error => rendererErrors.push(error.message))
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: startupTimeout })
  await page.getByRole('button', { name: '标准模式', exact: true }).waitFor({ timeout: startupTimeout })
  await page.reload()
  await page.getByRole('button', { name: '标准模式', exact: true }).waitFor({ timeout: 60000 })
  const openSettings = async () => {
    await page.getByRole('button', { name: '账号菜单', exact: true }).click()
    await page.getByRole('menuitem', { name: /^设置/u }).click()
    const dialog = page.locator('[role="dialog"].dsh-desktop-settings-window:visible').last()
    try {
      await dialog.waitFor()
    } catch (error) {
      console.error('native settings opening diagnostic', JSON.stringify(await page.evaluate(() => ({
        url: location.href,
        controller: Boolean(window.__dshDesktopSettingsWindowController),
        bridge: typeof window.dshDesktop?.getSettingsWindowBounds,
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map(element => ({
          className: element.className, text: element.textContent?.slice(0, 1200), visible: element.getBoundingClientRect().width > 0,
          modal: element.getAttribute('data-shortcut-modal'), titleId: element.getAttribute('aria-labelledby'),
          navigation: element.querySelector(':scope > nav')?.outerHTML?.slice(0, 2000),
        })),
      }))))
      console.error('native settings renderer errors', JSON.stringify(rendererErrors))
      throw error
    }
    return dialog
  }
  for (let reload = 0; reload < 3; reload += 1) {
    const reloadedSettings = await openSettings()
    await reloadedSettings.getByRole('button', { name: '应用内侧边栏', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await reloadedSettings.waitFor({ state: 'hidden' })
    await page.reload()
    await page.getByRole('button', { name: '标准模式', exact: true }).waitFor({ timeout: 60000 })
  }
  console.log('PASS native settings remain adapted across three document reloads')
  const dialog = await openSettings()
  await dialog.getByRole('button', { name: '应用内侧边栏', exact: true }).click()
  const browserChoice = page.getByRole('menuitem', { name: '默认浏览器', exact: true })
  await browserChoice.waitFor()
  const hit = await browserChoice.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    return element === target || element.contains(target)
  })
  assert.equal(hit, true, 'native option must receive real pointer input above the settings layer')
  await browserChoice.click()
  await dialog.getByRole('button', { name: '默认浏览器', exact: true }).waitFor()
  await waitForSavedLinkOpening('new-tab')
  await dialog.getByRole('button', { name: '默认浏览器', exact: true }).click()
  await page.getByRole('menuitem', { name: '应用内侧边栏', exact: true }).click()
  await dialog.getByRole('button', { name: '应用内侧边栏', exact: true }).waitFor()
  await waitForSavedLinkOpening('sidebar')
  console.log('PASS both native link-opening choices receive ordinary clicks and persist through official settings')
  await dialog.getByRole('button', { name: '编辑快捷键', exact: true }).click()
  await page.getByText('快捷键速查', { exact: true }).waitFor()
  await page.getByRole('button', { name: '恢复全部默认', exact: true }).waitFor()
  await page.screenshot({ path: join(screenshots, 'shortcuts.png') })
  await page.keyboard.press('Escape')
  const settings = await dialog.isVisible() ? dialog : await openSettings()
  assert.deepEqual(await settings.locator(':scope > nav').getByRole('button').allTextContents(),
    ['通用', '模型与登录', '个人偏好', '会话与 Agent', '外观', '隐私与安全', '工具与权限'])
  await settings.getByRole('button', { name: '隐私与安全', exact: true }).click()
  await settings.locator('[data-dsh-privacy-settings]').getByRole('heading', { name: '官方内核埋点与上传', exact: true }).waitFor()
  if (sidebarDiagnostic) await captureSidebarLedgerDiagnostic(page, join(screenshots, 'sidebar-ledger-before-wait.json'), consoleEvents)
  await settings.getByRole('button', { name: '外观', exact: true }).click()
  await settings.getByRole('tab', { name: '侧边卡片', exact: true }).click()
  const card = settings.locator('button[aria-pressed]').first()
  await card.waitFor()
  const initial = await card.getAttribute('aria-pressed')
  assert.ok(initial === 'true' || initial === 'false')
  await card.click()
  assert.equal(await card.getAttribute('aria-pressed'), initial === 'true' ? 'false' : 'true', 'ordinary click must toggle a sidebar card')
  await card.click()
  assert.equal(await card.getAttribute('aria-pressed'), initial, 'the sidebar card remains reversible')
  await page.screenshot({ path: join(screenshots, 'sidebar-cards.png') })
  for (let sample = 0; sample < 10; sample += 1) {
    for (const status of await page.getByText(/重新连接中|Reconnecting/iu).all()) {
      assert.equal(await status.isVisible(), false, 'the ready main UI must not remain in reconnecting state after settings updates')
    }
    await page.waitForTimeout(1000)
  }
  console.log('PASS shortcut editor and sidebar card settings open through ordinary clicks')
  console.log('PASS no visible reconnecting status during ten seconds after native settings updates')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  const dockPromise = app.waitForEvent('window', {
    predicate: candidate => candidate.url().includes('extensions.html'), timeout: 10000,
  }).catch(() => app.windows().find(candidate => candidate.url().includes('extensions.html')))
  assert.equal(await page.locator('[data-dsh-dock-entry]').count(), 0)
  assert.equal(await page.locator('[data-dsh-extension-dock-entry] button').count(), 1)
  await page.locator('[data-dsh-extension-dock-entry] button').click()
  const dock = await dockPromise
  assert.ok(dock, 'the exact left sidebar Extension Dock button must open its window through an ordinary click')
  await dock.waitForLoadState('domcontentloaded')
  await dock.screenshot({ path: join(screenshots, 'left-sidebar-dock.png') })
  console.log('PASS exact left sidebar Extension Dock entry opens its real window through an ordinary click')
  const usageButton = page.locator('[data-dsh-usage-foot-card] button[data-dsh-part="foot-card-main"]')
  await usageButton.waitFor({ state: 'visible' })
  await usageButton.click()
  await settings.getByRole('tab', { name: '用量与余额', exact: true, selected: true }).waitFor({ timeout: 60000 })
  await settings.locator('[data-dsh-plugin="usage"]').first().waitFor({ timeout: 60000 })
  assert.equal(app.windows().filter(candidate => candidate.url().includes('desktop-dock-setting=')).length, 0)
  await page.screenshot({ path: join(screenshots, 'usage-footer-settings.png') })
  assert.equal(app.windows().filter(candidate => candidate.url().includes('extensions.html')).length, 1)
  console.log('PASS ordinary usage footer click opens the shared official usage section in the main window')
  for (const [query, label, selector] of [
    ['Data Location', '数据目录迁移', '[data-data-location-card]'],
    ['Approval Inbox', '审批收件箱', '[data-agent-inbox-settings]'],
    ['Gemini', 'Antigravity CLI (Gemini)', '[data-antigravity-settings]'],
  ]) {
    await dock.locator('#dock-search').fill(query)
    await dock.getByRole('button', { name: label, exact: true }).click()
    await settings.locator(selector).waitFor({ state: 'visible' })
  }
  await dock.locator('#dock-search').fill('Approval Inbox')
  await dock.getByRole('button', { name: '审批收件箱', exact: true }).click()
  await settings.getByRole('button', { name: '打开审批收件箱' }).click()
  const inbox = page.getByRole('dialog', { name: '审批收件箱', exact: true })
  await inbox.getByRole('button', { name: '变更总览', exact: true }).waitFor()
  await inbox.getByRole('button', { name: '关闭', exact: true }).click()
  await inbox.waitFor({ state: 'hidden' })
  console.log('PASS built-in Dock search opens each native settings card and the approval inbox shortcut opens its drawer')
  console.log(JSON.stringify({ temporary, screenshots }))
} catch (error) {
  if (sidebarDiagnostic && page) await captureSidebarLedgerDiagnostic(page, join(screenshots, 'sidebar-ledger-failure.json'), [...consoleEvents, ...rendererErrors.map(text => ({ type: 'pageerror', text }))]).catch(probeError => console.error('sidebar diagnostic capture failed', probeError.message))
  await page?.screenshot({ path: join(screenshots, 'failure.png') }).catch(() => {})
  console.error(JSON.stringify({ temporary, screenshots, error: error.message }))
  throw error
} finally {
  await app?.close()
}
