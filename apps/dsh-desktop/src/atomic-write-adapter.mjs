import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

export { withFileLock, writeFileAtomic }

const pendingExports = new Map()

async function replaceExport(path, content, options) {
  // The SDK adds 17 ASCII bytes to the basename. A 255-byte filesystem
  // component can fit that suffix only when the original uses at most 238.
  if (Buffer.byteLength(basename(path)) <= 238) return writeFileAtomic(path, content, options)

  const staging = join(dirname(path), `.dsh-export-${randomUUID()}`)
  try {
    await writeFileAtomic(staging, content, options)
    await rename(staging, path)
  } catch (error) {
    await rm(staging, { force: true }).catch(() => {})
    throw error
  }
}

/** Publish overlapping exports to the same selected path in order, using atomic replacement. */
export async function writeUserSelectedFileAtomic(path, content, options = { mode: 0o666 }) {
  const absolute = resolve(path)
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  const previous = pendingExports.get(key) ?? Promise.resolve()
  const operation = previous.catch(() => {}).then(() => replaceExport(absolute, content, options))
  pendingExports.set(key, operation)
  try {
    await operation
  } finally {
    if (pendingExports.get(key) === operation) pendingExports.delete(key)
  }
}

/** Use the desktop's historical fs.writeFile and mkdir permissions unless a caller selects a private policy. */
export function writeJsonAtomic(path, value, options = { mode: 0o666 }) {
  return writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, options)
}

export function writePrivateJson(path, value) {
  return writeJsonAtomic(path, value, { mode: 0o600, dirMode: 0o700 })
}
