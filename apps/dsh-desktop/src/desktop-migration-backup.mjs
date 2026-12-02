import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readFileIfPresent } from './read-file-if-present.mjs'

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
  const backupHashes = {}
  for (const [path, bytes] of contents) {
    if (bytes === undefined) continue
    const file = join(home, 'community', 'backups', version, backupId, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, bytes, { mode: 0o600 })
    backupHashes[path] = checksum(bytes)
  }
  return { contents, metadata: { sourceFingerprint, backupId, presentFiles: Object.keys(backupHashes), backupHashes } }
}

// Validate the complete snapshot before returning the very same bytes to restore.
export async function readVerifiedMigrationBackup(home, version, paths, marker) {
  const { backupId, sourceFingerprint, presentFiles, backupHashes } = marker
  const invalid = () => new Error('Desktop migration backup metadata is invalid')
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
  const root = join(home, 'community', 'backups', version, backupId)
  const contents = new Map()
  for (const path of paths) {
    const bytes = legacy || present.has(path) ? await readFileIfPresent(join(root, path)) : undefined
    if (present?.has(path)) {
      if (bytes === undefined) throw new Error('Desktop migration backup is incomplete')
      if (checksum(bytes) !== backupHashes[path]) throw new Error('Desktop migration backup checksum mismatch')
    }
    contents.set(path, bytes)
  }
  if (fingerprint(version, contents, legacy) !== sourceFingerprint) throw invalid()
  // Old 4.1 fingerprints treated a missing file and an empty file identically.
  // Only entries whose absence was explicitly recorded may remove live files.
  if (legacy) for (const [path, bytes] of contents) if (bytes === undefined) contents.delete(path)
  return contents
}
