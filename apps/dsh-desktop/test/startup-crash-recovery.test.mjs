import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  isPowerLossCorruptBytes,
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

test('detects zero-byte and all-NUL power-loss buffers', () => {
  assert.equal(isPowerLossCorruptBytes(Buffer.alloc(0)), true)
  assert.equal(isPowerLossCorruptBytes(Buffer.alloc(128, 0)), true)
  assert.equal(isPowerLossCorruptBytes(Buffer.from('{"ok":true}')), false)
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
    const updated = '{"width":1024,"height":768}\n'
    await writeFile(target, original)
    await writeFile(backup, validated)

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
