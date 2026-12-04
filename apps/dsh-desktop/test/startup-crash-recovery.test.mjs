import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import fs, { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runOrderedFileTransaction, writeFileAtomic } from '../src/atomic-write-adapter.mjs'
import { captureMigrationBackup } from '../src/desktop-migration-backup.mjs'
import { DESKTOP_V42_BACKUP_FILES, DESKTOP_V42_MIGRATION_VERSION, DesktopV42Migration } from '../src/desktop-v42-migration.mjs'
import {
  isPowerLossCorruptBytes,
  isValidYamlBytes,
  recoverAtomicWriteBackup,
  recoverPowerLossStartupState,
} from '../src/startup-crash-recovery.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-startup-recovery-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const userData = join(root, 'userData')
  const dshHome = join(root, 'dshHome')
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true }),
  ])
  return { root, userData, dshHome }
}

function useCoarseFileTimes(t, path) {
  const lstat = fs.lstat
  t.mock.method(fs, 'lstat', async (file, ...options) => {
    const info = await lstat(file, ...options)
    if (file === path) {
      info.mtimeMs = 42
      info.ctimeMs = 42
    }
    return info
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
}

test('detects zero-byte and all-NUL power-loss buffers', () => {
  assert.equal(isPowerLossCorruptBytes(Buffer.alloc(0)), true)
  assert.equal(isPowerLossCorruptBytes(Buffer.alloc(128, 0)), true)
  assert.equal(isPowerLossCorruptBytes(Buffer.from('{"ok":true}')), false)
})

test('a changed recovery authority leaves both the original bytes and the backup intact', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'owned.json')
  const original = Buffer.alloc(16)
  const backup = Buffer.from('{"verified": true}')
  await writeFile(target, original)
  await writeFile(target + '.bak-previous', backup)
  let checked = 0
  const result = await recoverAtomicWriteBackup(target, { canPublish: async () => ++checked === 1 })
  assert.equal(checked, 2)
  assert.equal(result.action, 'unchanged')
  assert.deepEqual(await readFile(target), original)
  assert.deepEqual(await readFile(target + '.bak-previous'), backup)
})

test('startup keeps a new file that arrives while recovery authority is being checked', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'new-settings.json')
  const backup = target + '.bak-previous'
  await writeFile(backup, '{"settings":"old"}')

  const result = await recoverAtomicWriteBackup(target, {
    canPublish: async () => {
      await writeFile(target, '{"settings":"new"}', { flag: 'wx' })
      return true
    },
  })
  assert.equal(result.action, 'unchanged')
  assert.equal(await readFile(target, 'utf8'), '{"settings":"new"}')
  assert.equal(await readFile(backup, 'utf8'), '{"settings":"old"}')
})

test('startup applies the same authority check before quarantining without a backup', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'unowned.json')
  const original = Buffer.alloc(16)
  await writeFile(target, original)

  const result = await recoverAtomicWriteBackup(target, { canPublish: () => false })
  assert.equal(result.action, 'unchanged')
  assert.deepEqual(await readFile(target), original)
  assert.deepEqual(await readdir(userData), ['unowned.json'])
})

test('startup rechecks ownership of a missing target after preparing its recovery bytes', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'missing-settings.json')
  const backup = target + '.bak-previous'
  await writeFile(backup, '{"settings":"old"}')
  let checked = 0

  const result = await recoverAtomicWriteBackup(target, { canPublish: () => ++checked === 1 })
  assert.equal(result.action, 'unchanged')
  assert.equal(checked, 2)
  assert.deepEqual(await readdir(userData), ['missing-settings.json.bak-previous'])
})

test('startup does not recreate a missing Home when its authority was withdrawn', async t => {
  const { root } = await fixture(t)
  const home = join(root, 'moved-home')
  const backup = join(root, 'verified-marker.json')
  await writeFile(backup, '{"owner":"prior-home"}')
  const result = await recoverAtomicWriteBackup(join(home, 'marker.json'), {
    canPublish: () => false,
    extraBackupPaths: [backup],
  })
  assert.equal(result.action, 'unchanged')
  await assert.rejects(stat(home), { code: 'ENOENT' })
  assert.equal(await readFile(backup, 'utf8'), '{"owner":"prior-home"}')
})

test('startup defers publishing when an inspected backup changes before the target commit', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'rotated-settings.json')
  const backup = target + '.bak-previous'
  await writeFile(backup, '{"settings":"old"}')
  const result = await recoverAtomicWriteBackup(target, {
    canPublish: async () => {
      await writeFile(backup, '{"settings":"newer-backup"}')
      return true
    },
  })
  assert.equal(result.action, 'unchanged')
  await assert.rejects(stat(target), { code: 'ENOENT' })
  assert.equal(await readFile(backup, 'utf8'), '{"settings":"newer-backup"}')
})

for (const [linkError, concurrent] of [
  ['ENOTSUP', false], ['ENOTSUP', true],
  ...(process.platform === 'win32' ? [['EISDIR', false]] : []),
]) {
  test(`startup renames the complete backup after ${linkError}${concurrent ? ' only if the target is still missing' : ''}`, async t => {
    const { userData } = await fixture(t)
    const target = join(userData, 'atomic-settings.json')
    const backup = target + '.bak-previous'
    await writeFile(backup, '{"settings":"backup"}')
    t.mock.method(fs, 'link', async (_source, destination) => {
      if (concurrent) await writeFile(destination, '{"settings":"new"}', { flag: 'wx' })
      throw Object.assign(new Error('hard links are unavailable'), { code: linkError })
    })
    t.mock.method(fs, 'copyFile', () => assert.fail('startup must never stream bytes into the final settings file'))
    syncBuiltinESMExports()
    t.after(() => {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    })

    const outcome = await recoverAtomicWriteBackup(target)
    assert.equal(outcome.action, concurrent ? 'unchanged' : 'restored-backup')
    assert.equal(await readFile(target, 'utf8'), concurrent ? '{"settings":"new"}' : '{"settings":"backup"}')
    assert.deepEqual(await readdir(userData), concurrent ? ['atomic-settings.json', 'atomic-settings.json.bak-previous'] : ['atomic-settings.json'])
  })
}

for (const changed of ['backup', 'target']) {
  test(`startup preserves same-size updates to the ${changed} with coarse file times`, async t => {
    const { userData } = await fixture(t)
    const target = join(userData, 'coarse-times.json')
    const backup = target + '.bak-previous'
    const original = '{"model":"old"}'
    const updated = '{"model":"new"}'
    const corrupt = Buffer.alloc(Buffer.byteLength(updated))
    await writeFile(target, corrupt)
    await writeFile(backup, original)
    const path = changed === 'backup' ? backup : target
    useCoarseFileTimes(t, path)

    const outcome = await recoverAtomicWriteBackup(target, {
      canPublish: async () => {
        await writeFile(path, updated)
        return true
      },
    })
    assert.equal(outcome.action, 'unchanged')
    assert.deepEqual(await readFile(path), Buffer.from(updated))
    assert.deepEqual(await readFile(changed === 'backup' ? target : backup), changed === 'backup' ? corrupt : Buffer.from(original))
  })
}

test('startup rechecks recovery against the state committed by an in-flight writer', { timeout: 5_000 }, async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'queued-settings.json')
  const backup = target + '.bak-previous'
  const previous = '{"settings":"backup"}'
  await writeFile(target, Buffer.alloc(16))
  await writeFile(backup, previous)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const validated = Promise.withResolvers()
  const writer = runOrderedFileTransaction(target, async path => {
    entered.resolve()
    await release.promise
    await writeFileAtomic(path, '{"settings":"committed"}', { mode: 0o600 })
  })
  await entered.promise
  const recovery = recoverAtomicWriteBackup(target, {
    validate: bytes => {
      assert.equal(bytes.toString('utf8'), previous)
      validated.resolve()
      return true
    },
  })
  await validated.promise
  release.resolve()
  await writer
  assert.equal((await recovery).action, 'unchanged')
  assert.equal(await readFile(target, 'utf8'), '{"settings":"committed"}')
  assert.equal(await readFile(backup, 'utf8'), previous)
})

test('restores missing or NUL-filled target from valid sibling atomic-write backup', async t => {
  const f = await fixture(t)
  const target = join(f.userData, 'desktop-data-location.json')
  const backup = `${target}.bak-123-456`
  const incompatibleBackup = `${target}.bak-124-456`
  const payload = JSON.stringify({ schemaVersion: 1, owner: 'deepseek-harness-community-desktop', home: 'D:\\data' })
  await writeFile(target, Buffer.alloc(64, 0))
  await writeFile(backup, payload)
  await utimes(backup, 1700000000, 1700000000)
  await writeFile(incompatibleBackup, JSON.stringify({ ...JSON.parse(payload), schemaVersion: 2 }))
  await utimes(incompatibleBackup, 1700000010, 1700000010)
  for (const [index, home] of ['', 'bad\0path'].entries()) {
    const invalidBackup = `${target}.bak-invalid-${index}`
    await writeFile(invalidBackup, JSON.stringify({ ...JSON.parse(payload), home }))
    await utimes(invalidBackup, 1700000020 + index, 1700000020 + index)
  }

  const summary = await recoverPowerLossStartupState({ userData: f.userData, dshHome: f.dshHome, now: () => 999 })
  assert.deepEqual(summary.restored, ['desktop-data-location.json'])
  assert.equal(await readFile(target, 'utf8'), payload)
  const files = await readdir(f.userData)
  assert.ok(files.includes('desktop-data-location.json.corrupt-999'))
})

test('quarantines corrupt managed JSON files while preserving valid or user-edited non-NUL configs', async t => {
  const f = await fixture(t)
  await writeFile(join(f.userData, 'window-state.json'), '{"x": 100, ')
  await writeFile(join(f.dshHome, 'profiles', 'desktop', '.desktop-managed-packages.json'), Buffer.alloc(0))
  await writeFile(join(f.dshHome, 'profiles', 'desktop', '.dsh-desktop-links.json'), Buffer.alloc(32, 0))
  // User-edited non-NUL desktop-data-location.json must remain untouched (fail closed)
  await writeFile(join(f.userData, 'desktop-data-location.json'), '{broken')
  // All-NUL settings.yaml should be quarantined; valid settings.yaml untouched
  await writeFile(join(f.dshHome, 'settings.yaml'), Buffer.alloc(48, 0))
  const validPatch = '- id: user-plugin\n  name: example\n'
  await writeFile(join(f.dshHome, 'cordis.patch.yml'), validPatch)

  const summary = await recoverPowerLossStartupState({ userData: f.userData, dshHome: f.dshHome, now: () => 42 })
  assert.ok(summary.quarantined.includes('window-state.json'))
  assert.ok(summary.quarantined.includes('profiles\\desktop\\.desktop-managed-packages.json') || summary.quarantined.includes('profiles/desktop/.desktop-managed-packages.json'))
  assert.ok(summary.quarantined.includes('settings.yaml'))
  assert.equal(await readFile(join(f.userData, 'desktop-data-location.json'), 'utf8'), '{broken')
  assert.equal(await readFile(join(f.dshHome, 'cordis.patch.yml'), 'utf8'), validPatch)
  await assert.rejects(readFile(join(f.userData, 'window-state.json')), { code: 'ENOENT' })
  assert.equal(await readFile(join(f.userData, 'window-state.json.corrupt-42'), 'utf8'), '{"x": 100, ')
})

for (const source of ['sibling', 'external']) {
  test(`restores the validated ${source} bytes and keeps a later backup edit`, async t => {
    const { root, userData } = await fixture(t)
    const target = join(userData, 'window-state.json')
    const backup = source === 'sibling' ? `${target}.bak-1` : join(root, 'saved-window-state.json')
    const original = Buffer.alloc(32)
    const validated = '{"width":800}\n'
    const updated = '{"width":900}\n'
    await writeFile(target, original)
    await writeFile(backup, validated)
    useCoarseFileTimes(t, backup)

    const result = await recoverAtomicWriteBackup(target, {
      extraBackupPaths: source === 'external' ? [backup] : [],
      now: () => 123,
      validate: bytes => {
        assert.equal(bytes.toString('utf8'), validated)
        writeFileSync(backup, updated)
        return true
      },
    })

    assert.equal(result.action, 'restored-backup')
    assert.equal(await readFile(target, 'utf8'), validated)
    assert.equal(await readFile(backup, 'utf8'), updated)
    assert.deepEqual(await readFile(`${target}.corrupt-123`), original)
  })
}

test('an unavailable quarantine destination leaves the original file and backup available for retry', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'window-state.json')
  const backup = `${target}.bak-1`
  const archive = `${target}.corrupt-123`
  const original = Buffer.alloc(32)
  const validated = '{"width":800}\n'
  await writeFile(target, original)
  await writeFile(backup, validated)
  await mkdir(archive)

  await assert.rejects(recoverAtomicWriteBackup(target, { now: () => 123 }))
  assert.deepEqual(await readFile(target), original)
  assert.equal(await readFile(backup, 'utf8'), validated)

  await recoverAtomicWriteBackup(target, { now: () => 124 })
  assert.equal(await readFile(target, 'utf8'), validated)
  assert.deepEqual(await readFile(`${target}.corrupt-124`), original)
  await assert.rejects(readFile(backup), { code: 'ENOENT' })
})

test('startup recovers settings from a Community backup and keeps the source bytes', async t => {
  const { dshHome } = await fixture(t)
  const backupDirectory = join(dshHome, 'community', 'backups', 'desktop-v4.2.0', 'record')
  const target = join(dshHome, 'settings.yaml')
  const backup = join(backupDirectory, 'settings.yaml')
  const payload = '# retained CRLF\r\nmodel: sample-model\r\n'
  await mkdir(backupDirectory, { recursive: true })
  await writeFile(backup, payload)

  const summary = await recoverPowerLossStartupState({ dshHome })
  assert.deepEqual(summary.restored, ['settings.yaml'])
  assert.equal(await readFile(target, 'utf8'), payload)
  assert.equal(await readFile(backup, 'utf8'), payload)

  const sibling = `${target}.bak-1`
  const siblingBytes = 'model: sibling-model\n'
  await writeFile(target, Buffer.alloc(32))
  await writeFile(sibling, siblingBytes)
  await utimes(sibling, 1700000000, 1700000000)
  assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, ['settings.yaml'])
  assert.equal(await readFile(target, 'utf8'), siblingBytes)
  assert.equal(await readFile(backup, 'utf8'), payload)
  await assert.rejects(readFile(sibling), { code: 'ENOENT' })
})

for (const journal of [true, false]) {
  test(`startup skips changed, parseable migration settings with${journal ? '' : 'out'} a matching journal`, async t => {
    const { dshHome } = await fixture(t)
    const settings = join(dshHome, 'settings.yaml')
    const versionRoot = join(dshHome, 'community', 'backups', DESKTOP_V42_MIGRATION_VERSION)
    const capture = () => captureMigrationBackup(dshHome, DESKTOP_V42_MIGRATION_VERSION, DESKTOP_V42_BACKUP_FILES)
    await writeFile(settings, 'model: verified-old\n')
    const { metadata: old } = await capture()
    const oldBackup = join(versionRoot, old.backupId, 'settings.yaml')
    await utimes(oldBackup, 1700000000, 1700000000)
    await writeFile(settings, 'model: verified-new\n')
    const latest = journal
      ? await new DesktopV42Migration({ dshHome }).prepare()
      : (await capture()).metadata
    const latestBackup = join(versionRoot, latest.backupId, 'settings.yaml')
    await writeFile(latestBackup, 'model: changed-data\n')
    await utimes(latestBackup, 1700000020, 1700000020)
    await writeFile(settings, Buffer.alloc(16))

    assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, ['settings.yaml'])
    assert.equal(await readFile(settings, 'utf8'), 'model: verified-old\n')
    assert.equal(await readFile(latestBackup, 'utf8'), 'model: changed-data\n')
  })
}

test('a matching migration journal can verify settings even when another archived file is damaged', async t => {
  const { dshHome } = await fixture(t)
  const settings = join(dshHome, 'settings.yaml')
  await writeFile(settings, 'model: verified\n')
  const other = 'profiles/desktop/package.json'
  await writeFile(join(dshHome, other), '{"name":"profile"}\n')
  const marker = await new DesktopV42Migration({ dshHome }).prepare()
  await writeFile(join(dshHome, 'community', 'backups', marker.migration, marker.backupId, other), 'damaged')
  await writeFile(settings, Buffer.alloc(16))

  assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, ['settings.yaml'])
  assert.equal(await readFile(settings, 'utf8'), 'model: verified\n')
})

test('an incomplete settings checksum falls back to the published content ID', async t => {
  const { dshHome } = await fixture(t)
  const settings = join(dshHome, 'settings.yaml')
  await writeFile(settings, 'model: verified\n')
  const migration = new DesktopV42Migration({ dshHome })
  const marker = await migration.prepare()
  await writeFile(migration.markerPath, JSON.stringify({
    ...marker, backupHashes: { ...marker.backupHashes, 'settings.yaml': 'incomplete' },
  }))
  await writeFile(settings, Buffer.alloc(16))

  assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, ['settings.yaml'])
  assert.equal(await readFile(settings, 'utf8'), 'model: verified\n')
})

test('settings added to a backup with recorded absence are not eligible for recovery', async t => {
  const { dshHome } = await fixture(t)
  const settings = join(dshHome, 'settings.yaml')
  await writeFile(join(dshHome, 'profiles', 'desktop', 'package.json'), '{"name":"profile"}\n')
  const marker = await new DesktopV42Migration({ dshHome }).prepare()
  const backup = join(dshHome, 'community', 'backups', marker.migration, marker.backupId, 'settings.yaml')
  await writeFile(backup, 'model: not-in-the-snapshot\n')

  assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, [])
  await assert.rejects(readFile(settings), { code: 'ENOENT' })
  assert.equal(await readFile(backup, 'utf8'), 'model: not-in-the-snapshot\n')
})

test('startup can still verify a historical 4.1 backup without a journal', async t => {
  const { dshHome } = await fixture(t)
  const legacyDirectory = join(dshHome, 'community', 'backups', 'desktop-v4.1.0', '83dc5619d0ce76e30775')
  await mkdir(legacyDirectory, { recursive: true })
  await writeFile(join(legacyDirectory, 'settings.yaml'), 'model: original\n')

  assert.deepEqual((await recoverPowerLossStartupState({ dshHome })).restored, ['settings.yaml'])
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'model: original\n')
})

test('external backups are not inspected for intact settings or after sibling recovery', async t => {
  const { dshHome } = await fixture(t)
  const settings = join(dshHome, 'settings.yaml')
  const payload = 'model: current\n'
  const options = { extraBackupPaths: () => assert.fail('external discovery must stay lazy'), validate: isValidYamlBytes }
  await writeFile(settings, payload)
  assert.equal((await recoverAtomicWriteBackup(settings, options)).action, 'intact')
  await writeFile(settings, Buffer.alloc(16))
  await writeFile(`${settings}.bak-1`, payload)
  assert.equal((await recoverAtomicWriteBackup(settings, options)).action, 'restored-backup')
})

test('restores a read-only target and preserves the backup mode', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'window-state.json')
  const backup = `${target}.bak-1`
  const payload = '{"width":800}\n'
  const original = Buffer.alloc(32)
  await writeFile(target, original)
  await writeFile(backup, payload)
  await chmod(target, 0o400)
  await chmod(backup, 0o400)

  assert.equal((await recoverAtomicWriteBackup(target, { now: () => 123 })).action, 'restored-backup')
  assert.equal(await readFile(target, 'utf8'), payload)
  assert.deepEqual(await readFile(`${target}.corrupt-123`), original)
  assert.equal((await stat(target)).mode & 0o200, 0)
  await assert.rejects(readFile(backup), { code: 'ENOENT' })
})

test('quarantine without a usable backup preserves an existing archive of the same timestamp', async t => {
  const { userData } = await fixture(t)
  const target = join(userData, 'window-state.json')
  const earlier = `${target}.corrupt-123`
  const original = Buffer.alloc(32)
  await writeFile(target, original)
  await writeFile(earlier, 'previous recovery evidence')

  assert.equal((await recoverAtomicWriteBackup(target, { now: () => 123 })).action, 'quarantined')
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  assert.equal(await readFile(earlier, 'utf8'), 'previous recovery evidence')
  const [latest] = (await readdir(userData)).filter(name => name.startsWith('window-state.json.corrupt-123-'))
  assert.ok(latest)
  assert.deepEqual(await readFile(join(userData, latest)), original)
})

test('never follows symlinks or directory junctions when inspecting recovery targets', async t => {
  const f = await fixture(t)
  const realDir = join(f.root, 'outside-dir')
  await mkdir(realDir, { recursive: true })
  const linked = join(f.userData, 'window-state.json')
  await symlink(realDir, linked, process.platform === 'win32' ? 'junction' : 'dir')

  const result = await recoverAtomicWriteBackup(linked, { quarantineIfCorrupt: true })
  assert.equal(result.action, 'skipped-symlink')
  await assert.rejects(readFile(join(realDir, 'marker')), { code: 'ENOENT' })
})
