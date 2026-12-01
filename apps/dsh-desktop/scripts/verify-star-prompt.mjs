import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const runtimeReadyTimeoutMs = 120_000
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-desktop-star-e2e-'))
const userData = resolve(temporary, 'user-data')
const dshHome = resolve(temporary, 'dsh-home')

async function launchDesktop({ preview = false } = {}) {
  await seedPrimaryRuntimePermissionForTest({ userData })
  const instance = await electron.launch({
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [resolve(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_USER_DATA: userData,
      DSH_HOME: dshHome,
      DSH_DESKTOP_STAR_PROMPT_PREVIEW: preview ? '1' : '0',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
    },
  })
  await useChineseFixtureLocale(instance)
  return instance
}

async function waitForHarnessPage(electronApp) {
  const page = await electronApp.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: runtimeReadyTimeoutMs })
  await page.locator('#dsh-desktop-window-chrome').waitFor({ state: 'visible' })
  return page
}

let electronApp
try {
  await mkdir(userData, { recursive: true })
  await writeFile(resolve(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: ['3.4.0'] }), 'utf8')
  electronApp = await launchDesktop()
  const firstPage = await waitForHarnessPage(electronApp)
  await firstPage.evaluate(() => {
    const modal = document.createElement('section')
    modal.id = 'star-ordering-fixture'
    modal.setAttribute('role', 'dialog')
    modal.style.cssText = 'position:fixed;inset:50px;z-index:2147483646;background:white;padding:30px'
    const close = document.createElement('button')
    close.textContent = 'Close ordering fixture'
    close.addEventListener('click', () => modal.remove())
    modal.append(close)
    document.body.append(modal)
  })
  const firstPrompt = firstPage.locator('#dsh-desktop-star-prompt[data-open="true"]')
  await firstPage.locator('#star-ordering-fixture').waitFor()
  const reportSuccess = (turn) => firstPage.evaluate(turn => window.dshDesktop.recordStarPromptSuccess('star-e2e-fixture', turn), turn)
  assert.equal(await reportSuccess(0), false, 'first completed turn cannot show a prompt')
  assert.equal(await reportSuccess(0), false, 'the same completed turn cannot count twice')
  assert.equal(await reportSuccess(1), false, 'second completed turn cannot show a prompt')
  assert.equal(await firstPage.locator('#dsh-desktop-star-prompt').count(), 0)
  assert.equal(await reportSuccess(2), true, 'third distinct completed turn makes the prompt eligible')
  await firstPage.waitForTimeout(1500)
  assert.equal(await firstPrompt.count(), 0, 'existing dialog must not be interrupted by the Star prompt')
  assert.deepEqual(JSON.parse(await readFile(resolve(userData, 'star-prompt-state.json'), 'utf8')).shownVersions, ['3.4.0'],
    'a blocked prompt must not consume its version claim')
  await firstPage.getByRole('button', { name: 'Close ordering fixture', exact: true }).click()
  const intro = firstPage.getByRole('dialog').filter({ hasText: /内测声明|插件、技能和桌面核心功能在这里/u })
  const proceed = intro.getByRole('button', { name: /^(继续|Continue)$/u }).last()
  const later = firstPage.locator('[data-dsh-first-run-chooser]').getByRole('button', { name: /^(?:稍后再说|Maybe later)$/u })
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await firstPrompt.isVisible()) break
    if (await proceed.isVisible() && await proceed.isEnabled()) {
      assert.equal(await firstPrompt.count(), 0, 'native introductory dialog takes priority')
      await proceed.click()
    } else if (await later.isVisible() && await later.isEnabled()) {
      assert.equal(await firstPrompt.count(), 0, 'native first-run model chooser takes priority')
      await later.click()
    }
    await firstPage.waitForTimeout(250)
  }
  await firstPrompt.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await firstPage.locator('#root').evaluate(root => root.classList.contains('dsh-desktop-modal-layer')), false,
    'native dialogs must not promote the conversation application root into a modal overlay')
  await firstPrompt.getByText(`${STAR_PROMPT_VERSION} · 社区支持`, { exact: true }).waitFor({ state: 'visible' })
  await firstPage.getByRole('button', { name: '去 GitHub 点个 Star' }).waitFor({ state: 'visible' })
  await firstPrompt.getByRole('button', { name: '在爱发电支持我' }).waitFor({ state: 'visible' })
  assert.equal(await firstPrompt.locator('.dsh-star-sponsor-link').getAttribute('href'), 'https://afdian.com/a/ningbai')
  const qr = firstPrompt.locator('.dsh-star-sponsor img')
  await qr.waitFor({ state: 'visible' })
  await qr.evaluate(image => image.decode())
  assert.match(await qr.getAttribute('src'), /^data:image\/png;base64,/u)
  assert.equal(await qr.evaluate(image => image.naturalWidth), 288)
  assert.equal(await firstPrompt.getByRole('button', { name: '先继续使用', exact: true }).evaluate(button => {
    const bounds = button.getBoundingClientRect()
    return bounds.top >= 0 && bounds.bottom <= window.innerHeight
  }), true, 'dismiss remains in the viewport without scrolling the support copy')
  if (process.env.DSH_STAR_SCREENSHOT) await firstPrompt.screenshot({ path: process.env.DSH_STAR_SCREENSHOT })
  await firstPage.getByRole('button', { name: '先继续使用', exact: true }).click()
  await firstPrompt.waitFor({ state: 'hidden' })

  const claimedState = JSON.parse(await readFile(resolve(userData, 'star-prompt-state.json'), 'utf8'))
  if (!claimedState.shownVersions?.includes(STAR_PROMPT_VERSION)) {
    throw new Error(`${STAR_PROMPT_VERSION} Star prompt did not persist its once-per-release claim: ${JSON.stringify(claimedState)}`)
  }
  if (!claimedState.shownVersions?.includes('3.4.0')) throw new Error('upgrade discarded the previous release claim')

  await electronApp.close()
  electronApp = undefined
  electronApp = await launchDesktop()
  const thirdPage = await waitForHarnessPage(electronApp)
  await thirdPage.waitForTimeout(1_600)
  if (await thirdPage.locator('#dsh-desktop-star-prompt[data-open="true"]').isVisible()) {
    throw new Error(`the ${STAR_PROMPT_VERSION} Star prompt appeared more than once for the same user profile`)
  }

  await electronApp.close()
  electronApp = undefined
  electronApp = await launchDesktop({ preview: true })
  const secondPage = await waitForHarnessPage(electronApp)
  const previewPrompt = secondPage.locator('#dsh-desktop-star-prompt[data-open="true"]')
  await previewPrompt.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await secondPage.locator('#root').evaluate(root => root.classList.contains('dsh-desktop-modal-layer')), false,
    'preview dismissal must remain reachable above the conversation application root')
  await secondPage.getByRole('button', { name: '加入社群，随时反馈 Bug' }).waitFor({ state: 'visible' })
  await secondPage.getByRole('button', { name: '先继续使用', exact: true }).click()
  await previewPrompt.waitFor({ state: 'hidden' })

  const previewState = JSON.parse(await readFile(resolve(userData, 'star-prompt-state.json'), 'utf8'))
  if (JSON.stringify(previewState) !== JSON.stringify(claimedState)) {
    throw new Error(`preview mode changed Star prompt state: ${JSON.stringify(previewState)}`)
  }
  console.log('verified Star prompt waits for three completed turns and existing dialogs, appears once, preserves upgrade claims and preview behavior')
} catch (error) {
  const runtimeLog = await readFile(resolve(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
  if (runtimeLog) console.error(runtimeLog.split(/\r?\n/u).slice(-80).join('\n'))
  throw error
} finally {
  await electronApp?.close()
  await rm(temporary, { recursive: true, force: true })
}
