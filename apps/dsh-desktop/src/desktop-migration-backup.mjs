import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock } from './atomic-write-adapter.mjs'
import { DESKTOP_V41_MIGRATION_VERSION, migrationBackupFiles, migrationJournalStates } from './desktop-migration-versions.mjs'
import { lstatIfPresent } from './profile-files.mjs'
import { readFileIfPresent, readJsonIfPresent } from './read-file-if-present.mjs'

const unpublishedPrefix = '.migration-backup-'
const settingsFile = 'settings.yaml'
const backupIdPattern = /^[a-f0-9]{20}$/u
const checksumPattern = /^[a-f0-9]{64}$/u
const backupsPath = home => join(home, 'community', 'backups')
const backupVersionPath = (home, version) => join(backupsPath(home), version)

class MigrationBackupIntegrityError extends Error {}

export async function listMigrationSettingsBackups(home) {
  const root = backupsPath(home)
  const candidates = []
  for (const version of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!version.isDirectory()) continue
    const name = version.name.toLowerCase()
    const files = migrationBackupFiles(name)
    let marker
    const readMarker = () => marker ??= readJsonIfPresent(join(home, 'community', 'migrations', `${name}.json`)).catch(() => undefined)
    const versionRoot = join(root, version.name)
    for (const id of await readdir(versionRoot, { withFileTypes: true }).catch(() => [])) {
      const backupId = id.name.toLowerCase()
      if (!id.isDirectory() || backupId.startsWith(unpublishedPrefix)) continue
      const backupRoot = join(versionRoot, id.name)
      const path = join(backupRoot, settingsFile)
      if (files && backupIdPattern.test(backupId)) {
        candidates.push({
          path,
          verify: async bytes => verifySettingsBackup(name, files, backupId, backupRoot, bytes, await readMarker()),
        })
      } else {
        candidates.push(path)
      }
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

async function verifySettingsBackup(version, paths, backupId, root, bytes, marker) {
  let metadata
  if (marker?.migration === version && marker.backupId === backupId && migrationJournalStates(version).includes(marker.state)) {
    try {
      metadata = readBackupMetadata(version, paths, marker)
    } catch (error) {
      if (!(error instanceof MigrationBackupIntegrityError)) throw error
    }
  }
  if (metadata && !metadata.legacy) {
    return metadata.present.has(settingsFile) && checksum(bytes) === marker.backupHashes[settingsFile]
  }

  // Reuse the captured settings bytes. Read other members only when the content ID is the evidence.
  const contents = new Map()
  for (const path of paths) {
    contents.set(path, path === settingsFile ? bytes : await readFileIfPresent(join(root, path)))
  }
  if (metadata?.legacy) return fingerprint(version, contents, true) === marker.sourceFingerprint
  return fingerprint(version, contents).startsWith(backupId)
    || (version === DESKTOP_V41_MIGRATION_VERSION && fingerprint(version, contents, true).startsWith(backupId))
}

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

function readBackupMetadata(version, paths, marker) {
  const { backupId, sourceFingerprint, presentFiles, backupHashes } = marker
  const invalid = () => new MigrationBackupIntegrityError('Desktop migration backup metadata is invalid')
  if (typeof sourceFingerprint !== 'string' || !checksumPattern.test(sourceFingerprint)
    || backupId !== sourceFingerprint.slice(0, 20)) throw invalid()
  const legacy = version === DESKTOP_V41_MIGRATION_VERSION && presentFiles === undefined && backupHashes === undefined
  let present
  if (!legacy) {
    if (!Array.isArray(presentFiles) || !backupHashes || typeof backupHashes !== 'object' || Array.isArray(backupHashes)) throw invalid()
    present = new Set(presentFiles)
    if (present.size !== presentFiles.length || present.size !== Object.keys(backupHashes).length
      || presentFiles.some(path => !paths.includes(path) || !Object.hasOwn(backupHashes, path)
        || typeof backupHashes[path] !== 'string' || !checksumPattern.test(backupHashes[path]))) throw invalid()
  }
  return { legacy, present }
}

// Validate the complete snapshot before returning the very same bytes to restore.
export async function readVerifiedMigrationBackup(home, version, paths, marker) {
  const { backupId, sourceFingerprint, backupHashes } = marker
  const { legacy, present } = readBackupMetadata(version, paths, marker)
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
  if (fingerprint(version, contents, legacy) !== sourceFingerprint) {
    throw new MigrationBackupIntegrityError('Desktop migration backup metadata is invalid')
  }
  // Old 4.1 fingerprints treated a missing file and an empty file identically.
  // Only entries whose absence was explicitly recorded may remove live files.
  if (legacy) for (const [path, bytes] of contents) if (bytes === undefined) contents.delete(path)
  return contents
}

export { createDesktopStartupMigrations } from './desktop-startup-migrations.mjs'
