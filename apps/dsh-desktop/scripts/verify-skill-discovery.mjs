import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'

import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { DEFAULT_STARTUP_TIMEOUT_MS } from '../src/runtime-controller.mjs'
import { expandSidebarTools } from './sidebar-tools-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
// Page readiness also includes cold profile projection before Runtime starts.
const runtimeReadyTimeoutMs = Math.max(DEFAULT_STARTUP_TIMEOUT_MS, 600_000)
const screenshotArgument = process.argv.find((argument) => argument.toLowerCase().endsWith('.png'))
const screenshot = screenshotArgument ? resolve(screenshotArgument) : undefined
const inventoryArgument = process.argv.find(argument => argument.startsWith('--fixture-skills='))
const fixtureSkillCount = Number(inventoryArgument?.split('=')[1] ?? 1)
assert.ok(Number.isSafeInteger(fixtureSkillCount) && fixtureSkillCount >= 1 && fixtureSkillCount <= 2_000,
  '--fixture-skills must be between 1 and 2000')
const skillName = 'desktop-shared-root-check'
const fixtureSkills = [skillName, ...Array.from({ length: fixtureSkillCount - 1 }, (_, index) => `desktop-test-skill-${index + 1}`)]
const skillBody = 'The installed skill body stays behind the skill loader.'
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-skill-discovery-e2e-'))
const userData = resolve(temporary, 'user-data')
const dshHome = resolve(temporary, 'dsh-home')
let electronApp

try {
  await seedPrimaryRuntimePermissionForTest({ userData })
  await mkdir(dshHome, { recursive: true })
  await writeFile(resolve(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(resolve(dshHome, 'settings.yaml'), JSON.stringify({ 'ui-onboarding': { welcomeNoticeVersion: '2026-08-13.1' } }))
  for (const name of fixtureSkills) {
    const skillRoot = resolve(dshHome, 'skills', name)
    await mkdir(skillRoot, { recursive: true })
    await writeFile(resolve(skillRoot, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Desktop canonical skill root check\n---\n\n# Instructions\n${skillBody}\n`, 'utf8')
  }

  electronApp = await electron.launch({
    timeout: runtimeReadyTimeoutMs,
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [resolve(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_DESKTOP_USER_DATA: userData,
      DSH_HOME: dshHome,
      DSH_AGENTS_HOME: resolve(temporary, 'agents-home'),
    },
  })
  await useChineseFixtureLocale(electronApp)
  const page = await electronApp.firstWindow({ timeout: runtimeReadyTimeoutMs })
  try {
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: runtimeReadyTimeoutMs })
  } catch (error) {
    console.error((await readFile(resolve(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')).slice(-8_000))
    throw error
  }
  await dismissFirstRunModelChooserWhenShown(page)

  const inventoryStarted = performance.now()
  const inventory = await page.evaluate(() => window.dshDesktop.listSkills())
  const inventoryMs = performance.now() - inventoryStarted
  const desktopSkill = inventory.skills.find((skill) => skill.name === skillName)
  assert.ok(desktopSkill, 'Extension Dock/Desktop inventory did not discover the canonical user skill')
  assert.equal(desktopSkill.source, 'user-dsh')
  const localSkills = new Set(inventory.skills.filter(skill => skill.source === 'user-dsh').map(skill => skill.name))
  assert.ok(fixtureSkills.every(name => localSkills.has(name)), 'Desktop inventory must include every fixture skill')
  assert.equal(JSON.stringify(inventory).includes(skillBody), false)

  await expandSidebarTools(page)
  const entry = page.getByRole('button').filter({ has: page.locator('[data-dsh-panel-entry="skill-explorer"]') })
  try {
    await entry.waitFor({ state: 'visible', timeout: 20_000 })
  } catch (error) {
    console.error(`Unified skill-management entry missing. Loaded plugins: ${JSON.stringify(await page.evaluate(() =>
      [...document.querySelectorAll('style[data-plugin]')].map((element) => element.dataset.plugin)))}`)
    throw error
  }
  assert.equal(await entry.getAttribute('data-dsh-desktop-management-entry'), 'skills')
  const dockPromise = electronApp.waitForEvent('window', {
    predicate: candidate => candidate.url().includes('extensions.html'),
    timeout: 10_000,
  }).catch(() => electronApp.windows().find(candidate => candidate.url().includes('extensions.html')))
  const dockStarted = performance.now()
  await entry.click()
  let dock = await dockPromise
  for (let attempt = 0; !dock && attempt < 120; attempt += 1) {
    dock = electronApp.windows().find(candidate => candidate.url().includes('extensions.html'))
    if (!dock) await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(dock, 'Skill Center entry did not open the Extension Dock')
  await dock.locator('#skills').waitFor({ state: 'visible' })
  assert.equal(await dock.locator('#skills-tab').getAttribute('aria-selected'), 'true')
  const row = dock.locator('#skill-list .item').filter({ hasText: skillName })
  await row.waitFor({ state: 'visible', timeout: 20_000 })
  const dockRenderMs = performance.now() - dockStarted
  assert.match(await row.textContent() ?? '', /Desktop canonical skill root check/u)
  assert.match(await row.textContent() ?? '', /用户 · \.dsh/iu)
  assert.match(await row.locator('[data-open-skill]').getAttribute('title') ?? '', /user-dsh/iu)
  assert.match(await dock.locator('#skills').textContent() ?? '', /~\/.dsh\/skills/u)

  const apiStarted = performance.now()
  const apiPayload = await page.evaluate(async () => {
    const response = await fetch('/api/dsh-skill-explorer/list')
    return { status: response.status, body: await response.json() }
  })
  const explorerApiMs = performance.now() - apiStarted
  assert.equal(apiPayload.status, 200)
  assert.equal(JSON.stringify(apiPayload.body).includes(skillBody), false)
  assert.equal(apiPayload.body.groups.some((group) =>
    group.key === 'user-dsh' && group.skills.some((skill) => skill.name === skillName)), true)

  if (screenshot) await dock.screenshot({ path: screenshot })
  if (inventoryArgument !== undefined) console.log(JSON.stringify({ fixtureSkillCount, inventoryMs, dockRenderMs, explorerApiMs }))
  console.log(`verified shared Desktop and Extension Dock skill root at ${dshHome}`)
} finally {
  await electronApp?.close()
  await rm(temporary, { recursive: true, force: true })
}
