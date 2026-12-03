import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { captureMigrationBackup, readVerifiedMigrationBackup } from '../src/desktop-migration-backup.mjs'
import { DESKTOP_V42_BACKUP_FILES, DESKTOP_V42_MIGRATION_VERSION } from '../src/desktop-migration-versions.mjs'
import { recoverPowerLossStartupState } from '../src/startup-crash-recovery.mjs'

const version = DESKTOP_V42_MIGRATION_VERSION
const paths = DESKTOP_V42_BACKUP_FILES
const settingsFile = 'settings.yaml'
const profileFile = 'profiles/desktop/package.json'

async function fixture(t) {
  const home = await fs.mkdtemp(join(tmpdir(), 'dsh-version-backup-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  await fs.mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
  await fs.writeFile(join(home, settingsFile), 'model: original\n')
  await fs.writeFile(join(home, profileFile), '{"name":"desktop"}\n')
  return { home, versionRoot: join(home, 'community', 'backups', version) }
}

test('recapturing a complete snapshot leaves the previously published files in place', async t => {
  const { home, versionRoot } = await fixture(t)
  const { metadata } = await captureMigrationBackup(home, version, paths)
  const file = join(versionRoot, metadata.backupId, settingsFile)
  await fs.utimes(file, 1700000000, 1700000000)
  const [first, second] = await Promise.all(paths.map(() => captureMigrationBackup(home, version, paths)))
  assert.deepEqual(first.metadata, metadata)
  assert.deepEqual(second.metadata, metadata)
  assert.equal((await fs.stat(file)).mtimeMs, 1700000000000)
  assert.deepEqual(await fs.readdir(versionRoot), [metadata.backupId])
})

test('a failed capture cannot expose a partly written snapshot to startup recovery', async t => {
  const { home, versionRoot } = await fixture(t)
  const write = fs.writeFile
  const simulatedError = new Error('fixture write stopped')
  const writer = t.mock.method(fs, 'writeFile', async (path, ...args) => {
    if (String(path).startsWith(versionRoot) && String(path).endsWith('package.json')) {
      const liveSettings = join(home, settingsFile)
      await fs.rm(liveSettings)
      try {
        // A missing live settings file must not make the unfinished capture eligible.
        assert.deepEqual((await recoverPowerLossStartupState({ dshHome: home })).restored, [])
      } finally {
        await write(liveSettings, 'model: original\n')
      }
      throw simulatedError
    }
    return write(path, ...args)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(captureMigrationBackup(home, version, paths), simulatedError)
    assert.deepEqual(await fs.readdir(versionRoot), [])
  } finally {
    writer.mock.restore()
    syncBuiltinESMExports()
  }
  const { metadata, contents } = await captureMigrationBackup(home, version, paths)
  assert.deepEqual(await readVerifiedMigrationBackup(home, version, paths, metadata), contents)
})

test('repairing an incomplete snapshot preserves its files and can retry a failed publication', async t => {
  const { home, versionRoot } = await fixture(t)
  const { metadata, contents } = await captureMigrationBackup(home, version, paths)
  const destination = join(versionRoot, metadata.backupId)
  const previousSettings = 'model: previous-partial\n'
  await fs.rm(join(destination, profileFile))
  await fs.writeFile(join(destination, settingsFile), previousSettings)
  await fs.writeFile(join(destination, 'recovery-notes.txt'), 'retain this file')

  const rename = fs.rename
  const simulatedError = new Error('fixture could not publish')
  const publisher = t.mock.method(fs, 'rename', async (source, target) => {
    if (target === destination && String(source).includes('.migration-backup-staging-')) throw simulatedError
    return rename(source, target)
  })
  syncBuiltinESMExports()
  let retained
  try {
    await assert.rejects(captureMigrationBackup(home, version, paths), simulatedError)
    await assert.rejects(fs.stat(destination), { code: 'ENOENT' })
    const entries = await fs.readdir(versionRoot)
    assert.equal(entries.length, 1)
    retained = entries[0]
    assert.equal(await fs.readFile(join(versionRoot, retained, settingsFile), 'utf8'), previousSettings)
    await fs.rm(join(home, settingsFile))
    assert.deepEqual((await recoverPowerLossStartupState({ dshHome: home })).restored, [])
    await fs.writeFile(join(home, settingsFile), contents.get(settingsFile))
  } finally {
    publisher.mock.restore()
    syncBuiltinESMExports()
  }

  assert.deepEqual((await captureMigrationBackup(home, version, paths)).metadata, metadata)
  assert.deepEqual(await readVerifiedMigrationBackup(home, version, paths, metadata), contents)
  assert.deepEqual((await fs.readdir(versionRoot)).sort(), [metadata.backupId, retained].sort())
  assert.equal(await fs.readFile(join(versionRoot, retained, 'recovery-notes.txt'), 'utf8'), 'retain this file')
  await fs.utimes(join(versionRoot, retained, settingsFile), 2100000000, 2100000000)
  await fs.rm(join(home, settingsFile))
  assert.deepEqual((await recoverPowerLossStartupState({ dshHome: home })).restored, ['settings.yaml'])
  assert.deepEqual(await fs.readFile(join(home, settingsFile)), contents.get(settingsFile))
})
