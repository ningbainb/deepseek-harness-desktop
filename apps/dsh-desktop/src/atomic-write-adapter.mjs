import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { runBestEffort } from './best-effort-events.mjs'
import { runOrderedFileOperation } from './ordered-file-operation.mjs'

export { runOrderedFileOperation, withFileLock, writeFileAtomic }

async function replaceFile(path, content, options) {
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

/** Keep the operation error, or a caller-acknowledged result, if SDK cleanup fails. */
export async function withWritableFileLock(path, perform, {
  dirMode, createParent = true, signal, withLock = withFileLock, isCommitted, onLockCleanupError,
} = {}) {
  signal?.throwIfAborted()
  if (createParent) await mkdir(dirname(path), { recursive: true, mode: dirMode })
  let outcome
  try {
    return await withLock(path, async () => {
      try {
        const value = await perform(path)
        outcome = { ok: true, value }
        return value
      } catch (error) {
        outcome = { ok: false, error }
        throw error
      }
    }, { signal })
  } catch (error) {
    if (!outcome) throw error
    if (outcome.ok || !Object.is(error, outcome.error)) {
      runBestEffort(() => onLockCleanupError?.(error))
    }
    if (!outcome.ok) throw outcome.error
    if (isCommitted?.(outcome.value)) return outcome.value
    throw error
  }
}

/** Run a state transition in request order under the same lock across processes. */
export async function runOrderedFileTransaction(path, perform, options) {
  const lockOptions = { ...options }
  const { signal } = lockOptions
  const locked = absolute => withWritableFileLock(absolute, perform, lockOptions)
  if (!signal) return runOrderedFileOperation(path, locked)
  if (signal.aborted) throw signal.reason

  // Let a queued caller leave immediately while keeping its place until prior writes settle.
  // Once the operation starts, the SDK and the caller own cancellation and commit semantics.
  const abort = Promise.withResolvers()
  const listener = addAbortListener(signal, () => abort.reject(signal.reason))
  try {
    const operation = runOrderedFileOperation(path, absolute => {
      listener[Symbol.dispose]()
      return locked(absolute)
    })
    return await Promise.race([operation, abort.promise])
  } finally {
    listener[Symbol.dispose]()
  }
}

/** Publish whole-file replacements to the same path in Desktop request order. */
export function writeOrderedFileAtomic(path, content, options = { mode: 0o666 }) {
  return runOrderedFileOperation(path, absolute => replaceFile(absolute, content, options))
}

function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Use the desktop's historical fs.writeFile and mkdir permissions unless a caller selects a private policy. */
export function writeJsonAtomic(path, value, options = { mode: 0o666 }) {
  return writeFileAtomic(path, serializeJson(value), options)
}

export function writeOrderedJsonAtomic(path, value, options) {
  return writeOrderedFileAtomic(path, serializeJson(value), options)
}

export function writePrivateJson(path, value) {
  return writeJsonAtomic(path, value, { mode: 0o600, dirMode: 0o700 })
}
