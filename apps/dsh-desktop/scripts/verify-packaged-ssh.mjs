#!/usr/bin/env node

import assert from 'node:assert/strict'
import { dismissStartupContinuationDialogs } from './dismiss-onboarding-fixture.mjs'
import { expandSidebarTools } from './sidebar-tools-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, openDockTools } from './dock-settings-fixture.mjs'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { _electron as electron } from 'playwright'
import electronPath from 'electron'

import {
  SFTP_DOWNLOAD,
  TEST_PASSWORD,
  TEST_USER,
  TestSshServer,
} from '../../../packages/dsh-ssh/tests/helpers/ssh-server.ts'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { resolveSourceElectronPath } from './source-electron-path.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = process.argv.includes('--source') || process.env.DSH_DESKTOP_E2E_SOURCE === '1'
const appPath = source ? resolveSourceElectronPath(electronPath) : resolve(process.env.DSH_DESKTOP_E2E_EXECUTABLE
  ?? join(appDir, 'dist', 'win-unpacked', 'DeepSeek Harness Desktop.exe'))
const runtimeReadyTimeoutMs = process.env.CI ? 240_000 : 180_000
const alias = 'g01-local'
const temporary = await mkdtemp(join(tmpdir(), 'dsh-packaged-ssh-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const osHome = join(temporary, 'os-home')
const storeFile = join(dshHome, 'dsh-ssh.json')
const legacyHost = 'g01-migrated'
const importedHost = 'g01-imported-from-os-home'
const oldStore = join(osHome, '.dsh', 'dsh-ssh.json')
const imStoreFile = join(dshHome, 'im-hub.json')
const imCredential = 'synthetic-im-hub-upgrade-check'
let activeApplication
let sshServer
let verificationError

if (process.platform !== 'win32') throw new Error('packaged SSH verification currently requires Windows')
if (!existsSync(appPath)) throw new Error(`packaged executable does not exist: ${appPath}`)

async function launchDesktop() {
  const rendererErrors = []
  const application = await electron.launch({
    executablePath: appPath,
    args: source ? [join(appDir, 'src', 'main.mjs')] : [],
    cwd: source ? appDir : dirname(appPath),
    env: {
      ...process.env,
      HOME: osHome,
      USERPROFILE: osHome,
      DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_HOME: dshHome,
      DSH_AGENTS_HOME: join(userData, 'agents'),
    },
  })
  const page = await application.firstWindow()
  await page.addLocatorHandler(page.locator('#dsh-desktop-star-prompt[data-open="true"]'), async overlay => {
    await overlay.getByRole('button', { name: '先继续使用', exact: true }).click()
  })
  page.on('pageerror', error => rendererErrors.push(error.message))
  try {
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: runtimeReadyTimeoutMs })
    await dismissStartupContinuationDialogs(page)
    await dismissFirstRunModelChooserWhenShown(page)
    await expandSidebarTools(page)
    await page.getByRole('button', { name: /打开拓展坞|Open Extension Dock/u }).waitFor({ state: 'visible', timeout: runtimeReadyTimeoutMs })
    assert.equal(await page.locator('[data-dsh-ssh-entry]').count(), 0, 'Desktop SSH has one Dock entry')
  } catch (error) {
    const runtimeLog = await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
    throw new Error(`${error.message}\nRecent runtime log:\n${runtimeLog.slice(-8_000)}`, { cause: error })
  }
  return { application, page, rendererErrors }
}

async function openSshPanel(application, page) {
  const boardView = page.locator('[data-dsh-taskboard-view]')
  const sshView = page.locator('[data-dsh-ssh-view]')
  // The Dock can be reachable while optional tool clients are still mounting.
  // Its native bridge rejects early clicks instead of replaying them.
  await boardView.waitFor({ state: 'attached', timeout: runtimeReadyTimeoutMs })
  await sshView.waitFor({ state: 'attached', timeout: runtimeReadyTimeoutMs })
  const dock = await openDockTools(application, page)
  const windowsBefore = await application.evaluate(({ BrowserWindow }) => (
    BrowserWindow.getAllWindows().map(window => window.id).toSorted((left, right) => left - right)
  ))
  assert.equal(await page.locator('[data-dsh-taskboard-entry]').count(), 0, 'Desktop task board has one Dock entry')
  // The Dock buttons dispatch into the main window. Wait for the panel there.
  await dock.locator('#task-board-tool').click({ noWaitAfter: true })
  try {
    await boardView.waitFor({ state: 'visible', timeout: 20_000 })
  } catch (error) {
    const boardState = await page.evaluate(() => {
      const panel = document.querySelector('[data-dsh-taskboard-view]')
      return {
        mounted: panel !== null,
        active: document.documentElement.hasAttribute('data-dsh-taskboard-active'),
        sshActive: document.documentElement.hasAttribute('data-dsh-ssh-active'),
        display: panel ? getComputedStyle(panel).display : null,
      }
    }).catch(() => ({ unavailable: true }))
    const dockFailure = await dock.locator('#toast').evaluate(element =>
      element.classList.contains('error') ? element.textContent.trim() : null).catch(() => null)
    throw new Error(`Task board did not open from the Dock: ${JSON.stringify({ boardState, dockFailure })}`, { cause: error })
  }
  await sshView.waitFor({ state: 'hidden', timeout: 20_000 })
  await openDockTools(application, page)
  await dock.locator('#ssh-tool').click({ noWaitAfter: true })
  await sshView.waitFor({ state: 'visible', timeout: 20_000 })
  await boardView.waitFor({ state: 'hidden', timeout: 20_000 })
  try {
    await page.locator('#dsh-ssh-tab-hosts[aria-selected="true"]').waitFor({ state: 'visible', timeout: 20_000 })
  } catch (error) {
    const panelState = await page.evaluate(() => {
      const panel = document.querySelector('[data-dsh-ssh-view]')
      return {
        mounted: panel !== null,
        active: document.documentElement.hasAttribute('data-dsh-ssh-active'),
        text: panel?.textContent?.slice(0, 400),
        tabs: [...(panel?.querySelectorAll('[role="tab"]') ?? [])].map(tab => ({
          id: tab.id,
          selected: tab.getAttribute('aria-selected'),
          visible: tab.getBoundingClientRect().width > 0,
        })),
      }
    }).catch(() => ({ unavailable: true }))
    throw new Error(`SSH panel did not render its Hosts tab: ${JSON.stringify(panelState)}`, { cause: error })
  }
  const windowsAfter = await application.evaluate(({ BrowserWindow }) => (
    BrowserWindow.getAllWindows().map(window => window.id).toSorted((left, right) => left - right)
  ))
  assert.deepEqual(windowsAfter, windowsBefore, 'opening the SSH panel must not create a popup BrowserWindow')
}

async function createHostThroughUi(page, port) {
  const panel = page.locator('[data-dsh-ssh-view]')
  await panel.getByRole('button', { name: /^(?:新增主机|Add host)$/u }).click()
  const dialog = panel.getByRole('dialog')
  await dialog.waitFor({ state: 'visible', timeout: 10_000 })
  const fields = dialog.locator('input')
  await fields.nth(0).fill(alias)
  await fields.nth(1).fill('127.0.0.1')
  await fields.nth(2).fill(String(port))
  await fields.nth(3).fill(TEST_USER)
  await dialog.getByRole('radio', { name: /^(?:密码|Password)$/u }).check()
  await dialog.locator('input[type="password"]').fill(TEST_PASSWORD)
  await dialog.getByRole('button', { name: /^(?:保存|Save)$/u }).click()
  await dialog.waitFor({ state: 'detached', timeout: 10_000 })

  const row = panel.locator('tbody tr').filter({ hasText: alias })
  await row.waitFor({ state: 'visible', timeout: 10_000 })
  await row.getByRole('button', { name: /^(?:测试|Test)$/u }).click()
  await row.getByText(/SHA256:[A-Za-z0-9+/]{43}/u).waitFor({ state: 'visible' })
  await row.getByRole('button', { name: /指纹已核对，信任并连接|Fingerprint verified, trust and connect/u }).click()
  await row.getByText(/(?:连接成功|Connected)/u).waitFor({ state: 'visible', timeout: 20_000 })
  return row
}

async function persistedHostRow(page) {
  const panel = page.locator('[data-dsh-ssh-view]')
  const row = panel.locator('tbody tr').filter({ hasText: alias })
  await row.waitFor({ state: 'visible', timeout: 10_000 })
  assert.match(await row.textContent() ?? '', /127\.0\.0\.1/u)
  assert.match(await row.textContent() ?? '', new RegExp(TEST_USER, 'u'))
  return row
}

async function exerciseTerminal(page, row, marker) {
  await row.getByRole('button', { name: /^(?:连接|Connect)$/u }).click()
  await page.locator('#dsh-ssh-tab-terminal[aria-selected="true"]').waitFor({ state: 'visible', timeout: 10_000 })
  const panel = page.locator('[data-dsh-ssh-view]')
  const connectButton = panel.getByRole('button', { name: /^(?:连接|Connect)$/u })
  await connectButton.click()
  await panel.getByText(/(?:终端已连接|Terminal connected)/u).waitFor({ state: 'visible', timeout: 20_000 })
  const input = panel.locator('.xterm-helper-textarea')
  await input.waitFor({ state: 'attached', timeout: 20_000 })
  await input.focus()
  await page.keyboard.type(marker)
  await page.keyboard.press('Enter')
  await page.waitForFunction(expected => (
    document.querySelector('[data-dsh-ssh-view] .xterm-rows')?.textContent?.includes(expected) === true
  ), marker, { timeout: 15_000 })
  const output = await panel.locator('.xterm-rows').textContent() ?? ''
  assert.ok(output.includes(marker), 'SSH terminal did not render the echoed probe')
  await panel.getByRole('button', { name: /^(?:断开|Disconnect)$/u }).click()
  await page.waitForFunction(() => {
    const button = Array.from(document.querySelectorAll('[data-dsh-ssh-view] button'))
      .find(candidate => /^(?:断开|Disconnect)$/u.test(candidate.textContent?.trim() ?? ''))
    return button instanceof HTMLButtonElement && button.disabled
  }, undefined, { timeout: 10_000 })
}

async function exerciseDownload(application, page) {
  const panel = page.locator('[data-dsh-ssh-view]')
  await panel.getByRole('tab', { name: /^(?:传输|Transfer)$/u }).click()
  await panel.getByRole('combobox').selectOption(alias)
  const remotePath = panel.getByPlaceholder(/\/home\/user\/app\.tar\.gz/u)
  const downloadButton = panel.getByRole('button', { name: /^(?:下载|Download)$/u })
  for (const [path, message] of [
    ['/interrupted.bin', /fixture read interrupted/u],
    ['/closed-before-fstat.bin', /SFTP channel (?:closed|ended)/u],
    ['/read-fails-with-pending.bin', /fixture first range failed/u],
  ]) {
    await remotePath.fill(path)
    await downloadButton.click()
    await panel.getByText(message).waitFor({ state: 'visible', timeout: 15_000 })
  }
  // The isolated OS profile may have no Downloads known folder. Give this
  // Electron instance a real one, distinct from the picker's final choice.
  const downloads = join(osHome, 'Downloads')
  await mkdir(downloads, { recursive: true })
  await application.evaluate(({ app }, path) => app.setPath('downloads', path), downloads)
  const saved = join(temporary, 'verified-download.bin')
  await application.evaluate(({ BrowserWindow, dialog }, filePath) => {
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().startsWith('dsh-runtime://app/'))
    if (!window) throw new Error('SSH download test requires the main runtime window')
    const original = dialog.showSaveDialog
    let suggested
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = original
      suggested = options.defaultPath
      return { canceled: false, filePath }
    }
    globalThis.sshDownloadFinished = new Promise(resolve => {
      const deadline = setTimeout(() => resolve({ state: 'timeout' }), 15_000)
      window.webContents.session.once('will-download', (_event, item) => {
        item.once('done', (_doneEvent, state) => {
          clearTimeout(deadline)
          resolve({ state, suggested, filename: item.getFilename() })
        })
      })
    })
  }, saved)
  await page.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }) })
  await remotePath.fill('/download.bin')
  await downloadButton.click()
  const bytes = SFTP_DOWNLOAD.length
  await panel.getByText(new RegExp(`(?:完成：${bytes} 字节|Done: ${bytes} bytes)`, 'u')).waitFor({ state: 'visible', timeout: 15_000 })
  const download = await application.evaluate(() => globalThis.sshDownloadFinished)
  assert.equal(download.state, 'completed')
  assert.equal(download.filename, 'download.bin')
  assert.match(download.suggested, /[\\/]download\.bin$/u)
  assert.equal(download.suggested, join(downloads, 'download.bin'))
  assert.deepEqual(await readFile(saved), SFTP_DOWNLOAD)
  console.log('Verified the SFTP error, retry, suggested filename, and saved transfer bytes.')
}

async function closeApplication() {
  const application = activeApplication
  activeApplication = undefined
  if (application !== undefined) await application.close()
}

async function assertEncrypted(path, credential) {
  const raw = await readFile(path, 'utf8')
  const envelope = JSON.parse(raw)
  assert.equal(raw.includes(credential), false, 'credential file contains its original plaintext value')
  assert.equal(envelope.format, 'dsh-desktop-credentials')
  assert.equal(envelope.version, 1)
  assert.ok(typeof envelope.payload === 'string' && envelope.payload.length > 0)
}

try {
  await mkdir(dirname(oldStore), { recursive: true })
  await mkdir(dshHome, { recursive: true })
  await seedPrimaryRuntimePermissionForTest({ userData })
  sshServer = await TestSshServer.start()
  const compactHost = 'upgrade-no-lists'
  await writeFile(storeFile, '\uFEFF' + JSON.stringify({ version: 1, hosts: [{
    alias: compactHost, host: '127.0.0.1', port: sshServer.port, user: TEST_USER,
    auth: { kind: 'password', password: TEST_PASSWORD }, createdAt: 1, updatedAt: 1,
  }, {
    alias: legacyHost, host: '127.0.0.1', port: sshServer.port, user: TEST_USER,
    auth: { kind: 'password', password: TEST_PASSWORD }, proxyJump: [], tags: [],
    createdAt: Date.now(), updatedAt: Date.now(),
  }] }), { mode: 0o600 })
  const oldDocument = JSON.stringify({ version: 1, hosts: [{
    alias: importedHost, host: '127.0.0.1', port: sshServer.port, user: TEST_USER,
    auth: { kind: 'password', password: TEST_PASSWORD }, proxyJump: [], tags: [],
    createdAt: Date.now(), updatedAt: Date.now(),
  }] })
  await writeFile(oldStore, oldDocument, { mode: 0o600 })
  await writeFile(imStoreFile, JSON.stringify({ version: 1, channels: {
    webhook: { signingSecret: imCredential },
  } }), { mode: 0o600 })

  const first = await launchDesktop()
  activeApplication = first.application
  await openSshPanel(first.application, first.page)
  await first.page.locator('[data-dsh-ssh-view] tbody tr', { hasText: compactHost }).waitFor({ state: 'visible', timeout: 10_000 })
  await first.page.locator('[data-dsh-ssh-view] tbody tr', { hasText: legacyHost }).waitFor({ state: 'visible', timeout: 10_000 })
  const imported = first.page.locator('[data-dsh-ssh-view] tbody tr', { hasText: importedHost })
  assert.equal(await imported.count(), 0, 'Desktop does not import another Home without a user action')
  first.page.once('dialog', dialog => dialog.accept())
  const [importReceipt] = await Promise.all([
    first.page.waitForResponse(response => new URL(response.url()).pathname === '/api/dsh-ssh/hosts/import-legacy'),
    first.page.getByRole('button', { name: /^(?:导入旧版 SSH 主机|Import older SSH hosts)$/u }).click(),
  ])
  assert.equal(importReceipt.status(), 200)
  assert.deepEqual(await importReceipt.json(), { result: { added: 1, skipped: 0 } })
  await imported.waitFor({ state: 'visible', timeout: 10_000 })
  const firstRow = await createHostThroughUi(first.page, sshServer.port)
  await exerciseTerminal(first.page, firstRow, '__DSH_SSH_FIRST__')
  await exerciseDownload(first.application, first.page)
  assert.deepEqual(first.rendererErrors, [], `first-launch renderer errors: ${JSON.stringify(first.rendererErrors)}`)
  const firstLaunchConnectCount = sshServer.connectCount
  assert.ok(firstLaunchConnectCount >= 1, 'first application launch did not establish an SSH transport')
  await closeApplication()

  await assertEncrypted(storeFile, TEST_PASSWORD)
  await assertEncrypted(imStoreFile, imCredential)
  assert.equal(await readFile(oldStore, 'utf8'), oldDocument, 'import leaves the original private file byte-identical')

  const second = await launchDesktop()
  activeApplication = second.application
  await openSshPanel(second.application, second.page)
  await second.page.locator('[data-dsh-ssh-view] tbody tr', { hasText: compactHost }).waitFor({ state: 'visible', timeout: 10_000 })
  await second.page.locator('[data-dsh-ssh-view] tbody tr', { hasText: importedHost }).waitFor({ state: 'visible', timeout: 10_000 })
  const secondRow = await persistedHostRow(second.page)
  await exerciseTerminal(second.page, secondRow, '__DSH_SSH_SECOND__')
  assert.deepEqual(second.rendererErrors, [], `second-launch renderer errors: ${JSON.stringify(second.rendererErrors)}`)
  assert.ok(
    sshServer.connectCount > firstLaunchConnectCount,
    `expected a fresh SSH transport after application relaunch, observed ${sshServer.connectCount} after ${firstLaunchConnectCount}`,
  )

  console.log(`Verified ${source ? 'source' : 'packaged'} SSH panel, GUI host creation and fingerprint confirmation, password authentication, PTY I/O, SFTP failure and verified download, trust after relaunch, SSH and IM credential migration, explicit legacy SSH import, and no popup BrowserWindow.`)
} catch (error) {
  verificationError = error
  throw error
} finally {
  await closeApplication().catch(() => undefined)
  sshServer?.killAllClients()
  await sshServer?.stop().catch(() => undefined)
  try {
    await rm(temporary, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 })
  } catch (cleanupError) {
    if (verificationError === undefined) throw cleanupError
    console.warn(`SSH test cleanup could not remove temporary data: ${cleanupError.message}`)
  }
}
