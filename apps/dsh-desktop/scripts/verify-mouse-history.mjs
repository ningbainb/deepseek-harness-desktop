import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'

const appDir = join(import.meta.dirname, '..')
const temporary = await mkdtemp(join(tmpdir(), 'dsh-mouse-history-'))
const userData = join(temporary, 'user-data')
let instance
try {
  await seedPrimaryRuntimePermissionForTest({ userData })
  const packaged = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  instance = await electron.launch({
    executablePath: packaged || electronPath,
    args: packaged ? [] : [join(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: join(temporary, 'home'),
      DSH_AGENTS_HOME: join(temporary, 'agents'), DSH_DESKTOP_DISABLE_UPDATES: '1' },
  })
  const page = await instance.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await page.locator('#dsh-desktop-window-chrome').waitFor()
  const cdp = await page.context().newCDPSession(page)
  const clickSide = async button => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button, x: 40, y: 90, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button, x: 40, y: 90, clickCount: 1 })
  }
  const marker = await page.evaluate(() => {
    history.pushState({ mouseHistory: 1 }, '', '#mouse-history-one')
    history.pushState({ mouseHistory: 2 }, '', '#mouse-history-two')
    return location.href
  })
  await clickSide('back')
  await page.waitForURL(/#mouse-history-one$/u)
  await clickSide('forward')
  await page.waitForURL(marker)
  await clickSide('back')
  await page.waitForURL(/#mouse-history-one$/u)
  await clickSide('back')
  await page.waitForFunction(() => !location.hash.startsWith('#mouse-history'))
  const main = await instance.browserWindow(page)
  assert.equal(await main.evaluate(win => win.webContents.navigationHistory.canGoBack()), false)
  await clickSide('back')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.match(page.url(), /^dsh-runtime:\/\/app\//u)
  assert.equal(await page.locator('#dsh-desktop-window-chrome').isVisible(), true)
  console.log('Mouse Back and Forward preserved the live runtime and its in-app history.')
} finally {
  try { await instance?.close() } finally { await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }) }
}
