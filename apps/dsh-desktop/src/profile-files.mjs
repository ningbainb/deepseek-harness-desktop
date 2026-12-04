import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { runOrderedFileTransaction } from './atomic-write-adapter.mjs'

export class RestoreProfileConflict extends Error {}

/** Serialize profile publications and keep the result once the writer has finished. */
export function runProfileManifestPublication(profileDir, publish, onLockCleanupError) {
  return runOrderedFileTransaction(join(profileDir, 'package.json'), publish, {
    isCommitted: () => true,
    onLockCleanupError,
  })
}

/** Inspect the entry itself, including links whose targets are missing. */
export async function lstatIfPresent(path) {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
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

/** Publish a complete transaction journal without ever moving the last readable phase out of place. */
export async function writeDurableJournal(path, content) {
  const temporary = path + '.tmp-' + randomUUID()
  const handle = await fs.open(temporary, 'wx')
  try {
    try {
      await handle.writeFile(content)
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
