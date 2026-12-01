import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { BUILTIN_SKIN_IDS } from '../src/profile-bundle-catalog.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { dismissStartupContinuationDialogs } from './dismiss-onboarding-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { prepareSourceSkins } from './prepare-source-skins.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { selectSkinRegression, switchToRegressionSkin, waitForStableSkinGeometry } from './skin-regression-fixture.mjs'
import { assertSkinCaption, inspectSkinCaption } from './skin-caption-fixture.mjs'

const appDir = resolve(import.meta.dirname, '..')
const { mode, skins, saveSnapshots } = selectSkinRegression(process.argv.slice(2), { worktree: resolve(appDir, '../..') })
const temporary = await mkdtemp(join(tmpdir(), 'dsh-skin-caption-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const evidence = { temporary, mode, skins: [] }
let app, page, stage = 'startup'

try {
  if (!executable) await prepareSourceSkins()
  await Promise.all([mkdir(userData), mkdir(dshHome)])
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  app = await electron.launch({ executablePath: executable || electronPath,
    args: executable ? [] : [join(appDir, 'src', 'main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: dshHome, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1' } })
  page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 180_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  await dismissStartupContinuationDialogs(page)
  stage = 'catalog'
  await page.waitForFunction(() => window.__skinRuntime?.controller && document.querySelector('[data-dsh-frame]'), undefined, { timeout: 120_000 })
  await page.evaluate(async ids => {
    const runtime = window.__skinRuntime
    await runtime.refreshCatalog()
    for (const id of ids) if (!runtime.find(id)) throw new Error(`Missing preserved skin: ${id}`)
  }, BUILTIN_SKIN_IDS)
  // Return to Official last and verify that the skin caption releases its inset.
  for (const id of [...skins.filter(Boolean), null]) {
    stage = `caption-${id ?? 'official'}`
    await switchToRegressionSkin(page, id)
    const { stable, geometry } = await waitForStableSkinGeometry(page, inspectSkinCaption)
    assert.ok(stable, `${id}: caption geometry did not settle`)
    assertSkinCaption(geometry, id)
    evidence.skins.push({ id, ...(saveSnapshots ? { geometry } : { root: geometry.root, bars: geometry.bars, layers: geometry.sheets }) })
    console.log(`Skin caption geometry passed: ${id ?? 'official'}`)
    if (saveSnapshots) await page.screenshot({ path: join(temporary, `${stage}.png`) })
  }
  console.log(`${mode} skin caption matrix passed: ${temporary}`)
} catch (error) {
  evidence.failure = { stage, message: error.message, stack: error.stack }
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
    await page.evaluate(inspectSkinCaption).then(geometry => writeFile(join(temporary, 'failure-geometry.json'),
      JSON.stringify({ stage, geometry }, null, 2))).catch(() => {})
  }
  throw error
} finally {
  await closeIsolatedElectron(app)
  await writeFile(join(temporary, 'evidence.json'), JSON.stringify(evidence, null, 2))
}
