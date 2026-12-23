import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { dismissStartupContinuationDialogs } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { seedConversationHistory } from './conversation-history-fixture.mjs'
import { waitForSessionLog } from './session-log-fixture.mjs'
import { reopenNativeSession } from './native-session-navigation-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const temporary = await mkdtemp(join(tmpdir(), 'dsh-host-catalog-'))
const appDir = join(import.meta.dirname, '..')
let app
try {
  const userData = join(temporary, 'user-data')
  await seedPrimaryRuntimePermissionForTest({ userData })
  const packaged = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  const dshHome = join(temporary, 'dsh')
  const launch = async () => {
    app = await electron.launch({ executablePath: packaged || electronPath, args: packaged ? [] : [join(appDir, 'src', 'main.mjs')],
      cwd: appDir, env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: dshHome,
        DSH_AGENTS_HOME: join(temporary, 'agents'), DSH_DESKTOP_DISABLE_UPDATES: '1' } })
    await useChineseFixtureLocale(app)
    const page = await app.firstWindow()
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
    await dismissStartupContinuationDialogs(page)
    await dismissFirstRunModelChooserWhenShown(page)
    return page
  }
  const first = await launch()
  // Let the initial blank session select its workspace before creating the
  // test project. Otherwise startup can claim it before the new-session click.
  const startupRow = first.locator('[role="treeitem"][data-row-key^="session:"][aria-selected="true"]')
  await startupRow.waitFor({ state: 'visible', timeout: 30_000 })
  const startupKey = await startupRow.getAttribute('data-row-key')
  assert.match(startupKey ?? '', /^session:.+/u)
  const project = join(temporary, 'project')
  await mkdir(project)
  const workspaceId = await createFixtureWorkspace(first, project)
  const sessionId = await createSessionInWorkspace(first, workspaceId)
  assert.notEqual('session:' + sessionId, startupKey, 'Host catalog must use its own project session')
  await rpc(first, 'session.rename', { sessionId, title: '工作台界面检查' })
  await waitForSessionLog(join(dshHome, 'sessions'), sessionId)
  await app.close()
  app = undefined
  await seedConversationHistory({ sessionId, dshHome, workspacePath: project, messageCount: 1, nativeTurns: true, markerPrefix: 'Host catalog' })
  const page = await launch()
  await reopenNativeSession({ page, workspaceId, sessionId, listSessions: () => rpc(page, 'session/list', {}) })
  await page.locator('[data-chat-flow-kind="user"]').first().waitFor()
  const selector = page.locator('[data-dsh-host-selector]').first()
  await selector.waitFor({ state: 'visible' })
  const size = await selector.evaluate(button => {
    const style = getComputedStyle(button)
    const rect = button.getBoundingClientRect()
    return { width: rect.width, height: rect.height, border: style.borderTopWidth, icon: !!button.querySelector('svg'), label: button.getAttribute('aria-label') }
  })
  assert.ok(size.icon && size.label, 'the host toolbar action has both an icon and an accessible name')
  assert.ok(size.width <= 32 && size.height <= 32, 'the host action fits a single header icon slot')
  assert.equal(size.border, '0px', 'the idle toolbar action has no outlined button border')
  const evidence = process.env.DSH_DESKTOP_EVIDENCE_DIR
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.mouse.move(1, 1)
    const bounds = await page.locator('[data-conversation-tabs]').evaluate(strip => {
      const header = strip.parentElement.parentElement.querySelector('[data-conversation-header-corner]').parentElement.getBoundingClientRect()
      const tabs = strip.getBoundingClientRect()
      const x = Math.max(0, Math.floor(Math.min(header.left, tabs.left)))
      const y = Math.max(0, Math.floor(header.top))
      return { x, y, width: Math.min(400, Math.floor(innerWidth - x), Math.ceil(header.right - x)), height: Math.ceil(tabs.bottom - y + 3) }
    })
    await page.screenshot({ path: join(evidence, 'session-header.png'), clip: bounds, scale: 'device' })
  }
  try { await selector.click({ timeout: 15_000 }) } catch (error) {
    const diagnostics = await page.evaluate(async () => ({
      catalogStatus: (await fetch('/api/remote/dsh-hosts')).status,
      selects: [...document.querySelectorAll('[data-slot-name], [data-slot]')].slice(-35).map(el => el.getAttribute('data-slot-name') ?? el.getAttribute('data-slot')),
      buttons: [...document.querySelectorAll('header button')].map(el => el.getAttribute('aria-label') ?? el.textContent?.slice(0, 32)),
      href: location.pathname,
    }))
    throw new Error(`DSH host header absent: ${JSON.stringify(diagnostics)}`, { cause: error })
  }
  const dialog = page.getByRole('dialog', { name: /管理 DSH 主机|Manage DSH hosts/u })
  await dialog.getByText(/当前主机|Current host/u).waitFor()
  if (evidence) await dialog.screenshot({ path: join(evidence, 'host-list.png'), animations: 'disabled' })
  const initialDark = await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
  assert.ok(await dialog.evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1), 'the host list fits its panel')
  if (evidence) await dialog.screenshot({ path: join(evidence, 'host-list-dark.png'), animations: 'disabled' })
  await page.emulateMedia({ colorScheme: null })
  await page.waitForFunction(expected => document.body.hasAttribute('data-ds-dark-theme') === expected, initialDark)
  await dialog.locator('summary').click()
  await dialog.getByLabel(/^(名称|Name)$/u).fill('Office')
  await dialog.getByLabel(/HTTPS/u).fill('https://office.example')
  await dialog.getByRole('button', { name: /^(登记|Register)$/u }).click()
  await dialog.getByText('Office', { exact: true }).waitFor()
  await dialog.getByText(/未连接|Disconnected/u).waitFor()
  const result = await page.evaluate(async () => {
    const path = '/api/remote/dsh-hosts'
    const data = await (await fetch(path)).json()
    const remote = data.hosts.find(host => host.kind === 'remote')
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'select', id: remote.id }) })
    return { current: data.currentHostId, local: data.hosts.find(host => host.kind === 'local'), remote, status: response.status }
  })
  assert.equal(result.current, result.local.id)
  assert.equal(result.local.connection, 'connected')
  assert.equal(typeof result.local.version, 'string')
  assert.equal(result.remote.trust, 'unverified')
  assert.deepEqual(result.remote.capabilities, [])
  assert.equal(result.status, 409)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await selector.evaluate(button => document.activeElement === button), true)
  console.log('Verified the native session header, local Runtime version, offline registrations and remote selection refusal.')
} finally {
  try { await app?.close() } finally { await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }) }
}
