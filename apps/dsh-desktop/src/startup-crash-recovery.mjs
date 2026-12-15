import { desktopProfileDirectory } from './desktop-profile-identity.mjs'
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdtemp, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { runOrderedFileTransaction, writeFileAtomic } from './atomic-write-adapter.mjs'
import { DESKTOP_DATA_LOCATION_FILE, parseDesktopDataLocation } from './desktop-data-location-schema.mjs'
import { listMigrationSettingsBackups } from './desktop-migration-backup.mjs'
import { SKIN_CENTER_ACTIVE_FILENAME } from './desktop-profile-patch-contract.mjs'
import { lstatIfPresent } from './profile-files.mjs'
import { publishExclusiveFile } from './publish-exclusive-file.mjs'

const BACKUP_INFIXES = Object.freeze(['.bak-', '.backup-', '.previous-'])

/**
 * Sudden power loss on NTFS commonly leaves zero-byte or all-NUL files behind.
 */
export function isPowerLossCorruptBytes(bytes) {
  if (!bytes || bytes.length === 0) return true
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) return false
  }
  return true
}

export function isValidJsonObjectBytes(bytes) {
  if (isPowerLossCorruptBytes(bytes)) return false
  try {
    const text = Buffer.from(bytes).toString('utf8')
    if (text.includes('\0')) return false
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    return false
  }
}

export function isValidYamlBytes(bytes) {
  if (isPowerLossCorruptBytes(bytes)) return false
  try {
    const text = Buffer.from(bytes).toString('utf8')
    if (text.includes('\0')) return false
    parseYaml(text)
    return true
  } catch {
    return false
  }
}

async function listSiblingBackups(targetPath, listings) {
  const dir = dirname(targetPath)
  const base = basename(targetPath)
  let entries
  try {
    // Share only this startup's missing-file discovery. Each candidate is
    // independently checked again under the existing publication guard.
    const pending = listings?.get(dir) ?? readdir(dir, { withFileTypes: true })
    listings?.set(dir, pending)
    entries = await pending
  } catch {
    listings?.delete(dir)
    return []
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!BACKUP_INFIXES.some(infix => entry.name.startsWith(`${base}${infix}`))) continue
    const fullPath = join(dir, entry.name)
    try {
      const info = await lstat(fullPath)
      if (!info.isFile() || info.isSymbolicLink()) continue
      candidates.push({ path: fullPath, name: entry.name, info, consume: true })
    } catch {
      // Ignore vanished entries.
    }
  }
  candidates.sort((left, right) => right.info.mtimeMs - left.info.mtimeMs)
  return candidates
}

async function resolveExtraBackups(extraPaths) {
  const resolved = []
  for (const cand of extraPaths) {
    const { path, verify } = typeof cand === 'string' ? { path: cand } : cand
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink()) continue
      resolved.push({ path, name: basename(path), info, consume: false, verify })
    } catch {
      // Ignore missing paths.
    }
  }
  resolved.sort((left, right) => right.info.mtimeMs - left.info.mtimeMs)
  return resolved
}

async function* recoveryCandidates(targetPath, extraBackupPaths, listings) {
  yield* await listSiblingBackups(targetPath, listings)
  const paths = typeof extraBackupPaths === 'function' ? await extraBackupPaths() : extraBackupPaths
  yield* await resolveExtraBackups(paths)
}

function sameFileVersion(before, after) {
  if (!before || !after) return before === after
  return after.isFile() && before.dev === after.dev && before.ino === after.ino
    && before.size === after.size && before.mode === after.mode
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
}

async function readSameFile(path, info) {
  if (!info?.isFile() || !sameFileVersion(info, await lstatIfPresent(path))) return undefined
  try {
    const bytes = await readFile(path)
    return sameFileVersion(info, await lstatIfPresent(path)) ? bytes : undefined
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

async function matchesFile(path, info, bytes) {
  if (!info) return !await lstatIfPresent(path)
  // Coarse filesystem times can hide a same-size overwrite.
  return (await readSameFile(path, info))?.equals(bytes) === true
}

async function publishBackup(targetPath, bytes, mode, previousMode) {
  // Windows cannot replace a read-only target in place. Restore that flag if the replacement fails.
  const readOnly = process.platform === 'win32' && previousMode !== undefined && !(previousMode & 0o200)
  if (readOnly) await chmod(targetPath, previousMode | 0o200)
  try {
    await writeFileAtomic(targetPath, bytes, { mode })
  } catch (error) {
    if (readOnly) await chmod(targetPath, previousMode)
    throw error
  }
}

async function publishMissingBackup(target, bytes, mode, stillCurrent) {
  const directory = await mkdtemp(join(dirname(target), '.dsh-recovery-'))
  const staging = join(directory, 'recovered')
  try {
    await writeFile(staging, bytes, { flag: 'wx', mode })
    if (!await stillCurrent()) return false
    return await publishExclusiveFile(staging, target, async (source, destination) => {
      // An interrupted copy could leave nonzero invalid settings that the
      // next boot would skip. Rename the complete file under the target lock.
      if (!await stillCurrent()) return false
      await rename(source, destination)
      return true
    })
  } finally {
    await unlink(staging).catch(() => {})
    await rmdir(directory).catch(() => {})
  }
}

/**
 * Inspect one critical Desktop state file. If it is missing or damaged by an
 * interrupted write / sudden power loss, restore a valid sibling atomic-write
 * backup first; otherwise optionally quarantine corrupt bytes aside as
 * `.corrupt-<ts>` so Desktop rebuilds clean defaults without blocking boot.
 */
export async function recoverAtomicWriteBackup(targetPath, {
  validate = isValidJsonObjectBytes,
  quarantineIfCorrupt = false,
  quarantinePowerLoss = true,
  onlyRecoverPowerLossBytes = false,
  canPublish,
  extraBackupPaths = [],
  listings,
  now = Date.now,
} = {}) {
  let currentFile
  let currentBytes
  try {
    const info = await lstat(targetPath)
    if (info.isSymbolicLink()) return { action: 'skipped-symlink' }
    if (!info.isFile()) return { action: 'skipped-non-file' }
    currentFile = info
    currentBytes = await readSameFile(targetPath, currentFile)
    if (currentBytes === undefined) return { action: 'unchanged' }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    if (currentFile) return { action: 'unchanged' }
  }

  if (currentFile) {
    const powerLossBytes = isPowerLossCorruptBytes(currentBytes)
    if (onlyRecoverPowerLossBytes) {
      if (!powerLossBytes) return { action: 'intact' }
    } else if (!powerLossBytes && validate(currentBytes)) {
      return { action: 'intact' }
    }
  }

  let verified
  for await (const candidate of recoveryCandidates(targetPath, extraBackupPaths, currentFile ? undefined : listings)) {
    const bytes = await readSameFile(candidate.path, candidate.info).catch(() => undefined)
    if (bytes === undefined || !validate(bytes)) continue
    try {
      if (candidate.verify && !await candidate.verify(bytes)) continue
    } catch {
      continue
    }
    const observedInfo = await lstatIfPresent(candidate.path)
    const observedBytes = await readSameFile(candidate.path, observedInfo).catch(() => undefined)
    if (observedBytes === undefined) continue
    // Hold the validated bytes independently of changes during validation,
    // but defer if the backup is refreshed while waiting for publication.
    verified = { candidate, bytes, observedInfo, observedBytes }
    break
  }

  const quarantine = currentFile && ((quarantinePowerLoss && isPowerLossCorruptBytes(currentBytes)) || quarantineIfCorrupt)
  if (!verified && !quarantine) return { action: 'unchanged' }

  return runOrderedFileTransaction(targetPath, async target => {
    // Validate ownership before looking at the directory entry, since the
    // ownership check may itself wait on other writers.
    const stillCurrent = async () => (!canPublish || await canPublish())
      && (!verified || await matchesFile(verified.candidate.path, verified.observedInfo, verified.observedBytes))
      && await matchesFile(target, currentFile, currentBytes)
    if (!verified) {
      const archive = `${target}.corrupt-${now()}`
      const destination = await lstatIfPresent(archive) ? `${archive}-${randomUUID()}` : archive
      if (!await stillCurrent()) return { action: 'unchanged' }
      await rename(target, destination)
      return { action: 'quarantined' }
    }
    const { candidate, bytes } = verified
    if (!await stillCurrent()) return { action: 'unchanged' }
    const mode = candidate.info.mode & 0o777
    if (currentFile) {
      const previousMode = currentFile.mode & 0o777
      await writeFile(`${target}.corrupt-${now()}`, currentBytes, { flag: 'wx', mode: previousMode })
      if (!await stillCurrent()) return { action: 'unchanged' }
      await publishBackup(target, bytes, mode, previousMode)
    } else if (!await publishMissingBackup(target, bytes, mode, stillCurrent)) {
      return { action: 'unchanged' }
    }
    if (candidate.consume && await matchesFile(candidate.path, candidate.info, bytes).catch(() => false)) {
      // A refreshed or temporarily busy backup remains available.
      await unlink(candidate.path).catch(() => {})
    }
    return { action: 'restored-backup', backup: candidate.name }
  }, {
    createParent: !canPublish,
    isCommitted: result => result.action === 'restored-backup' || result.action === 'quarantined',
  }).catch(error => {
    if (canPublish && error?.code === 'ENOENT') return { action: 'unchanged' }
    throw error
  })
}

/**
 * Self-heal interrupted atomic writes and NTFS zero-byte / all-NUL corruptions
 * across Desktop `userData` and `dshHome` before startup reads them.
 * Never deletes user data; corrupt files are preserved beside originals.
 */
export async function recoverPowerLossStartupState({
  userData,
  dshHome,
  log = () => {},
  now = Date.now,
} = {}) {
  const restored = []
  const quarantined = []
  const targets = []

  if (typeof userData === 'string' && userData.length > 0) {
    targets.push({
      label: DESKTOP_DATA_LOCATION_FILE,
      path: join(userData, DESKTOP_DATA_LOCATION_FILE),
      validate: bytes => {
        try {
          parseDesktopDataLocation(bytes.toString('utf8'))
          return true
        } catch {
          return false
        }
      },
      onlyRecoverPowerLossBytes: true,
      quarantineIfCorrupt: false,
    })
    for (const name of [
      'desktop-data-migration.json',
      'desktop-preferences.json',
      'window-state.json',
      'settings-window-state.json',
      'update-check-state.json',
      'update-channel-preferences.json',
      'star-prompt-state.json',
      'release-guide-state.json',
      'dock-nudge-state.json',
      'terminal-shell-preferences.json',
      'product-analytics-state.json',
      'update-analytics-receipt.json',
    ]) {
      targets.push({
        label: name,
        path: join(userData, name),
        validate: isValidJsonObjectBytes,
        quarantineIfCorrupt: true,
      })
    }
  }

  if (typeof dshHome === 'string' && dshHome.length > 0) {
    const profilePath = desktopProfileDirectory('.')
    for (const rel of [
      join(profilePath, '.desktop-managed-packages.json'),
      join(profilePath, '.dsh-desktop-links.json'),
      join(profilePath, '.dsh-desktop-runtime.json'),
      'desktop-control-center.json',
      SKIN_CENTER_ACTIVE_FILENAME,
    ]) {
      targets.push({
        label: rel,
        path: join(dshHome, rel),
        validate: isValidJsonObjectBytes,
        quarantineIfCorrupt: true,
      })
    }
    targets.push({
      label: join(profilePath, 'package.json'),
      path: join(desktopProfileDirectory(dshHome), 'package.json'),
      validate: isValidJsonObjectBytes,
      onlyRecoverPowerLossBytes: true,
      quarantineIfCorrupt: false,
    })
    targets.push({
      label: 'settings.yaml',
      path: join(dshHome, 'settings.yaml'),
      validate: isValidYamlBytes,
      onlyRecoverPowerLossBytes: true,
      quarantineIfCorrupt: false,
      extraBackupPaths: () => listMigrationSettingsBackups(dshHome),
    })
    for (const rel of ['cordis.patch.yml', join(profilePath, 'cordis.patch.yml')]) {
      targets.push({
        label: rel,
        path: join(dshHome, rel),
        validate: isValidYamlBytes,
        onlyRecoverPowerLossBytes: true,
        quarantineIfCorrupt: false,
      })
    }
  }

  const listings = new Map()
  const inspect = async target => {
    try {
      return await recoverAtomicWriteBackup(target.path, {
        validate: target.validate,
        quarantineIfCorrupt: target.quarantineIfCorrupt,
        onlyRecoverPowerLossBytes: target.onlyRecoverPowerLossBytes,
        extraBackupPaths: target.extraBackupPaths,
        now, listings,
      })
    } catch (error) {
      return { action: 'skipped', name: error instanceof Error ? error.name : 'unknown' }
    }
  }
  // Independent state files use separate transaction locks. Keep I/O bounded
  // and publish the recovery report in its original deterministic order.
  for (let offset = 0; offset < targets.length; offset += 4) {
    const batch = targets.slice(offset, offset + 4)
    const results = await Promise.all(batch.map(inspect))
    for (const [index, result] of results.entries()) {
      const target = batch[index]
      if (result.action === 'restored-backup') {
        restored.push(target.label)
        log(`[startup-recovery] restored ${target.label} from ${result.backup}`)
      } else if (result.action === 'quarantined') {
        quarantined.push(target.label)
        log(`[startup-recovery] quarantined power-loss-corrupt ${target.label}`)
      } else if (result.action === 'skipped') {
        log(`[startup-recovery] skipped ${target.label}: ${result.name}`)
      }
    }
  }

  return Object.freeze({ restored, quarantined })
}
