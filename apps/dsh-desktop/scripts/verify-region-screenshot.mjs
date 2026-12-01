import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { createFixtureWorkspace, createSessionInWorkspace, reenterSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissStartupContinuationDialogs } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const appDir = fileURLToPath(new URL('../', import.meta.url))
const overlayUrl = /\/screenshot-selection\.html$/u
const runtimeUrl = /^dsh-runtime:\/\/app\//u
const temporary = await mkdtemp(join(tmpdir(), 'dsh-region-screenshot-'))
const userData = join(temporary, 'user-data')
let application

async function waitForWindow(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = application.windows().find(candidate => url.test(candidate.url()))
    if (page) return page
    await delay(50)
  }
  assert.fail(`Electron window did not open for ${url}`)
}

async function captureOverlay() {
  const overlay = await waitForWindow(overlayUrl, 8_000)
  await overlay.waitForFunction(() => document.querySelector('#screenshot-preview')?.naturalWidth === 320)
  return overlay
}

async function completeSelection(overlay) {
  const size = await overlay.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const closed = overlay.waitForEvent('close')
  await overlay.mouse.move(size.width / 4, size.height / 4)
  await overlay.mouse.down()
  await overlay.mouse.move(size.width / 2, size.height / 2)
  await overlay.mouse.up()
  await closed
}

async function startFromRegisteredShortcut() {
  await application.evaluate(() => globalThis.regionScreenshotFixture.startFromShortcut())
}

try {
  assert.equal(process.platform, 'win32', 'the native shortcut fixture requires Windows')
  const paths = [join(temporary, 'first-project'), join(temporary, 'second-project')]
  await Promise.all(paths.map(path => mkdir(path)))
  await seedPrimaryRuntimePermissionForTest({ userData })
  application = await electron.launch({
    executablePath: electronPath,
    args: ['-r', fileURLToPath(new URL('./region-screenshot-main-fixture.cjs', import.meta.url)), join(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_HOME: join(temporary, 'dsh-home'),
      DSH_AGENTS_HOME: join(userData, 'agents'),
    },
  })
  const page = await waitForWindow(runtimeUrl, process.env.CI ? 240_000 : 120_000)
  assert.equal(await application.evaluate(({ globalShortcut }) => (
    typeof globalThis.regionScreenshotFixture?.startFromShortcut === 'function'
      && globalShortcut.isRegistered('CommandOrControl+Alt+Shift+4')
  )), true, 'the synthetic fixture and native Windows shortcut must be installed before capture')
  let prompts = 0
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/session/prompt') prompts++
  })
  page.setDefaultTimeout(12_000)
  await page.locator('style[data-plugin-css="@ningbainb/dsh-client-ui-aionui-panel/screenshot.module.css"]')
    .waitFor({ state: 'attached', timeout: 30_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  await dismissStartupContinuationDialogs(page)
  const firstWorkspace = await createFixtureWorkspace(page, paths[0])
  const first = await createSessionInWorkspace(page, firstWorkspace)
  const card = page.locator('[data-composer-card]:visible')
  const composer = card.locator('textarea:not([disabled]), [data-composer-input][contenteditable="true"]')
  const button = card.locator('[data-dsh-region-screenshot]')
  const images = card.locator('img[src^="blob:"]')
  const draft = () => composer.evaluate(input => input.value ?? input.textContent)
  const readCrop = () => images.evaluate(async image => {
    await image.decode()
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return { width: image.naturalWidth, height: image.naturalHeight, rgba: [...context.getImageData(0, 0, 1, 1).data] }
  })

  await composer.fill('First unsent draft')
  await button.click()
  await completeSelection(await captureOverlay())
  await images.waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await draft(), 'First unsent draft')
  const crop = await readCrop()
  assert.ok(crop.width >= 79 && crop.width <= 81 && crop.height >= 59 && crop.height <= 61, JSON.stringify(crop))
  assert.deepEqual(crop.rgba, [193, 97, 31, 255])
  console.log('Composer button inserted the selected synthetic pixels and preserved the unsent draft.')

  const secondWorkspace = await createFixtureWorkspace(page, paths[1])
  const second = await createSessionInWorkspace(page, secondWorkspace)
  assert.notEqual(second, first)
  const selectFirst = () => reenterSessionInWorkspace(page, firstWorkspace, first, paths[0])
  const selectSecond = () => reenterSessionInWorkspace(page, secondWorkspace, second, paths[1])
  await composer.fill('Second unsent draft')
  assert.equal(await images.count(), 0)

  await startFromRegisteredShortcut()
  const cancelled = await captureOverlay()
  await Promise.all([cancelled.waitForEvent('close'), cancelled.keyboard.down('Escape')])
  assert.equal(await draft(), 'Second unsent draft')
  assert.equal(await images.count(), 0)

  await button.click()
  const switched = await captureOverlay()
  await selectFirst()
  await selectSecond()
  await completeSelection(switched)
  assert.equal(await draft(), 'Second unsent draft')
  assert.equal(await images.count(), 0)
  await selectFirst()
  assert.equal(await images.count(), 1)

  await selectSecond()
  await startFromRegisteredShortcut()
  await completeSelection(await captureOverlay())
  await images.waitFor({ state: 'visible', timeout: 8_000 })
  assert.deepEqual((await readCrop()).rgba, [196, 97, 31, 255], 'only the new screenshot may appear on retry')
  assert.equal(await draft(), 'Second unsent draft')
  assert.equal(await application.evaluate(() => globalThis.regionScreenshotFixture.captures), 4)
  assert.equal(prompts, 0, 'the screenshot must remain in the draft until manually sent')
  console.log('Native shortcut registration and callback, Escape, session isolation, and retry verified.')
} finally {
  await application?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
}
