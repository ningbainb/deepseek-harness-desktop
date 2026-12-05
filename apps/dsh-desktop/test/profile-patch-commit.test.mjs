import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import test from 'node:test'
import { parse } from 'yaml'
import { runOrderedFileTransaction, withFileLock } from '../src/atomic-write-adapter.mjs'
import { HOME_PATCH_PUBLICATION_FILENAME } from '../src/desktop-profile-patch-contract.mjs'
import { applyQqBotProfileEnabled, readQqBotPatchEnabled } from '../src/extensions/qqbot-profile-patch.mjs'
import { createDesktopStartupMigrations } from '../src/desktop-startup-migrations.mjs'
import { DesktopV53Migration } from '../src/desktop-v42-migration.mjs'
import { ensureDesktopProfile, isDesktopProfileWriteConflict, SKIN_PATCH_END, SKIN_PATCH_START } from '../src/profile.mjs'
import { WebProfileMigrationService } from '../src/profile-migration.mjs'
import { resumeDesktopPatchPublication, withDesktopProfilePatchWriter } from '../src/profile-patch-commit.mjs'

async function activateRuntimeSkin(home, interrupt = '', profile = 'desktop', retryExitedLocks = '') {
  const runtime = import.meta.resolve('@ningbainb/dsh-desktop-compat')
  const execute = promisify(execFile)
  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      import { join } from 'node:path'
      import { setTimeout as delay } from 'node:timers/promises'
      const [runtime, home, interrupt, profile, retryExitedLocks, journalName] = process.argv.slice(1)
      const active = join(home, 'skin-center-active.json')
      const patch = join(home, 'profiles', profile, 'cordis.patch.yml')
      const journal = join(home, journalName)
      if (interrupt) {
        const write = fs.writeFileSync
        fs.writeFileSync = (target, contents, ...options) => {
          if (interrupt === 'before-lock-record' && String(contents) === String(process.pid) + '\\n') process.exit(73)
          return write(target, contents, ...options)
        }
        const rename = fs.renameSync
        fs.renameSync = (from, to) => {
          if ((to === journal && interrupt === 'before-journal') || (to === patch && interrupt === 'before-profile')
            || (to === active && interrupt === 'before-v2')) process.exit(73)
          const result = rename(from, to)
          if (to === active && interrupt === 'after-v2') process.exit(73)
          return result
        }
        syncBuiltinESMExports()
      }
      const { DesktopSkinStateStore } = await import(runtime)
      const store = new DesktopSkinStateStore(home, profile)
      const entries = [{ options: { name: 'dsh-solarized', id: 'solarized' } }]
      const activate = () => {
        try {
          store.activateBundleTheme('dsh-solarized', ['dsh-solarized'], entries)
          return 'activated'
        } catch (error) {
          if (error.code === 'FILE_LOCK_TIMEOUT') return error.code
          if (error.message === 'desktopSkinState: Desktop Profile publication requires recovery') return 'pending publication'
          throw error
        }
      }
      const first = activate()
      console.log(first)
      if (retryExitedLocks && first === 'FILE_LOCK_TIMEOUT') {
        const locks = [join(home, 'profiles', profile, 'package.json'), join(home, 'cordis.patch.yml'), patch].map(path => path + '.lock')
        const deadline = Date.now() + 3_000
        while (locks.some(path => fs.existsSync(path))) {
          if (Date.now() >= deadline) throw new Error('Runtime did not clear the exited Profile locks')
          await delay(20)
        }
        let result = activate()
        while (result === 'FILE_LOCK_TIMEOUT' && Date.now() < deadline) {
          await delay(20)
          result = activate()
        }
        console.log(result)
      }
  `, runtime, home, interrupt, profile, retryExitedLocks, HOME_PATCH_PUBLICATION_FILENAME], { timeout: 12_000, windowsHide: true }).catch(error => {
    if (interrupt && error.code === 73) return { stdout: 'interrupted' }
    throw error
  })
  return stdout.trim()
}

test('the Runtime skin compatibility service respects a Desktop Profile transaction across processes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-market-skin-profile-lock-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profiles', 'desktop')
  const patch = join(profile, 'cordis.patch.yml')
  await fs.mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'dsh-solarized': '1.0.0' } }))
  const original = '- id: another-plugin\n  disabled: true\n'
  const updated = '- id: another-plugin\n  disabled: false\n'
  await writeFile(patch, original)
  await withDesktopProfilePatchWriter(home, profile, async () => {
    assert.equal(await activateRuntimeSkin(home), 'FILE_LOCK_TIMEOUT')
    for (const path of [join(profile, 'package.json'), join(home, 'cordis.patch.yml'), patch]) {
      assert.equal(await readFile(path + '.lock', 'utf8'), String(process.pid) + '\n')
    }
    assert.equal(await readFile(patch, 'utf8'), original)
    await writeFile(patch, updated)
  })
  assert.equal(await activateRuntimeSkin(home), 'activated')
  const rows = parse(await readFile(patch, 'utf8'))
  assert.deepEqual(rows, [
    { id: 'another-plugin', disabled: false },
    { id: 'solarized', disabled: false },
  ])
  assert.deepEqual((await fs.readdir(profile)).sort(), ['cordis.patch.yml', 'package.json'])
  assert.deepEqual(JSON.parse(await readFile(join(home, 'skin-center-active.json'), 'utf8')), { active: null, initialized: true })
})


for (const scenario of [
  { name: 'before Profile commit', stop: 'before-profile', restore: true },
  { name: 'before V2 commit', stop: 'before-v2', restore: true },
  { name: 'with a previously empty patch', stop: 'before-v2', restore: true, empty: true },
  { name: 'before both can finish, then V2 is edited', stop: 'before-v2', restore: true, editV2: 'miku' },
  { name: 'with a newly created Profile patch', stop: 'before-v2', restore: true, absent: true },
  { name: 'after V2 commit', stop: 'after-v2', restore: false },
  { name: 'after V2 commit followed by a background edit', stop: 'after-v2', restore: false, editV2: null },
  { name: 'with a newer Profile patch', stop: 'before-v2', editProfile: true, conflict: true },
  { name: 'after V2 commit followed by a Profile edit', stop: 'after-v2', editProfile: true },
  { name: 'after V2 commit followed by a corrupt V2 edit', stop: 'after-v2', corruptV2: true, conflict: true },
  { name: 'while V2 changes during rollback staging', stop: 'before-v2', v2DuringRecovery: true },
]) {
  test('startup recovers interrupted market activation ' + scenario.name, async t => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-market-skin-crash-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const profile = join(home, 'profiles', 'desktop')
    const patch = join(profile, 'cordis.patch.yml')
    const active = join(home, 'skin-center-active.json')
    const journal = join(home, HOME_PATCH_PUBLICATION_FILENAME)
    const previousPatch = scenario.empty ? Buffer.alloc(0) : Buffer.from('# 已有设置\r\n- id: another-plugin\r\n  disabled: true\r\n')
    const previousV2 = { active: 'blue-fantasy', initialized: true, background: { blur: 7 } }
    await fs.mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'dsh-solarized': '1.0.0' } }))
    if (!scenario.absent) await writeFile(patch, previousPatch)
    await writeFile(active, JSON.stringify(previousV2))

    assert.equal(await activateRuntimeSkin(home, scenario.stop), 'interrupted')
    const activated = await readFile(patch)
    if (scenario.stop === 'before-profile') assert.deepEqual(activated, previousPatch)
    else assert.match(activated.toString('utf8'), /id: solarized/u)
    const v2AtExit = JSON.parse(await readFile(active))
    assert.deepEqual(v2AtExit, scenario.stop === 'after-v2' ? { ...previousV2, active: null } : previousV2)
    if ('editV2' in scenario) await writeFile(active, JSON.stringify({ ...previousV2, active: scenario.editV2, background: { blur: 3 } }))
    if (scenario.editProfile) await writeFile(patch, '- id: edited-after-exit\n')
    if (scenario.corruptV2) await writeFile(active, '{not-json')
    let v2BeforeRecovery = await readFile(active)
    const patchBeforeRecovery = await readFile(patch)

    if (scenario.v2DuringRecovery) {
      const originalRead = fs.readFile
      const newV2 = Buffer.from(JSON.stringify({ ...previousV2, active: null }))
      let v2Reads = 0
      const reader = t.mock.method(fs, 'readFile', async (path, ...args) => {
        if (path === active && ++v2Reads === 2) await writeFile(active, newV2)
        return originalRead(path, ...args)
      })
      syncBuiltinESMExports()
      try {
        await assert.rejects(resumeDesktopPatchPublication(home), isDesktopProfileWriteConflict)
      } finally {
        reader.mock.restore()
        syncBuiltinESMExports()
      }
      assert.deepEqual(await readFile(patch), activated)
      v2BeforeRecovery = newV2
    }
    if (scenario.conflict) {
      await assert.rejects(resumeDesktopPatchPublication(home), isDesktopProfileWriteConflict)
      assert.deepEqual(await readFile(patch), patchBeforeRecovery)
      assert.ok((await fs.lstat(journal)).isFile())
    } else {
      assert.equal(await resumeDesktopPatchPublication(home), scenario.stop !== 'before-profile')
      if (scenario.absent) await assert.rejects(readFile(patch), { code: 'ENOENT' })
      else assert.deepEqual(await readFile(patch), scenario.restore ? previousPatch : patchBeforeRecovery)
      await assert.rejects(fs.lstat(journal), { code: 'ENOENT' })
      assert.equal(await resumeDesktopPatchPublication(home), false)
    }
    assert.deepEqual(await readFile(active), v2BeforeRecovery)
  })
}


for (const preserveLiveLock of [false, true]) {
  test('starting another Profile recovers a market publication ' + (preserveLiveLock ? 'while preserving a live manifest lock' : 'and its exited manifest lock'), { timeout: 15_000 }, async t => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-market-profile-lock-'))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    const previousProfile = 'secondary'
    const dir = join(dshHome, 'profiles', previousProfile)
    const patch = join(dir, 'cordis.patch.yml')
    const manifest = join(dir, 'package.json')
    const manifestLock = manifest + '.lock'
    const journal = join(dshHome, HOME_PATCH_PUBLICATION_FILENAME)
    const priorPatch = '- id: saved-plugin\n  disabled: true\n'
    const priorManifest = JSON.stringify({ dependencies: { 'dsh-solarized': '1.0.0' } })
    const priorV2 = JSON.stringify({ active: 'blue-fantasy', initialized: true })
    await fs.mkdir(dir, { recursive: true })
    await writeFile(patch, priorPatch)
    await writeFile(manifest, priorManifest)
    await writeFile(join(dshHome, 'skin-center-active.json'), priorV2)

    assert.equal(await activateRuntimeSkin(dshHome, 'before-v2', previousProfile), 'interrupted')
    const staleLock = await readFile(manifestLock, 'utf8')
    assert.match(staleLock, /^\d+\n$/u)
    assert.notEqual(staleLock, String(process.pid) + '\n')

    const start = async () => {
      await ensureDesktopProfile({ dshHome, profileName: 'desktop', packageRoots: new Map() })
      assert.equal(await readFile(patch, 'utf8'), priorPatch)
      assert.equal(await readFile(manifest, 'utf8'), priorManifest)
      assert.equal(await readFile(join(dshHome, 'skin-center-active.json'), 'utf8'), priorV2)
      for (const path of [journal, patch + '.lock', join(dshHome, 'cordis.patch.yml.lock')]) {
        await assert.rejects(readFile(path), { code: 'ENOENT' })
      }
    }

    if (preserveLiveLock) {
      await runOrderedFileTransaction(manifest, async () => {
        await start()
        assert.equal(await readFile(manifestLock, 'utf8'), String(process.pid) + '\n')
        assert.equal(await activateRuntimeSkin(dshHome, '', previousProfile), 'FILE_LOCK_TIMEOUT')
      })
    } else {
      await start()
    }
    assert.equal(await activateRuntimeSkin(dshHome, '', previousProfile), 'activated')
    await assert.rejects(readFile(manifestLock), { code: 'ENOENT' })
    assert.match(await readFile(patch, 'utf8'), /id: solarized/u)
  })
}



test('interrupting a market writer before its PID write leaves no published lock', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-market-lock-pid-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profiles', 'desktop')
  const manifest = join(profile, 'package.json')
  const patch = join(profile, 'cordis.patch.yml')
  await fs.mkdir(profile, { recursive: true })
  await writeFile(manifest, JSON.stringify({ dependencies: { 'dsh-solarized': '1.0.0' } }))
  const original = '- id: saved-plugin\n  disabled: true\n'
  await writeFile(patch, original)

  assert.equal(await activateRuntimeSkin(home, 'before-lock-record'), 'interrupted')
  assert.equal(await readFile(patch, 'utf8'), original)
  for (const path of [manifest, join(home, 'cordis.patch.yml'), patch]) {
    await assert.rejects(readFile(path + '.lock'), { code: 'ENOENT' })
  }
  assert.equal(await activateRuntimeSkin(home), 'activated')
})

test('a Runtime retry clears exited market locks before any Home publication record exists', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-market-lock-before-journal-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = 'secondary'
  const dir = join(home, 'profiles', profile)
  const patch = join(dir, 'cordis.patch.yml')
  const active = join(home, 'skin-center-active.json')
  const manifest = join(dir, 'package.json')
  const journal = join(home, HOME_PATCH_PUBLICATION_FILENAME)
  const priorProfile = '- id: saved-plugin\n  disabled: true\n'
  const priorActive = JSON.stringify({ active: 'blue-fantasy', initialized: true, background: { blur: 7 } })
  await fs.mkdir(dir, { recursive: true })
  await writeFile(patch, priorProfile)
  await writeFile(active, priorActive)
  await writeFile(manifest, JSON.stringify({ dependencies: { 'dsh-solarized': '1.0.0' } }))

  assert.equal(await activateRuntimeSkin(home, 'before-journal', profile), 'interrupted')
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
  assert.equal(await readFile(patch, 'utf8'), priorProfile)
  assert.equal(await readFile(active, 'utf8'), priorActive)
  const locks = [manifest, join(home, 'cordis.patch.yml'), patch].map(path => path + '.lock')
  const holders = await Promise.all(locks.map(path => readFile(path, 'utf8')))
  assert.match(holders[0], /^\d+\n$/u)
  assert.ok(holders.every(pid => pid === holders[0]))
  assert.notEqual(holders[0], String(process.pid) + '\n')

  assert.deepEqual((await activateRuntimeSkin(home, '', profile, 'retry')).split(/\r?\n/u), ['FILE_LOCK_TIMEOUT', 'activated'])
  for (const path of [...locks, journal]) await assert.rejects(readFile(path), { code: 'ENOENT' })
  assert.match(await readFile(patch, 'utf8'), /id: solarized/u)
  assert.deepEqual(JSON.parse(await readFile(active, 'utf8')), { active: null, initialized: true, background: { blur: 7 } })
})

test('a Profile mutation receives its rollback handle despite errors releasing all three locks', async t => {
  const fixture = await migrationFixture(t)
  const dshHome = fixture.options.dshHome
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const locks = [fixture.profilePath + '.lock', fixture.homePath + '.lock', join(profileDir, 'package.json.lock')]
  const attemptedReleases = []
  const reportedCleanupErrors = t.mock.method(process, 'emitWarning', () => {})
  const cleanupFailure = Object.assign(new Error('fixture unlock failure'), { code: 'EACCES' })
  const remove = fs.rm
  const cleanup = t.mock.method(fs, 'rm', async (path, options) => {
    await remove(path, options)
    if (!locks.includes(path)) return
    attemptedReleases.push(path)
    throw cleanupFailure
  })
  syncBuiltinESMExports()
  const transaction = { rollback: () => writeFile(fixture.profilePath, fixture.profileBefore) }
  let receipt
  try {
    receipt = await withDesktopProfilePatchWriter(dshHome, profileDir, async () => {
      await writeFile(fixture.profilePath, fixture.profileBefore + '# published\n')
      return transaction
    })
  } finally {
    cleanup.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(receipt, transaction)
  assert.deepEqual(attemptedReleases, locks)
  assert.deepEqual(reportedCleanupErrors.mock.calls.map(call => call.arguments[1].code), Array(3).fill('DSH_PROFILE_LOCK_CLEANUP'))
  assert.match(await readFile(fixture.profilePath, 'utf8'), /# published/u)
  await receipt.rollback()
  assert.equal(await readFile(fixture.profilePath, 'utf8'), fixture.profileBefore)
})

test('direct builtins startup cannot resume a version rollback over a conflicted patch publication', async t => {
  const fixture = await migrationFixture(t)
  const { dshHome } = fixture.options
  const marker = await new DesktopV53Migration({ dshHome }).prepare()
  const rollbackPath = join(dshHome, 'community', 'migrations', 'startup-rollback.json')
  const rollback = JSON.stringify({ version: 1, markers: [marker] })
  await writeFile(rollbackPath, rollback)
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  const edit = fixture.homeBefore + '- id: newer-home-edit\n'
  await writeFile(fixture.homePath, edit)

  const startup = createDesktopStartupMigrations([new DesktopV53Migration({ dshHome })])
  assert.equal(await startup.rollback({ resumeOnly: true }), false)
  assert.equal(await startup.rollback(), false)
  assert.equal(await readFile(fixture.homePath, 'utf8'), edit)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), atFailure.profile)
  assert.equal(await readFile(rollbackPath, 'utf8'), rollback)
})

const profileUrl = new URL('../src/profile.mjs', import.meta.url).href

async function migrationFixture(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-patch-move-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const options = { dshHome, packageRoots: new Map() }
  const { profileDir } = await ensureDesktopProfile(options)
  const profilePath = join(profileDir, 'cordis.patch.yml')
  const homePath = join(dshHome, 'cordis.patch.yml')
  const homeBefore = [
    SKIN_PATCH_START,
    '- insert:',
    '    - id: move-once',
    "      name: '@community/move-once'",
    SKIN_PATCH_END,
    '- id: keep-at-home',
    '',
  ].join('\n')
  await writeFile(homePath, homeBefore)
  return { options, profilePath, homePath, homeBefore, profileBefore: await readFile(profilePath, 'utf8') }
}

function profileMoves(text) {
  return parse(text).flatMap(row => row.insert ?? []).filter(row => row.id === 'move-once')
}

for (const kind of ['dangling link', 'directory', 'damaged JSON', 'invalid schema', 'noncanonical market before-image']) {
  test(`a ${kind} Home publication record blocks Profile configuration writes and preserves recovery evidence`, async t => {
    const fixture = await migrationFixture(t)
    const home = fixture.options.dshHome
    const profile = join(home, 'profiles', 'desktop')
    const journal = join(home, HOME_PATCH_PUBLICATION_FILENAME)
    const invalidRecords = {
      'invalid schema': '{"version":1,"profile":"../elsewhere"}',
      'noncanonical market before-image': JSON.stringify({ version: 2, kind: 'market-skin', profile: 'desktop',
        profileBefore: 'Y Q ==', profileAfter: 'a'.repeat(64) }),
    }
    const damaged = invalidRecords[kind] ?? '{"version":'
    const linkTarget = join(home, 'missing-journal-target')
    const rootConfig = join(profile, 'cordis.yml')
    const previousRootConfig = '# Preserve the saved root configuration while recovery is unresolved\n[]\n'
    await writeFile(rootConfig, previousRootConfig)
    if (kind === 'dangling link') {
      await fs.mkdir(linkTarget)
      await fs.symlink(linkTarget, journal, process.platform === 'win32' ? 'junction' : 'dir')
      await fs.rmdir(linkTarget)
    } else if (kind === 'directory') {
      await fs.mkdir(journal)
    } else {
      await writeFile(journal, damaged)
    }

    const isInvalidPublication = error => isDesktopProfileWriteConflict(error)
      && error.code === 'PROFILE_PATCH_PUBLICATION_INVALID'
    await assert.rejects(resumeDesktopPatchPublication(home), isInvalidPublication)
    await assert.rejects(ensureDesktopProfile(fixture.options), isInvalidPublication)
    await assert.rejects(withDesktopProfilePatchWriter(home, profile, () => assert.fail('writer must not run')),
      isInvalidPublication)
    assert.equal(await readFile(fixture.profilePath, 'utf8'), fixture.profileBefore)
    assert.equal(await readFile(fixture.homePath, 'utf8'), fixture.homeBefore)
    assert.equal(await readFile(rootConfig, 'utf8'), previousRootConfig)
    if (kind === 'dangling link') assert.equal(await fs.readlink(journal), linkTarget)
    if (kind === 'directory') assert.ok((await fs.lstat(journal)).isDirectory())
    if (kind !== 'directory' && kind !== 'dangling link') assert.equal(await readFile(journal, 'utf8'), damaged)

    await fs.rename(journal, `${journal}.preserved`)
    await ensureDesktopProfile(fixture.options)
    assert.equal(profileMoves(await readFile(fixture.profilePath, 'utf8')).length, 1)
    assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  })
}

test('Home publication I/O failures retain the original filesystem diagnostic', async t => {
  const fixture = await migrationFixture(t)
  const home = fixture.options.dshHome
  const journal = join(home, HOME_PATCH_PUBLICATION_FILENAME)
  const blocked = Object.assign(new Error('fixture denied access to a regular record'), { code: 'EACCES' })
  await writeFile(journal, '{}')
  const read = fs.readFile
  const reader = t.mock.method(fs, 'readFile', (path, options) => {
    if (path === journal) return Promise.reject(blocked)
    return read(path, options)
  })
  try {
    await assert.rejects(resumeDesktopPatchPublication(home), error => error === blocked)
  } finally {
    reader.mock.restore()
  }
  assert.equal(await readFile(journal, 'utf8'), '{}')
  assert.equal(await readFile(fixture.profilePath, 'utf8'), fixture.profileBefore)
  assert.equal(await readFile(fixture.homePath, 'utf8'), fixture.homeBefore)
})

async function terminateDuringPublication(t, fixture, target, operation = 'rename') {
  const source = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const [home, profileUrl, pausedPath, operation] = process.argv.slice(1)
    const original = fs[operation]
    fs[operation] = async (...args) => {
      const target = operation === 'rename' ? args[1] : args[0]
      if (target === pausedPath) {
        process.stdout.write('publication ready\\n')
        await new Promise(() => setInterval(() => {}, 1_000))
      }
      return original(...args)
    }
    syncBuiltinESMExports()
    const { ensureDesktopProfile } = await import(profileUrl)
    await ensureDesktopProfile({ dshHome: home, packageRoots: new Map() })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, fixture.options.dshHome, profileUrl, target, operation], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  const exited = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  let diagnostic = ''
  child.stderr.on('data', chunk => { diagnostic += chunk })
  t.after(async () => {
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const signal = AbortSignal.timeout(10_000)
  const observed = await Promise.race([
    once(lines, 'line', { signal }).then(([line]) => line),
    exited.then(([code]) => 'child exited ' + code + '\n' + diagnostic),
  ])
  assert.equal(observed, 'publication ready')
  const snapshots = {
    profile: await readFile(fixture.profilePath, 'utf8'),
    home: await readFile(fixture.homePath, 'utf8'),
  }
  child.kill('SIGKILL')
  await exited
  return snapshots
}

test('Home rows stay in place when planning the destination Profile fails', async t => {
  const fixture = await migrationFixture(t)
  await assert.rejects(ensureDesktopProfile({
    ...fixture.options,
    resolveQqBotEnabled() { throw new Error('fixture cannot prepare profile') },
  }), error => error.cause?.message === 'fixture cannot prepare profile')
  assert.equal(await readFile(fixture.homePath, 'utf8'), fixture.homeBefore)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), fixture.profileBefore)
})

test('Home rows stay in place when the Profile root configuration cannot be written', async t => {
  const fixture = await migrationFixture(t)
  const rootConfig = join(fixture.options.dshHome, 'profiles', 'desktop', 'cordis.yml')
  await rm(rootConfig)
  await fs.mkdir(rootConfig)
  await assert.rejects(ensureDesktopProfile(fixture.options), { code: 'EISDIR' })
  assert.equal(await readFile(fixture.homePath, 'utf8'), fixture.homeBefore)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), fixture.profileBefore)
})

test('a different Profile can resume an interrupted Home publication without duplicating moved rows', async t => {
  const fixture = await migrationFixture(t)
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  assert.equal(atFailure.home, fixture.homeBefore)
  assert.equal(profileMoves(atFailure.profile).length, 1)

  const other = await ensureDesktopProfile({ ...fixture.options, profileName: 'second' })
  assert.equal(profileMoves(await readFile(join(other.profileDir, 'cordis.patch.yml'), 'utf8')).length, 0)
  assert.equal(profileMoves(await readFile(fixture.profilePath, 'utf8')).length, 1)
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  assert.equal((await ensureDesktopProfile(fixture.options)).changed, false)
})

test('the Runtime skin compatibility service leaves an interrupted Desktop publication recoverable', async t => {
  const fixture = await migrationFixture(t)
  const home = fixture.options.dshHome
  const manifestPath = join(home, 'profiles', 'desktop', 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.dependencies['dsh-solarized'] = '1.0.0'
  await writeFile(manifestPath, JSON.stringify(manifest))
  const snapshots = await terminateDuringPublication(t, fixture, fixture.homePath)

  // Let the pinned SDK reclaim the dead writer's locks, without consuming its recovery record.
  for (const path of [manifestPath, fixture.homePath, fixture.profilePath]) await withFileLock(path, () => {})
  assert.equal(await activateRuntimeSkin(home), 'pending publication')
  assert.equal(await readFile(fixture.profilePath, 'utf8'), snapshots.profile)
  assert.equal(await readFile(fixture.homePath, 'utf8'), snapshots.home)
  assert.equal(await resumeDesktopPatchPublication(home), true)
  assert.equal(await activateRuntimeSkin(home), 'activated')
  const profile = await readFile(fixture.profilePath, 'utf8')
  assert.equal(profileMoves(profile).length, 1)
  assert.match(profile, /- id: solarized\r?\n  disabled: false/u)
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
})

for (const resumeBeforeStartup of [false, true]) {
  const recovery = resumeBeforeStartup ? 'after standalone recovery' : 'on direct startup'
  test('an interruption before Profile publication leaves the move available to retry ' + recovery, async t => {
    const fixture = await migrationFixture(t)
    const atFailure = await terminateDuringPublication(t, fixture, fixture.profilePath)
    assert.equal(atFailure.home, fixture.homeBefore)
    assert.equal(atFailure.profile, fixture.profileBefore)

    if (resumeBeforeStartup) {
      assert.equal(await resumeDesktopPatchPublication(fixture.options.dshHome), false)
      const manifestLock = join(fixture.options.dshHome, 'profiles', 'desktop', 'package.json.lock')
      await assert.rejects(readFile(manifestLock), { code: 'ENOENT' })
    }
    await ensureDesktopProfile(fixture.options)
    assert.equal(profileMoves(await readFile(fixture.profilePath, 'utf8')).length, 1)
    assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  })
}

test('a record left after both writes can recover an exact Profile rollback', async t => {
  const fixture = await migrationFixture(t)
  const journal = join(fixture.options.dshHome, '.dsh-desktop-patch-publication.json')
  const atFailure = await terminateDuringPublication(t, fixture, journal, 'rm')
  assert.deepEqual(parse(atFailure.home), [{ id: 'keep-at-home' }])
  assert.equal(profileMoves(atFailure.profile).length, 1)

  await writeFile(fixture.profilePath, fixture.profileBefore)
  await ensureDesktopProfile(fixture.options)

  assert.equal(profileMoves(await readFile(fixture.profilePath, 'utf8')).length, 1)
  assert.equal(await readFile(fixture.homePath, 'utf8'), atFailure.home)
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
})

test('a newer Home edit survives an interrupted migration and can be resolved before retry', async t => {
  const fixture = await migrationFixture(t)
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  const edit = fixture.homeBefore + '- id: later-user-edit\n'
  await writeFile(fixture.homePath, edit)

  const { dshHome } = fixture.options
  await assert.rejects(applyQqBotProfileEnabled({
    dshHome, profileDir: join(dshHome, 'profiles', 'desktop'), enabled: true,
  }), isDesktopProfileWriteConflict)
  await assert.rejects(ensureDesktopProfile(fixture.options), isDesktopProfileWriteConflict)
  assert.equal(await readFile(fixture.homePath, 'utf8'), edit)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), atFailure.profile)

  await writeFile(fixture.homePath, fixture.homeBefore)
  await ensureDesktopProfile(fixture.options)
  assert.equal(profileMoves(await readFile(fixture.profilePath, 'utf8')).length, 1)
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
})

test('QQ Bot binding finishes an interrupted Home move before publishing enablement', async t => {
  const fixture = await migrationFixture(t)
  const { dshHome } = fixture.options
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const journal = join(dshHome, '.dsh-desktop-patch-publication.json')
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  assert.equal(atFailure.home, fixture.homeBefore)
  assert.equal(profileMoves(atFailure.profile).length, 1)

  const rollback = await applyQqBotProfileEnabled({ dshHome, profileDir, enabled: true })

  assert.equal(typeof rollback, 'function')
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
  const activated = await readFile(fixture.profilePath, 'utf8')
  assert.equal(readQqBotPatchEnabled(activated), true)
  assert.equal(profileMoves(activated).length, 1)
  assert.equal(await rollback(), true)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), atFailure.profile)
  assert.equal((await ensureDesktopProfile(fixture.options)).changed, false)
})

test('QQ Bot rollback preserves a Home move that started after enablement', async t => {
  const fixture = await migrationFixture(t)
  const { dshHome } = fixture.options
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const journal = join(dshHome, '.dsh-desktop-patch-publication.json')
  const rollback = await applyQqBotProfileEnabled({ dshHome, profileDir, enabled: true })
  assert.equal(typeof rollback, 'function')

  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  assert.equal(atFailure.home, fixture.homeBefore)
  assert.equal(readQqBotPatchEnabled(atFailure.profile), true)

  assert.equal(await rollback(), true)
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
  const restored = await readFile(fixture.profilePath, 'utf8')
  assert.equal(readQqBotPatchEnabled(restored), false)
  assert.equal(profileMoves(restored).length, 1)
  assert.equal((await ensureDesktopProfile(fixture.options)).changed, false)
})

test('Web configuration import finishes an interrupted Home move before patching the Profile', async t => {
  const fixture = await migrationFixture(t)
  const { dshHome } = fixture.options
  const journal = join(dshHome, '.dsh-desktop-patch-publication.json')
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)
  assert.equal(atFailure.home, fixture.homeBefore)
  assert.equal(profileMoves(atFailure.profile).length, 1)

  const name = '@community/web-settings'
  const row = { name, config: { theme: 'dark' } }
  const migration = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  const transaction = await migration.stageConfig({ configuration: { items: [{ packages: [name], value: row }] } }, [name])
  assert.equal(transaction.fragments, 1)
  assert.equal(await transaction.apply(), true)

  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
  const imported = await readFile(fixture.profilePath, 'utf8')
  assert.ok(parse(imported).some(entry => entry.name === name && entry.config.theme === 'dark'))
  assert.equal(profileMoves(imported).length, 1)
  assert.equal(await transaction.rollback(), true)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), atFailure.profile)
})

test('Web configuration import rejects a snapshot taken before a Home move', async t => {
  const fixture = await migrationFixture(t)
  const { dshHome } = fixture.options
  const journal = join(dshHome, '.dsh-desktop-patch-publication.json')
  const name = '@community/web-settings'
  const migration = new WebProfileMigrationService({ dshHome, pluginManager: { inspect() {} } })
  const transaction = await migration.stageConfig({
    configuration: { items: [{ packages: [name], value: { name } }] },
  }, [name])
  const atFailure = await terminateDuringPublication(t, fixture, fixture.homePath)

  await assert.rejects(transaction.apply(), /changed during web profile migration/u)
  assert.equal(await transaction.rollback(), true)
  assert.equal(await readFile(fixture.profilePath, 'utf8'), atFailure.profile)
  assert.deepEqual(parse(await readFile(fixture.homePath, 'utf8')), [{ id: 'keep-at-home' }])
  await assert.rejects(readFile(journal), { code: 'ENOENT' })
})
