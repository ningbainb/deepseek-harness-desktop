import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import test from 'node:test'
import { resolveNsisCompiler } from '../scripts/nsis-compiler.mjs'
import { prepareInstallerElectronPayload } from '../scripts/installer-electron-payload.mjs'
import { assertInstallerFixtureProcessIsolation } from '../scripts/installer-fixture-process-guard.mjs'
import { prepareBrowserPreflightFixtureResources } from './fixtures/browser-preflight-resources.mjs'
import { payloadFixture } from './fixtures/electron-payload.mjs'
import { windowsInstallerTestOptions } from './fixtures/installer-platform.mjs'

const windowsOnly = windowsInstallerTestOptions()

const exec = promisify(execFile)
const desktop = resolve(import.meta.dirname, '..')
const present = path => access(path).then(() => true, () => false)
const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
let compiler, plugins, sevenZip

test.before(async () => {
  if (process.platform !== 'win32') return
  // Tool downloads are setup. Keep the original budgets for the compiled installer and rollback exercise.
  compiler = await resolveNsisCompiler()
  plugins = await builderRequire('app-builder-lib/out/toolsets/windows.js').getNsisPluginsPath()
  sevenZip = await builderRequire('app-builder-lib/out/toolsets/7zip.js').getPath7za()

  // NSIS is x86. Prepare the same Windows PowerShell host on a missing
  // installation before measuring the real upgrade and Cancel interaction.
  const directory = await mkdtemp(join(tmpdir(), 'dsh-native-powershell-'))
  const platformIs64Bit = process.arch !== 'ia32' || Boolean(process.env.PROCESSOR_ARCHITEW6432)
  const systemDirectory = platformIs64Bit ? 'SysWOW64' : 'System32'
  const powerShell = join(process.env.SystemRoot, systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const started = performance.now()
  try {
    await exec(powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', join(desktop, 'build/cleanup-stale-processes.ps1'), '-InstallDirectory', join(directory, 'not-installed')],
    { windowsHide: true, timeout: 45_000 })
    console.log('Prepared the native installer PowerShell host in ' + Math.round(performance.now() - started) + ' ms')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, { timeout: 120_000 })

test('stock CopyFiles failure followed by its real Cancel button immediately restores old install and registry', { ...windowsOnly, timeout: 60_000 }, async t => {
  const started = Date.now(), timeline = []
  const observe = phase => timeline.push({ phase, at: new Date().toISOString(), elapsedMs: Date.now() - started })
  observe('case-start')
  await assertInstallerFixtureProcessIsolation()
  let removeFixture
  const f = await payloadFixture({ after: fn => { removeFixture = fn } })
  const install = join(f.root, 'old-install'), temporary = join(f.root, 'isolated-temp')
  const key = `Software\\DeepSeekHarnessDesktopTests\\extract-${process.pid}-${Date.now()}`
  const helper = join(desktop, 'build/installer-upgrade-transaction.ps1')
  await mkdir(join(install, 'resources'), { recursive: true }); await mkdir(temporary)
  await writeFile(join(install, 'DeepSeek Harness Desktop.exe'), 'old-exe')
  await writeFile(join(install, 'resources/app.asar'), 'old-asar')
  const home = join(f.root, 'data'), redirectedHome = join(f.root, 'redirected-home')
  await mkdir(home)
  await symlink(home, redirectedHome, 'junction')
  await writeFile(join(home, 'session.jsonl'), 'original-session')
  await exec('reg.exe', ['ADD', `HKCU\\${key}\\Install`, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', install, '/f'], { windowsHide: true })
  await exec('reg.exe', ['ADD', `HKCU\\${key}\\Uninstall`, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', 'old', '/f'], { windowsHide: true })
  let child, exited, staged
  async function observation() {
    const files = {}
    for (const name of ['prepared.txt', 'lock-ready.txt', 'fixture-context.txt', 'fixture-phases.txt']) {
      try {
        const path = join(temporary, name), info = await stat(path)
        files[name] = { modifiedAt: info.mtime.toISOString(), text: (await readFile(path, 'utf8')).slice(0, 8192) }
      } catch (error) { files[name] = { error: error.code ?? error.message } }
    }
    const installerLogs = []
    for (const name of await readdir(temporary).catch(() => [])) {
      if (!/^dsh-desktop-install-.*\.log$/u.test(name)) continue
      installerLogs.push({ name, text: await readFile(join(temporary, name), 'utf16le').catch(error => `<unreadable: ${error.code ?? error.message}>`) })
    }
    const result = { at: new Date().toISOString(), timeline, files, installerLogs, target: { pid: child?.pid,
      exitCode: child?.exitCode, signalCode: child?.signalCode },
    unexpectedSuccess: await present(join(install, 'unexpected-success.txt')) }
    // Independent artifact survives fixture cleanup even when log downloads fail.
    const evidence = resolve(desktop, '../../.tmp/release-qa/installer-cancel')
    try {
      await mkdir(evidence, { recursive: true })
      await writeFile(join(evidence, `${process.pid}-${started}-${timeline.at(-1)?.phase}.json`), JSON.stringify(result, null, 2) + '\n')
    } catch (error) {
      result.evidenceWriteError = error.code ?? error.message
    }
    return result
  }
  t.after(async () => {
    observe('before-cleanup')
    try {
      console.log('native fixture before cleanup', JSON.stringify(await observation()))
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited }
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper,
        '-Mode', 'Rollback', '-InstallDirectory', install, '-InstallRegistryKey', `${key}\\Install`, '-UninstallRegistryKey', `${key}\\Uninstall`],
      { windowsHide: true, env: { ...process.env, TEMP: temporary, TMP: temporary } }).catch(() => {})
      await exec('reg.exe', ['DELETE', `HKCU\\${key}`, '/f'], { windowsHide: true }).catch(() => {})
      await staged?.restore()
      await removeFixture()
    }
  })
  staged = await prepareInstallerElectronPayload(f.app)
  const adapter = JSON.parse(await readFile(staged.builderArguments[0].slice(staged.builderArguments[0].indexOf('=') + 1), 'utf8'))
  const resources = await prepareBrowserPreflightFixtureResources(f.root)
  await writeFile(join(resources, 'installer-browser-preflight.ps1'), 'Write-Output "Browser resource network unavailable"; exit 37\n')
  const templates = resolve(dirname(builderRequire.resolve('app-builder-lib/out/targets/nsis/NsisTarget.js')), '../../../templates/nsis')
  const archive = join(f.root, 'payload.7z'), fixtureExe = join(f.root, 'copy-cancel-fixture.exe')
  const payload = join(f.root, 'payload'); await mkdir(payload); await writeFile(join(payload, 'collision.txt'), 'new-file')
  await exec(sevenZip, ['a', '-t7z', archive, '.'], { cwd: payload, windowsHide: true })
  await exec(compiler.path, ['/V2', `/DBUILD_RESOURCES_DIR=${resources}`, `/DTEST_OUTPUT=${fixtureExe}`,
    `/DTEST_INSTALL=${install}`, `/DTEST_REGISTRY=${key}`, `/DTEST_ARCHIVE=${archive}`,
    `/DSTOCK_INCLUDE=${join(templates, 'include')}`, `/DTEST_PLUGIN_DIR=${join(plugins, 'x86-unicode')}`,
    `/DADAPTED_INSTALLER=${join(adapter.directory, 'installer.nsh')}`, join(desktop, 'test/fixtures/installer-hardening-extract.nsi')],
  { env: compiler.env, windowsHide: true, timeout: 30_000 })
  observe('compiled')
  child = spawn(fixtureExe, [], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: temporary, TMP: temporary, DSH_HOME: redirectedHome } })
  exited = once(child, 'exit')
  child.once('exit', () => observe('target-exit'))
  await once(child, 'spawn')
  observe('target-spawned')
  // Preparation and the native Cancel interaction are different phases. Keep
  // the observer's original 20s interaction budget and the enclosing 60s test
  // bound, but do not spend the interaction budget on cold preflight startup.
  observe('waiting-prepared')
  const preparationDeadline = performance.now() + 20_000
  while (!(await present(join(temporary, 'prepared.txt')))) {
    assert.equal(child.exitCode, null, 'fixture must remain alive until preparation completes')
    assert.equal(child.signalCode, null, 'fixture must not be terminated during preparation')
    assert.ok(performance.now() < preparationDeadline, 'fixture did not prepare the upgrade within 20 seconds')
    await delay(100)
  }
  assert.ok(performance.now() < preparationDeadline, 'fixture preparation must complete within 20 seconds')
  assert.equal(child.exitCode, null, 'fixture must remain alive before the native observer starts')
  assert.equal(child.signalCode, null, 'fixture must not be terminated before native observation')
  observe('prepared-before-observer')
  observe('observer-starting')
  const { stdout } = await exec('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(desktop, 'test/fixtures/installer-hardening-cancel.ps1'), '-TargetProcessId', String(child.pid), '-ExpectedExecutable', fixtureExe,
    '-LockFile', join(install, 'collision.txt'), '-TemporaryDirectory', temporary],
  { windowsHide: true, timeout: 25_000 }).catch(async error => {
    observe('observer-failed')
    console.error('native fixture observation', JSON.stringify({ ...await observation(),
      stdout: error.stdout, stderr: error.stderr, observerExit: { code: error.code, signal: error.signal, killed: error.killed } }))
    throw error
  })
  observe('observer-completed')
  const evidence = await observation()
  console.log('native fixture observation', JSON.stringify({ ...evidence, stdout }))
  assert.match(stdout, /native-copy-dialog-cancelled/u)
  const checkpoints = evidence.installerLogs.flatMap(log => Array.from(log.text.matchAll(/^timing=([a-z-]+)/gmu), match => match[1]))
  assert.deepEqual(checkpoints.slice(0, 9), [
    'upgrade-preflight-start', 'upgrade-helpers-staged', 'cleanup-start', 'cleanup-census-start',
    'cleanup-census-ready', 'upgrade-transaction-start', 'upgrade-journal-ready', 'upgrade-backup-complete',
    'upgrade-preflight-end',
  ])
  const [code] = await exited
  assert.notEqual(code, 0, 'native cancellation must report installation failure')
  assert.equal(await readFile(join(install, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'old-exe')
  assert.equal(await readFile(join(install, 'resources/app.asar'), 'utf8'), 'old-asar')
  const registration = await exec('reg.exe', ['QUERY', `HKCU\\${key}\\Uninstall`, '/v', 'DisplayVersion'], { windowsHide: true })
  assert.match(registration.stdout, /REG_SZ\s+old\s/u)
  assert.equal(await readFile(join(redirectedHome, 'session.jsonl'), 'utf8'), 'original-session')
  assert.equal(await present(join(install, 'unexpected-success.txt')), false)
})

for (const [owned, modeReset] of [[true, false], [false, false], [true, true]]) test(`real UninstallString-only registration adopts only a privately marked old directory: owned=${owned}, modeReset=${modeReset}`, { ...windowsOnly, timeout: 30_000 }, async t => {
  await assertInstallerFixtureProcessIsolation()
  const root = await mkdtemp(join(tmpdir(), 'dsh-uninstall-string-'))
  const install = join(root, "用户's old disk"), fresh = join(root, 'default-location'), exe = join(root, 'identity-fixture.exe')
  const key = `Software\\DeepSeekHarnessDesktopTests\\uninstall-string-${process.pid}-${Date.now()}`
  t.after(async () => { await exec('reg.exe', ['DELETE', `HKCU\\${key}`, '/f'], { windowsHide: true }).catch(() => {}); await rm(root, { recursive: true, force: true }) })
  await mkdir(join(install, 'resources'), { recursive: true })
  await writeFile(join(install, 'DeepSeek Harness Desktop.exe'), 'owned-or-foreign-executable')
  if (owned) await writeFile(join(install, 'resources/update-shutdown-v1'), 'dsh-desktop-update-shutdown-protocol=1\n')
  await exec('reg.exe', ['ADD', `HKCU\\${key}\\CurrentUninstall`, '/v', 'UninstallString', '/t', 'REG_SZ',
    '/d', `"${join(install, 'Uninstall DeepSeek Harness Desktop.exe')}" /currentuser`, '/f', '/reg:64'], { windowsHide: true })
  const resources = await prepareBrowserPreflightFixtureResources(root)
  await exec(compiler.path, ['/V2', `/DBUILD_RESOURCES_DIR=${resources}`, `/DTEST_OUTPUT=${exe}`,
    `/DTEST_FRESH_INSTALL=${fresh}`, `/DTEST_REGISTRY=${key}`, ...(modeReset ? ['/DTEST_MODE_RESET'] : []), join(desktop, 'test/fixtures/installer-identity-migration.nsi')],
  { env: compiler.env, windowsHide: true, timeout: 15_000 })
  await exec(exe, ['/S'], { windowsHide: true, timeout: 15_000 })
  assert.equal(await present(join(install, 'selected-install.txt')), owned, 'Only the owned old disk may be selected')
  assert.equal(await present(join(fresh, 'selected-install.txt')), !owned)
  assert.equal(await readFile(join(install, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'owned-or-foreign-executable')
})
