import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { runOrderedFileTransaction } from './atomic-write-adapter.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'

export class RestoreProfileConflict extends Error {}
export class InvalidProfileFile extends Error {}
export const STAGED_PROFILE_CONFLICT = 'PLUGIN_STAGED_CONFIGURATION_CHANGED'

export function hasStagedProfileConflict(error) {
  const pending = [error]
  const visited = new Set()
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === null || typeof current !== 'object' || visited.has(current)) continue
    if (current.code === STAGED_PROFILE_CONFLICT) return true
    visited.add(current)
    pending.push(current.cause)
    if (current instanceof AggregateError) pending.push(...current.errors)
  }
  return false
}

/** Serialize profile publications and keep the result once the writer has finished. */
export function runProfileManifestPublication(profileDir, publish, onLockCleanupError) {
  return runOrderedFileTransaction(join(profileDir, 'package.json'), publish, {
    isCommitted: () => true,
    onLockCleanupError,
  })
}

export async function captureProfileSnapshot(profileDir) {
  return Object.freeze({
    manifest: await fs.readFile(join(profileDir, 'package.json'), 'utf8'),
    lock: await readFileIfPresent(join(profileDir, 'pnpm-lock.yaml'), 'utf8'),
  })
}

/** Read both files under the same lock used to publish the profile. */
export function readPublishedProfileSnapshot(profileDir) {
  return runOrderedFileTransaction(join(profileDir, 'package.json'),
    () => captureProfileSnapshot(profileDir), { createParent: false })
}

/** Inspect the entry itself, including links whose targets are missing. */
export async function lstatIfPresent(path, options) {
  try {
    return await fs.lstat(path, options)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

export async function directoryIdentity(path) {
  const info = await lstatIfPresent(path, { bigint: true })
  if (!info?.isDirectory() || info.ino === 0n) return undefined
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

/** Count the directory entry even when its link target is missing. */
export async function pathExists(path) {
  return (await lstatIfPresent(path)) !== undefined
}

/** Read activation bytes after checking the directory entry. Optional reads tolerate only a missing file. */
export async function readRegularProfileFile(path, invalidFileMessage, optional = false) {
  try {
    const entry = await fs.lstat(path)
    if (!entry.isFile() || entry.isSymbolicLink()) throw new InvalidProfileFile(invalidFileMessage)
    return await fs.readFile(path)
  } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Flush directory changes where the filesystem supports it after a journal write or rename. */
export async function syncDirectory(path) {
  let handle
  try {
    handle = await fs.open(path, 'r')
    await handle.sync()
  } catch (error) {
    if (!['EINVAL', 'EPERM', 'EISDIR', 'UNKNOWN'].includes(error?.code)) throw error
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Flush a replacement, optionally recheck the target, then publish it with a single rename. */
export async function publishProfileFile(path, content, { mode, exactMode = false, check } = {}) {
  const temporary = path + '.tmp-' + randomUUID()
  const handle = await fs.open(temporary, 'wx', mode)
  try {
    try {
      await handle.writeFile(content)
      if (exactMode && mode !== undefined) await handle.chmod(mode)
      await handle.sync()
    } catch (error) {
      await handle.close().catch(() => {})
      throw error
    }
    await handle.close()
    await check?.()
    await fs.rename(temporary, path)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/** Under the caller's profile lock, refuse to replace bytes that changed while staging. */
export async function writeCheckedProfileFile(path, content, expected, { invalidFileMessage, conflictMessage }) {
  async function check() {
    const current = await readRegularProfileFile(path, invalidFileMessage, true)
    const unchanged = current === undefined ? expected === undefined : expected !== undefined && current.equals(expected)
    if (!unchanged) throw new Error(conflictMessage)
  }
  await check()
  await publishProfileFile(path, content, { mode: 0o600, check })
}

/** Replace a regular file and flush its directory for transaction recovery. */
export async function writeDurableProfileFile(path, content, mode) {
  await publishProfileFile(path, content, { mode, exactMode: true })
  await syncDirectory(dirname(path))
}
