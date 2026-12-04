import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { _electron as electron } from 'playwright'

import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { createPresetBuffer } from '../src/presets/preset-archive.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { visitDockDestination } from './dock-settings-fixture.mjs'

const delay = (milliseconds) => new Promise((resolveDelay) => { setTimeout(resolveDelay, milliseconds) })

async function waitForWindow(app, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const match = app.windows().find(predicate)
    if (match) return match
    await delay(100)
  }
  throw new Error('timed out waiting for the expected Desktop window')
}

export async function runPresetDeepLinkE2E({ appDir, executablePath, electronPath, timeoutMs = 120_000, verifyImport = false }) {
  const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-preset-deep-link-e2e-'))
  const dshHome = join(temporary, 'dsh-home')
  const userData = join(temporary, 'user-data')
  const presetPath = join(temporary, 'review-only.dshpreset')
  const desktopManifest = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'))
  const runtimeVersion = desktopManifest.dependencies?.['@deepseek-ai/dsh']
  if (typeof runtimeVersion !== 'string') throw new Error('Desktop manifest does not declare an exact DSH runtime')
  const preset = createPresetBuffer({
    manifest: {
      name: 'Packaged preview fixture',
      description: 'Must be reviewed without applying files.',
      createdAt: '2026-08-19T00:00:00.000Z',
      source: { desktopVersion: desktopManifest.version, runtimeVersion },
      requiredCapabilities: [],
      requiredSecrets: ['EXAMPLE_API_KEY'],
    },
    settings: { language: 'en' },
    skills: {
      'preview-only': {
        'SKILL.md': '# Preview only\n\nThis file must not be written until the user confirms import.\n',
      },
    },
    taskTemplates: [{ id: 'preview-template', title: 'Preview only' }],
    readme: '# Preview fixture\n',
  })
  await writeFile(presetPath, preset, { flag: 'wx' })
  await seedPrimaryRuntimePermissionForTest({ userData })

  let app
  let primaryFailure
  try {
    app = await electron.launch({
      executablePath: executablePath || electronPath,
      args: executablePath
        ? [presetPath, 'dsh-community://extensions']
        : [join(appDir, 'src', 'main.mjs'), presetPath, 'dsh-community://extensions'],
      cwd: executablePath ? dirname(resolve(executablePath)) : appDir,
      env: {
        ...process.env,
        DSH_HOME: dshHome,
        DSH_DESKTOP_USER_DATA: userData,
        DSH_DESKTOP_DISABLE_UPDATES: '1',
        DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      },
    })
    const extensionPage = await waitForWindow(app, (page) => /extensions\.html/u.test(page.url()), timeoutMs)
    await extensionPage.locator('#preset-name').filter({ hasText: 'Packaged preview fixture' }).waitFor({ state: 'visible', timeout: timeoutMs })
    assert.equal(await extensionPage.locator('#presets-tab').getAttribute('aria-selected'), 'true')
    const text = await extensionPage.locator('body').innerText()
    assert.match(text, /EXAMPLE_API_KEY/u)
    assert.doesNotMatch(text, new RegExp(temporary.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu'))
    await assert.rejects(access(join(dshHome, 'skills', 'preview-only')), /ENOENT/u)
    await assert.rejects(access(join(dshHome, 'settings.yaml')), /ENOENT/u)
    await assert.rejects(access(join(dshHome, 'task-templates.json')), /ENOENT/u)

    const mainPage = await waitForWindow(app, (page) => page.url().startsWith('dsh-runtime://app/'), timeoutMs)
    await mainPage.waitForSelector('style[data-plugin="@ningbainb/dsh-client-ui-mode-switcher"]', {
      state: 'attached',
      timeout: timeoutMs,
    })
    await extensionPage.waitForFunction(() => document.querySelector('#plugins-tab')?.getAttribute('aria-selected') === 'true', undefined, {
      timeout: timeoutMs,
    })
    assert.equal(await extensionPage.locator('#plugins-tab').getAttribute('aria-selected'), 'true')
    console.log('verified .dshpreset preview-only ingress and queued dsh-community://extensions dispatch after Runtime readiness')

    if (verifyImport) {
      const profileDir = join(dshHome, 'profiles', 'desktop')
      const stateDir = join(userData, 'plugin-recovery')
      const snapshotId = await app.evaluate(async (_electron, input) => {
        const vm = process.getBuiltinModule('node:vm')
        const { PluginRecoveryStore } = await vm.runInThisContext('import(' + JSON.stringify(input.moduleUrl) + ')', {
          importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
        })
        const store = new PluginRecoveryStore({ profileDir: input.profileDir, stateDir: input.stateDir })
        return (await store.captureSnapshot({ kind: 'before-mutation' })).id
      }, { profileDir, stateDir, moduleUrl: pathToFileURL(join(appDir, 'src', 'plugin-recovery.mjs')).href })
      assert.match(snapshotId, /^\d+-[a-f0-9]{8}$/u)
      const recovery = await extensionPage.evaluate(() => window.dshDesktop.getPluginRecoveryState())
      assert.ok(recovery.snapshots.some(snapshot => snapshot.id === snapshotId && snapshot.kind === 'before-mutation'))
      assert.deepEqual(
        await readFile(join(stateDir, 'snapshots', snapshotId, 'package.json')),
        await readFile(join(profileDir, 'package.json')),
      )
      console.log('verified a source Electron recovery snapshot is readable through Extension Dock')

      const diagnosticPath = join(temporary, 'repair-diagnostics.json')
      const restoreDialogs = await app.evaluateHandle(({ dialog }, filePath) => {
        const originalSave = dialog.showSaveDialog
        const originalConfirm = dialog.showMessageBox
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
        dialog.showMessageBox = async () => ({ response: 1 })
        return () => {
          dialog.showSaveDialog = originalSave
          dialog.showMessageBox = originalConfirm
        }
      }, diagnosticPath)
      try {
        await withFileLock(join(stateDir, 'state.json'), async () => {
          const result = await extensionPage.evaluate(() => window.dshDesktop.exportPluginDiagnostics())
          assert.deepEqual(result, { canceled: false, exported: true })
          const report = JSON.parse(await readFile(diagnosticPath, 'utf8'))
          assert.ok(report.diagnostics.recovery.snapshotCount > 0)
          assert.equal(report.diagnostics.collectionIssues.some(issue => issue.source.startsWith('plugin-')), false)
          assert.equal(report.manifest.automaticUpload, false)
        })
      } finally {
        await restoreDialogs.evaluate(restore => restore())
        await restoreDialogs.dispose()
      }
      console.log('verified Dock diagnostic export includes committed recovery data while another process holds the writer lock')

      await visitDockDestination(extensionPage, 'backup-tab')
      await extensionPage.locator('#presets-tab').click()
      const dockWindow = await app.browserWindow(extensionPage)
      await dockWindow.evaluate(({ webContents }) => {
        const send = webContents.send
        const dropped = new Set(['prefetched', 'starting', 'committed'])
        webContents.failedPresetProgress = []
        webContents.send = function (channel, ...args) {
          const progress = args[0]
          if (channel === 'extensions:operation-progress' && progress?.operation === 'preset-import' && dropped.has(progress.phase)) {
            this.failedPresetProgress.push(progress.phase)
            throw new Error('fixture: Dock progress delivery failed')
          }
          return Reflect.apply(send, this, [channel, ...args])
        }
      })
      await extensionPage.locator('#preset-confirm').check()
      extensionPage.once('dialog', dialog => dialog.accept())
      await extensionPage.locator('#import-preset').click()
      await extensionPage.locator('#preset-plan').waitFor({ state: 'hidden', timeout: timeoutMs })
      assert.deepEqual(await dockWindow.evaluate(({ webContents }) => webContents.failedPresetProgress), ['prefetched', 'starting', 'committed'])
      assert.match(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), /^language: en$/mu)
      assert.match(await readFile(join(dshHome, 'skills', 'preview-only', 'SKILL.md'), 'utf8'), /^# Preview only/u)
      const templates = JSON.parse(await readFile(join(dshHome, 'task-templates.json'), 'utf8'))
      assert.ok(templates.some(template => template.id === 'preview-template'))
      assert.equal((await readdir(dshHome)).some(name => name.startsWith('.dshpreset-stage-')), false)
      console.log('verified confirmed source import, Runtime restart, configuration bytes, and staging cleanup despite failed Dock progress delivery')
    }
  } catch (error) {
    primaryFailure = error
    console.error(error)
    const runtimeLog = await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
    if (runtimeLog) console.error(`recent Runtime log:\n${runtimeLog.slice(-4_000)}`)
    throw error
  } finally {
    try {
      await closeIsolatedElectron(app)
    } catch (cleanupFailure) {
      if (primaryFailure) throw new AggregateError([primaryFailure, cleanupFailure], 'preset acceptance and cleanup failed', { cause: primaryFailure })
      throw cleanupFailure
    }
    await rm(temporary, { recursive: true, force: true })
  }
}
