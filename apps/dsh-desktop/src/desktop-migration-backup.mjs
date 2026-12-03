import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock } from './atomic-write-adapter.mjs'
import { lstatIfPresent } from './profile-files.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'

const unpublishedPrefix = '.migration-backup-'
const backupsPath = home => join(home, 'community', 'backups')
const backupVersionPath = (home, version) => join(backupsPath(home), version)

class MigrationBackupIntegrityError extends Error {}

export async function listMigrationSettingsBackups(home) {
  const root = backupsPath(home)
  const candidates = []
  for (const version of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!version.isDirectory()) continue
    const versionRoot = join(root, version.name)
    for (const id of await readdir(versionRoot, { withFileTypes: true }).catch(() => [])) {
      if (!id.isDirectory() || id.name.startsWith(unpublishedPrefix)) continue
      candidates.push(join(versionRoot, id.name, 'settings.yaml'))
    }
  }
  return candidates
}

function fingerprint(version, contents, legacy = false) {
  const hash = createHash('sha256').update(version)
  for (const [path, bytes] of contents) {
    hash.update(path)
    if (!legacy) hash.update(bytes === undefined ? 'missing' : 'present')
    if (bytes !== undefined) hash.update(bytes)
  }
  return hash.digest('hex')
}

const checksum = bytes => createHash('sha256').update(bytes).digest('hex')

export async function captureMigrationBackup(home, version, paths) {
  const contents = new Map()
  for (const path of paths) contents.set(path, await readFileIfPresent(join(home, path)))
  const sourceFingerprint = fingerprint(version, contents)
  const backupId = sourceFingerprint.slice(0, 20)
  const present = [...contents].filter(([, bytes]) => bytes !== undefined)
  const backupHashes = Object.fromEntries(present.map(([path, bytes]) => [path, checksum(bytes)]))
  const metadata = { sourceFingerprint, backupId, presentFiles: Object.keys(backupHashes), backupHashes }
  const versionRoot = backupVersionPath(home, version)
  const destination = join(versionRoot, backupId)
  await mkdir(versionRoot, { recursive: true })
  await withFileLock(destination, async () => {
    const existing = await lstatIfPresent(destination)
    if (existing) {
      if (!existing.isDirectory()) throw new Error('Desktop migration backup destination is not a directory')
      try {
        await readVerifiedMigrationBackup(home, version, paths, metadata)
        return
      } catch (error) {
        if (!(error instanceof MigrationBackupIntegrityError)) throw error
      }
      // Keep the incomplete snapshot for inspection, outside startup recovery's candidates.
      const previous = join(versionRoot, unpublishedPrefix + 'incomplete-' + randomUUID())
      await rename(destination, previous)
    }

    const staging = await mkdtemp(join(versionRoot, unpublishedPrefix + 'staging-'))
    try {
      for (const [path, bytes] of present) {
        const file = join(staging, path)
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
      }
      await rename(staging, destination)
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  })
  return { contents, metadata }
}

// Validate the complete snapshot before returning the very same bytes to restore.
export async function readVerifiedMigrationBackup(home, version, paths, marker) {
  const { backupId, sourceFingerprint, presentFiles, backupHashes } = marker
  const invalid = () => new MigrationBackupIntegrityError('Desktop migration backup metadata is invalid')
  if (typeof sourceFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceFingerprint)
    || backupId !== sourceFingerprint.slice(0, 20)) throw invalid()
  const legacy = version === 'desktop-v4.1.0' && presentFiles === undefined && backupHashes === undefined
  let present
  if (!legacy) {
    if (!Array.isArray(presentFiles) || !backupHashes || typeof backupHashes !== 'object' || Array.isArray(backupHashes)) throw invalid()
    present = new Set(presentFiles)
    if (present.size !== presentFiles.length || present.size !== Object.keys(backupHashes).length
      || presentFiles.some(path => !paths.includes(path) || !Object.hasOwn(backupHashes, path))) throw invalid()
  }
  const root = join(backupVersionPath(home, version), backupId)
  const contents = new Map()
  for (const path of paths) {
    const bytes = legacy || present.has(path) ? await readFileIfPresent(join(root, path)) : undefined
    if (present?.has(path)) {
      if (bytes === undefined) throw new MigrationBackupIntegrityError('Desktop migration backup is incomplete')
      if (checksum(bytes) !== backupHashes[path]) throw new MigrationBackupIntegrityError('Desktop migration backup checksum mismatch')
    }
    contents.set(path, bytes)
  }
  if (fingerprint(version, contents, legacy) !== sourceFingerprint) throw invalid()
  // Old 4.1 fingerprints treated a missing file and an empty file identically.
  // Only entries whose absence was explicitly recorded may remove live files.
  if (legacy) for (const [path, bytes] of contents) if (bytes === undefined) contents.delete(path)
  return contents
}

/** Run overlapping Desktop snapshots in order and unwind the most recent first. */
export function createDesktopStartupMigrations(migrations, log = () => {}) {
  const results = new Map()
  let interrupted = false
  return {
    async prepare() {
      interrupted = true
      for (const migration of migrations) {
        const result = await migration.prepare()
        results.set(migration, result)
        await log(`[migration] ${result.migration} state=${result.state}`
          + (result.migration === 'desktop-v4.1.0' ? ` endpoint=${result.officialEndpointMigrated === true} e2b=${result.e2bRetired === true}` : ''))
      }
      interrupted = false
    },
    async commitHealthy() {
      if (interrupted) throw new Error('Desktop startup migration is incomplete')
      interrupted = true
      for (const migration of [...migrations].reverse()) {
        const prepared = results.get(migration)
        if (prepared?.state !== 'PREPARED') continue
        const result = await migration.commitHealthy(prepared)
        results.set(migration, result)
        await log(`[migration] ${result.migration} committed after full Runtime health verification`)
      }
      interrupted = false
    },
    async rollback() {
      if (interrupted) {
        await log('[migration] startup migration incomplete; overlapping backups left untouched')
        return false
      }
      // Every layer covers settings.yaml. Validate all journals and backups before
      // the first write; a valid outer snapshot cannot resolve a failed inner one.
      const pending = [...migrations].reverse().filter(migration => results.get(migration)?.state === 'PREPARED')
      try {
        const restores = []
        for (const migration of pending) restores.push(await migration.prepareRollback(results.get(migration)))
        for (const [i, restore] of restores.entries()) results.set(pending[i], await restore('full-runtime-unavailable'))
        return true
      } catch (error) {
        interrupted = true
        await log(`[migration] startup migration rollback incomplete: ${error instanceof Error ? error.name : 'unknown'}`)
        return false
      }
    },
  }
}
