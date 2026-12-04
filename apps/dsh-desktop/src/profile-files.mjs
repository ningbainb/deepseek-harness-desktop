import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { runOrderedFileTransaction } from './atomic-write-adapter.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'

export class RestoreProfileConflict extends Error {}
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
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(invalidFileMessage)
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

/** Replace a regular file with durable bytes without first displacing the old entry. */
export async function writeDurableProfileFile(path, content, mode) {
  const temporary = path + '.tmp-' + randomUUID()
  const handle = await fs.open(temporary, 'wx', mode)
  try {
    try {
      await handle.writeFile(content)
      if (mode !== undefined) await handle.chmod(mode)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(temporary, path)
    await syncDirectory(dirname(path))
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}
