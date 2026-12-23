import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

import { prepareInstallerElectronPayload, sha256 } from '../scripts/installer-electron-payload.mjs'
import { resolveNsisCompiler } from '../scripts/nsis-compiler.mjs'
import { prepareBrowserPreflightFixtureResources } from './fixtures/browser-preflight-resources.mjs'
import { createInstallerLifecycleRoot } from './fixtures/installer-lifecycle-root.mjs'

const exec = promisify(execFile)
const desktop = resolve(import.meta.dirname, '..')
const transaction = join(desktop, 'build/installer-upgrade-transaction.ps1')

async function fixture(t) {
  const root = await createInstallerLifecycleRoot()
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const install = join(root, '程序的 folder')
  const temporary = join(root, 'system-temp')
  await mkdir(temporary)
  const env = { ...process.env, TEMP: temporary, TMP: temporary, LOCALAPPDATA: join(root, 'local'),
    DSH_HOME: join(root, '独立数据'), DSH_DESKTOP_USER_DATA: join(root, 'electron-data') }
  const key = `Software\\DeepSeekHarnessDesktopTests\\payload-${process.pid}-${Date.now()}`
  t.after(() => exec('reg.exe', ['DELETE', `HKCU\\${key}`, '/f'], { windowsHide: true }).catch(() => {}))
  const run = (mode, installDirectory = install, ...args) => exec('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', transaction,
    '-Mode', mode, '-InstallDirectory', installDirectory, '-InstallRegistryKey', `${key}\\Install`,
    '-UninstallRegistryKey', `${key}\\Uninstall`, ...args,
  ], { env, windowsHide: true })
  const prepare = async (bytes = 4096) => {
    const { stdout } = await run('PreparePayload', install, '-PayloadArchiveBytes', String(bytes), '-PayloadInstalledBytes', '4096')
    assert.match(stdout, /^[a-f0-9]{32}$/u)
    return join(root, `.dsh-desktop-payload-${stdout}`)
  }
  async function extract(stage) {
    const payload = join(stage, 'files')
    await mkdir(join(payload, 'resources/app.asar.unpacked/runtime-support'), { recursive: true })
    await writeFile(join(payload, 'DeepSeek Harness Desktop.exe'), 'new-program')
    await writeFile(join(payload, 'resources/app.asar'), 'new-asar')
    await writeFile(join(payload, 'resources/installer-upgrade-v3'), 'dsh-desktop-installer-upgrade=3')
    await writeFile(join(payload, 'resources/app.asar.unpacked/package.json'), '{}')
    await writeFile(join(payload, 'resources/app.asar.unpacked/runtime-support/browser-component.json'),
      await readFile(join(desktop, 'runtime-support/browser-component.json')))
    const prepared = await prepareInstallerElectronPayload(payload, { externalBrowserRuntime: true })
    try { return sha256(await readFile(join(payload, 'resources/runtime-reconstruction/manifest.json'))) }
    finally { await prepared.restore() }
  }
  return { root, install, temporary, env, key, run, prepare, extract }
}

async function promotedUpgrade(t) {
  const f = await fixture(t)
  await mkdir(join(f.install, 'resources'), { recursive: true })
  await writeFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'previous-program')
  await writeFile(join(f.install, 'resources/app.asar'), 'previous-asar')
  await mkdir(f.env.DSH_HOME)
  await writeFile(join(f.env.DSH_HOME, 'session.jsonl'), 'private-session')
  await f.run('Begin')
  const [backup] = (await readdir(f.root)).filter(name => name.startsWith('.dsh-desktop-update-old-'))
  assert.ok(backup)
  const stage = await f.prepare()
  const digest = await f.extract(stage)
  await f.run('PromotePayload', f.install, '-RuntimeManifestSHA256', digest)
  const commit = () => f.run('Commit', f.install, '-CompleteRuntimePayload', '-RuntimeManifestSHA256', digest)
  return { ...f, backup: join(f.root, backup), stage, commit }
}

// Take a real Windows sharing lock after the payload has passed staging validation.
// Release it only when the production helper sees the lock, never on a fixed timer.
async function withLockedFile(f, target, action) {
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $file = [IO.File]::Open($env:TEST_LOCK_TARGET, 'Open', 'Read', 'None')
    try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() }
    finally { $file.Dispose() }
  `], { env: { ...f.env, TEST_LOCK_TARGET: target }, windowsHide: true })
  const exited = once(holder, 'exit')
  try {
    const [ready] = await Promise.race([
      once(holder.stdout, 'data'), exited.then(() => { throw new Error('Cannot acquire test file lock') }),
    ])
    assert.match(ready.toString(), /locked/u)
    let released = false
    const release = () => {
      if (!released) holder.stdin.end('release\n')
      released = true
    }
    return await action(release)
  } finally {
    if (!holder.stdin.writableEnded) holder.stdin.end()
    await exited
  }
}

async function releaseOnRetry(run, release, mode) {
  let observed = ''
  run.child.stdout.on('data', chunk => {
    observed += chunk.toString()
    if (observed.includes('upgrade-transaction-lock-retry mode=' + mode)) release()
  })
  const { stdout } = await run
  assert.ok(stdout.includes('upgrade-transaction-lock-retry mode=' + mode))
  return stdout
}

test('commit retries a transient executable lock and validates the promoted application', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async t => {
  const f = await promotedUpgrade(t)
  const exe = join(f.install, 'DeepSeek Harness Desktop.exe')
  const output = await withLockedFile(f, exe, release => releaseOnRetry(f.commit(), release, 'Commit'))
  assert.match(output, /runtime-complete-payload-validated/u)
  assert.match(output, /upgrade-transaction-backup-queued/u)
  assert.equal(await readFile(exe, 'utf8'), 'new-program')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'new-asar')
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'private-session')
})

test('commit and rollback recover from a lock that outlasts validation without deleting the backup', {
  skip: process.platform !== 'win32', timeout: 45_000,
}, async t => {
  const f = await promotedUpgrade(t)
  const exe = join(f.install, 'DeepSeek Harness Desktop.exe')
  await withLockedFile(f, exe, async release => {
    await assert.rejects(f.commit(), { code: 1 })
    assert.equal(await readFile(join(f.backup, 'resources/app.asar'), 'utf8'), 'previous-asar')
    const output = await releaseOnRetry(f.run('Rollback'), release, 'Rollback')
    assert.match(output, /upgrade-transaction-rolled-back/u)
  })
  assert.equal(await readFile(exe, 'utf8'), 'previous-program')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'previous-asar')
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'private-session')
  await assert.rejects(access(f.stage), { code: 'ENOENT' })
  assert.match((await f.run('Rollback')).stdout, /upgrade-transaction-not-required/u)
})

test('a persistent lock keeps recovery retryable after both installer steps fail', {
  skip: process.platform !== 'win32', timeout: 45_000,
}, async t => {
  const f = await promotedUpgrade(t)
  const exe = join(f.install, 'DeepSeek Harness Desktop.exe')
  await withLockedFile(f, exe, async () => {
    for (const mode of ['Commit', 'Rollback']) {
      await assert.rejects(mode === 'Commit' ? f.commit() : f.run('Rollback'), error => {
        assert.equal(error.code, 1)
        assert.ok(error.stdout.includes('upgrade-transaction-lock-timeout mode=' + mode + ' win32=32'))
        return true
      })
    }
    assert.equal(await readFile(join(f.backup, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'previous-program')
    assert.equal(await readFile(join(f.backup, 'resources/app.asar'), 'utf8'), 'previous-asar')
    const journal = (await readdir(f.temporary)).find(name => name.startsWith('dsh-desktop-installer-active-'))
    assert.equal(JSON.parse(await readFile(join(f.temporary, journal, 'transaction.json'), 'utf8')).state, 'prepared')
  })
  await f.run('ValidatePayload', f.install, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
  assert.equal(await readFile(exe, 'utf8'), 'previous-program')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'previous-asar')
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'private-session')
  await assert.rejects(access(f.stage), { code: 'ENOENT' })
})

test('rollback resumes a partially reversed 8.0.2 upgrade while the runtime manifest is in use', {
  skip: process.platform !== 'win32', timeout: 45_000,
}, async t => {
  const f = await promotedUpgrade(t)
  const exe = 'DeepSeek Harness Desktop.exe'
  const manifest = join(f.install, 'resources/runtime-reconstruction/manifest.json')
  await withLockedFile(f, manifest, async release => {
    await assert.rejects(f.commit(), error => {
      assert.equal(error.code, 1)
      assert.match(error.stdout, /upgrade-transaction-lock-timeout mode=Commit win32=32/u)
      return true
    })
    // The original 8.0.2 helper moved the executable before Windows rejected
    // the resources directory rename. Keep its unmodified recovery journal.
    await mkdir(join(f.stage, 'files'))
    await rename(join(f.install, exe), join(f.stage, 'files', exe))
    const preflight = f.run('ValidatePayload', f.install, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
    const output = await releaseOnRetry(preflight, release, 'Rollback')
    assert.match(output, /upgrade-transaction-rolled-back/u)
  })
  assert.equal(await readFile(join(f.install, exe), 'utf8'), 'previous-program')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'previous-asar')
  await assert.rejects(access(f.stage), { code: 'ENOENT' })
})

test('a corrupt promoted file is never retried as a lock and rollback survives a locked resource', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async t => {
  const f = await promotedUpgrade(t)
  const archive = join(f.install, 'resources/app.asar')
  await writeFile(archive, 'bad-asar')
  await assert.rejects(f.commit(), error => {
    assert.match(error.stderr, /file integrity mismatch/u)
    assert.doesNotMatch(error.stdout, /lock-retry|lock-timeout/u)
    return true
  })
  await withLockedFile(f, archive, release => releaseOnRetry(f.run('Rollback'), release, 'Rollback'))
  assert.equal(await readFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'previous-program')
  assert.equal(await readFile(archive, 'utf8'), 'previous-asar')
})

test('a fresh target uses a sibling stage, promotes by rename and rolls back without touching data', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(f.env.DSH_HOME)
  await writeFile(join(f.env.DSH_HOME, 'session.jsonl'), 'keep')
  await f.run('Begin')
  await mkdir(f.install)
  const stage = await f.prepare()
  assert.deepEqual((await readdir(f.temporary)).filter(name => name.startsWith('.dsh-desktop-payload-')), [])
  const digest = await f.extract(stage)
  const { stdout } = await f.run('PromotePayload', f.install, '-RuntimeManifestSHA256', digest)
  assert.match(stdout, /payload-promoted mode=directory/u)
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'new-asar')
  await assert.rejects(access(join(stage, 'files')), { code: 'ENOENT' })
  await f.run('Rollback')
  await assert.rejects(access(f.install), { code: 'ENOENT' })
  await assert.rejects(access(stage), { code: 'ENOENT' })
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'keep')
})

async function compileTargetInstaller(f, input, digest, lockCommit = false) {
  const require = createRequire(import.meta.url)
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
  const pluginPath = await builderRequire('app-builder-lib/out/toolsets/windows.js').getNsisPluginsPath()
  const sevenZip = await builderRequire('app-builder-lib/out/toolsets/7zip.js').getPath7za()
  const nsis = await resolveNsisCompiler()
  const resources = await prepareBrowserPreflightFixtureResources(f.root)
  const archive = join(f.root, 'payload.7z')
  await exec(sevenZip, ['a', archive, '*'], { cwd: join(input, 'files'), windowsHide: true })
  const uninstaller = join(f.root, 'uninstaller-carrier.exe')
  await writeFile(uninstaller, 'host-provided uninstaller fixture')
  const output = join(f.root, 'installer-fixture.exe')
  await exec(nsis.path, ['/WX', '/V2', `/DBUILD_RESOURCES_DIR=${resources}`,
    `/DTEST_OUTPUT=${output}`, `/DTEST_INSTALL=${f.install}`, `/DTEST_REGISTRY=${f.key}`,
    `/DTEST_PLUGIN_DIR=${join(pluginPath, 'x86-unicode')}`, `/DAPP_64=${archive}`,
    '/DUNINSTALL_FILENAME=Uninstall DeepSeek Harness Desktop.exe', `/DUNINSTALLER_OUT_FILE=${uninstaller}`,
    `/DDSH_RUNTIME_MANIFEST_SHA256=${digest}`, '/DDSH_RUNTIME_FULL_PAYLOAD=1',
    ...(lockCommit ? ['/DTEST_HOLD_COMMIT_LOCK=1'] : []),
    '/DDSH_RUNTIME_EXTERNAL_BROWSER_PAYLOAD=1', '/DDSH_TARGET_PAYLOAD_STAGE=1',
    `/DDSH_TARGET_PAYLOAD_EXTRACTOR=${sevenZip}`,
    `/DDSH_TARGET_PAYLOAD_EXTRACTOR_LICENSES=${dirname(dirname(sevenZip))}`,
    '/DAPP_INSTALLER_STORE_FILE=fixture-updater\\installer.exe',
    '/DDSH_TARGET_ARCHIVE_BYTES=4096', '/DDSH_TARGET_INSTALLED_BYTES=4096',
    join(desktop, 'test/fixtures/installer-external-runtime.nsi'),
  ], { env: nsis.env, windowsHide: true })
  const install = () => exec(output, ['/S'], { env: f.env, windowsHide: true, timeout: 30000 })
  const readDiagnostic = async () => {
    const log = (await readdir(f.temporary)).find(name => /^dsh-desktop-install-.*\.log$/u.test(name))
    return log ? readFile(join(f.temporary, log), 'utf16le') : ''
  }
  return { archive, output, install, readDiagnostic }
}

test('native NSIS logs both blocked phases and the next preflight restores the previous installation', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const f = await fixture(t)
  const input = join(f.root, 'archive-input')
  const digest = await f.extract(input)
  const { install, readDiagnostic } = await compileTargetInstaller(f, input, digest, true)
  await mkdir(join(f.install, 'resources'), { recursive: true })
  await writeFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'old-program')
  await writeFile(join(f.install, 'resources/app.asar'), 'old-archive')
  await mkdir(f.env.DSH_HOME)
  await writeFile(join(f.env.DSH_HOME, 'session.jsonl'), 'private-session')
  const previous = `HKCU\\${f.key}\\Uninstall`
  await exec('reg.exe', ['ADD', previous, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', '8.0.1', '/f'], { windowsHide: true })
  await f.run('Begin')
  await assert.rejects(install(), { code: 2 })
  const log = await readDiagnostic()
  assert.match(log, /stage=commit code=1[\s\S]*upgrade-transaction-lock-timeout mode=Commit win32=32/u)
  assert.match(log, /stage=commit-rollback code=1[\s\S]*upgrade-transaction-lock-timeout mode=Rollback win32=32/u)
  assert.match(log, /stage=failure-rollback code=1/u)
  assert.doesNotMatch(log, /stage=completed|installer-cache code=0/u)
  const [backup] = (await readdir(f.root)).filter(name => name.startsWith('.dsh-desktop-update-old-'))
  assert.equal(await readFile(join(f.root, backup, 'resources/app.asar'), 'utf8'), 'old-archive')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'new-asar')
  await f.run('ValidatePayload', f.install, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
  assert.equal(await readFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'old-program')
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'old-archive')
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'private-session')
  const registration = await exec('reg.exe', ['QUERY', previous, '/v', 'DisplayVersion'], { windowsHide: true })
  assert.match(registration.stdout, /REG_SZ\s+8\.0\.1/u)
  assert.deepEqual((await readdir(f.root)).filter(name => /^\.dsh-desktop-/u.test(name)), [])
})

test('native NSIS releases and expands the archive beside the selected directory, then commits or rolls back', {
  skip: process.platform !== 'win32', timeout: 60000,
}, async t => {
  for (const corrupt of [false, true]) await t.test(corrupt ? 'preserves old app after incomplete extraction' : 'promotes a new install', async t => {
    const f = await fixture(t)
    const input = join(f.root, 'archive-input')
    const digest = await f.extract(input)
    const deepResource = join('resources/app.asar.unpacked/node_modules/@deepseek-ai',
      'dsh-plugin-manager/node_modules/yaml/dist', 'nested-toolchain-support'.repeat(3),
      'resolve-flow-collection-with-nested-data'.repeat(2) + '.js')
    assert.ok(join(f.install, deepResource).length > 260)
    const payloadFile = join(input, 'files', deepResource)
    await mkdir(resolve(payloadFile, '..'), { recursive: true })
    await writeFile(payloadFile, 'nested runtime code')
    if (corrupt) {
      await mkdir(join(f.install, 'resources'), { recursive: true })
      await writeFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'old-exe')
      await writeFile(join(f.install, 'resources', 'app.asar'), 'old-asar')
      await rm(join(input, 'files/resources/app.asar.unpacked/package.json'))
    }
    const { archive, output, install, readDiagnostic } = await compileTargetInstaller(f, input, digest)
    await f.run('Begin')
    try {
      if (corrupt) await assert.rejects(install(), { code: 2 })
      else await install()
    } catch (error) {
      t.diagnostic(await readDiagnostic())
      throw error
    }
    const diagnostic = await readDiagnostic()
    const baseCache = f.install + '.dsh-desktop-updates'
    const cachedInstaller = join(baseCache, 'fixture-updater', 'installer.exe')
    assert.ok(diagnostic.includes(`${f.root}\\.dsh-desktop-payload-`))
    assert.match(diagnostic, /timing=archive-decompressed tick_ms=\d+/u)
    assert.match(diagnostic, /timing=payload-promote-end tick_ms=\d+/u)
    assert.doesNotMatch(diagnostic, /timing=payload-copy-start/u)
    t.diagnostic(JSON.stringify({
      archiveBytes: (await stat(archive)).size,
      targetPath: f.install,
      staging: diagnostic.match(/stage=payload-staging code=0\r?\n([^\r\n]+)/u)?.[1],
      promoted: !corrupt,
    }))
    if (corrupt) {
      assert.match(diagnostic, /stage=failure-rollback code=0/u)
      assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'old-asar')
      await assert.rejects(access(cachedInstaller), { code: 'ENOENT' })
    } else {
      assert.match(diagnostic, /payload-promoted mode=directory/u)
      assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'new-asar')
      assert.equal(await readFile(join(f.install, deepResource), 'utf8'), 'nested runtime code')
      assert.match(await readFile(join(f.install, 'resources/installer-archive-extractor/COPYING'), 'utf8'), /GNU LESSER GENERAL PUBLIC LICENSE/u)
      assert.equal(await readFile(join(f.install, 'Uninstall DeepSeek Harness Desktop.exe'), 'utf8'), 'host-provided uninstaller fixture')
      assert.equal(await readFile(join(f.install, 'completed.txt'), 'utf8'), 'committed')
      assert.deepEqual(await readFile(cachedInstaller), await readFile(output))
      assert.match(diagnostic, /installer-cache code=0 elapsed_ms=\d+ destination=target-volume/u)
    }
    const staged = () => readdir(f.root).then(names => names.filter(name => name.startsWith('.dsh-desktop-payload-')))
    for (let retries = 0; retries < 20 && (await staged()).length; retries += 1) await delay(150)
    assert.deepEqual(await staged(), [])
  })
})

test('installer cache accepts only the fixed updater relative shape and rejects a linked sibling', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const setup = join(f.root, 'setup.exe')
  const cacheBase = f.install + '.dsh-desktop-updates'
  const unrelated = join(f.root, 'unrelated')
  const stage = await f.extract(f.root)
  await rename(join(f.root, 'files'), f.install)
  await writeFile(setup, 'fixture setup')
  await mkdir(unrelated)
  const save = storePath => f.run('Commit', f.install, '-CompleteRuntimePayload', '-RuntimeManifestSHA256', stage,
    '-InstallerExecutable', setup, '-InstallerStoreFile', storePath)
  const invalid = await save('..\\installer.exe')
  assert.match(invalid.stdout, /installer-cache code=1 elapsed_ms=\d+ .*invalid installer cache relative path/u)
  await symlink(unrelated, cacheBase, 'junction')
  const linked = await save('fixture-updater\\installer.exe')
  assert.match(linked.stdout, /installer-cache code=1 elapsed_ms=\d+ .*payload path contains a link/u)
  assert.deepEqual(await readdir(unrelated), [])
})

test('rollback of a renamed directory preserves unrelated files created after promotion', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await f.run('Begin')
  const stage = await f.prepare()
  const digest = await f.extract(stage)
  await f.run('PromotePayload', f.install, '-RuntimeManifestSHA256', digest)
  await writeFile(join(f.install, 'keep.txt'), 'concurrent file')
  await f.run('Rollback')
  assert.deepEqual(await readdir(f.install), ['keep.txt'])
  assert.equal(await readFile(join(f.install, 'keep.txt'), 'utf8'), 'concurrent file')
})

test('capacity preflight accepts a missing Unicode parent without creating it and rejects a saved Home', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const validate = (directory) => f.run('ValidatePayload', directory, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
  const newParent = join(f.root, '新 父目录')
  await validate(join(newParent, '程序'))
  await assert.rejects(access(newParent), { code: 'ENOENT' })
  delete f.env.DSH_HOME
  await mkdir(f.env.DSH_DESKTOP_USER_DATA)
  await writeFile(join(f.env.DSH_DESKTOP_USER_DATA, 'desktop-data-location.json'), JSON.stringify({
    schemaVersion: 1, owner: 'deepseek-harness-community-desktop', home: f.install,
  }))
  await assert.rejects(validate(f.install), /overlaps a configured data directory/u)
})

test('capacity preflight accepts a redirected userData directory and an independent Home junction', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const actualUserData = join(f.root, 'physical-user-data')
  const actualHome = join(f.root, 'physical-home')
  const linkedHome = f.env.DSH_HOME
  delete f.env.DSH_HOME
  await mkdir(actualUserData)
  await mkdir(actualHome)
  await symlink(actualUserData, f.env.DSH_DESKTOP_USER_DATA, 'junction')
  await symlink(actualHome, linkedHome, 'junction')
  const location = JSON.stringify({ schemaVersion: 1, owner: 'deepseek-harness-community-desktop', home: linkedHome })
  await writeFile(join(actualUserData, 'desktop-data-location.json'), location)
  await f.run('ValidatePayload', f.install, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
  assert.equal(await readFile(join(actualUserData, 'desktop-data-location.json'), 'utf8'), location)
})

test('a redirected Home cannot overlap an existing program directory from registry', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const oldHome = join(f.install, 'local-data')
  await mkdir(join(f.install, 'resources'), { recursive: true })
  await mkdir(oldHome)
  await writeFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'old-exe')
  await writeFile(join(f.install, 'resources/app.asar'), 'old-asar')
  await writeFile(join(oldHome, 'session.jsonl'), 'original-session')
  await symlink(oldHome, f.env.DSH_HOME, 'junction')
  await exec('reg.exe', ['ADD', `HKCU\\${f.key}\\Install`, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', f.install, '/f'], { windowsHide: true })
  await assert.rejects(f.run('Begin', join(f.root, 'different-program-location')), error =>
    /overlaps a configured data directory/u.test(error.stdout + error.stderr))
  assert.equal(await readFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'utf8'), 'old-exe')
  assert.equal(await readFile(join(f.env.DSH_HOME, 'session.jsonl'), 'utf8'), 'original-session')
})

test('retry preflight recovers an interrupted upgrade and removes partial payload files before checking space', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(join(f.install, 'resources'), { recursive: true })
  await writeFile(join(f.install, 'DeepSeek Harness Desktop.exe'), 'old-exe')
  await writeFile(join(f.install, 'resources/app.asar'), 'old-asar')
  await f.run('Begin')
  const stage = await f.prepare()
  await writeFile(join(stage, 'application.7z'), 'staged archive')
  await writeFile(join(stage, 'files', 'partial.txt'), 'partial payload')
  await f.run('ValidatePayload', f.install, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096')
  await assert.rejects(access(stage), { code: 'ENOENT' })
  assert.equal(await readFile(join(f.install, 'resources/app.asar'), 'utf8'), 'old-asar')
})

test('an unrelated destination merges by top-level rename without overwriting its files', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(f.install)
  await writeFile(join(f.install, '用户资料.txt'), 'unrelated')
  await f.run('Begin')
  const stage = await f.prepare()
  const digest = await f.extract(stage)
  const { stdout } = await f.run('PromotePayload', f.install, '-RuntimeManifestSHA256', digest)
  assert.match(stdout, /payload-promoted mode=entries/u)
  assert.equal(await readFile(join(f.install, '用户资料.txt'), 'utf8'), 'unrelated')
  await f.run('Rollback')
  assert.deepEqual(await readdir(f.install), ['用户资料.txt'])
  await assert.rejects(access(stage), { code: 'ENOENT' })
})

test('a conflicting file, a linked selected directory and insufficient space stop before application replacement', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await mkdir(f.install)
  await mkdir(join(f.install, 'resources'))
  await writeFile(join(f.install, 'resources', 'unrelated.txt'), 'unrelated')
  await f.run('Begin')
  await assert.rejects(f.prepare(Number.MAX_SAFE_INTEGER), /target volume requires/u)
  const stage = await f.prepare()
  const digest = await f.extract(stage)
  await assert.rejects(f.run('PromotePayload', f.install, '-RuntimeManifestSHA256', digest), /payload target already contains/u)
  await f.run('Rollback')
  assert.equal(await readFile(join(f.install, 'resources', 'unrelated.txt'), 'utf8'), 'unrelated')
  await assert.rejects(access(stage), { code: 'ENOENT' })

  const link = join(f.root, '安装链接')
  await symlink(f.install, link, 'junction')
  await assert.rejects(f.run('PreparePayload', link, '-PayloadArchiveBytes', '4096', '-PayloadInstalledBytes', '4096'), /payload path contains a link/u)
})
