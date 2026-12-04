import { rm } from 'node:fs/promises'
import { runOrderedFileOperation, runOrderedFileTransaction, withWritableFileLock, writePrivateJson } from './atomic-write-adapter.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'
import { validUpdateDiagnostic } from './update-diagnostics.mjs'

const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/u

function validVersion(value) {
  return typeof value === 'string' && VERSION_PATTERN.test(value)
}

function matchesReceiptDiagnostic(update, sourceVersion, targetVersion) {
  return validUpdateDiagnostic(update) && update.source_version === sourceVersion && update.target_version === targetVersion
}

function normalizeReceipt(value) {
  if (
    value === null
    || typeof value !== 'object'
    || Array.isArray(value)
    || ![1, 2].includes(value.schemaVersion)
    || Object.keys(value).length !== (value.schemaVersion === 2 ? 6 : 5)
    || (value.schemaVersion === 2 && !matchesReceiptDiagnostic(value.update, value.sourceVersion, value.targetVersion))
    || value.phase !== 'install-requested'
    || !validVersion(value.sourceVersion)
    || !validVersion(value.targetVersion)
    || value.sourceVersion === value.targetVersion
    || typeof value.updatedAt !== 'string'
    || !Number.isFinite(Date.parse(value.updatedAt))
  ) return undefined
  return Object.freeze({ ...value })
}

async function readReceiptFile(path) {
  try {
    return await readFileIfPresent(path, 'utf8')
  } catch {
    return undefined
  }
}

function parseReceipt(text) {
  if (text === undefined) return undefined
  try {
    return normalizeReceipt(JSON.parse(text))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

export class UpdateAnalyticsReceiptStore {
  #onLockCleanupError

  constructor({ path, now = () => new Date(), onLockCleanupError } = {}) {
    if (typeof path !== 'string' || path.length === 0 || typeof now !== 'function') {
      throw new TypeError('update analytics receipt path and clock are required')
    }
    this.path = path
    this.now = now
    this.#onLockCleanupError = onLockCleanupError
  }

  recordInstallRequested({ sourceVersion, targetVersion, update } = {}) {
    if (!validVersion(sourceVersion) || !validVersion(targetVersion) || sourceVersion === targetVersion) {
      return Promise.reject(new TypeError('update analytics receipt version is invalid'))
    }
    return runOrderedFileTransaction(this.path, async path => {
      const updatedAt = this.now()
      if (!(updatedAt instanceof Date) || !Number.isFinite(updatedAt.valueOf())) {
        throw new TypeError('update analytics receipt clock is invalid')
      }
      const hasDiagnostic = matchesReceiptDiagnostic(update, sourceVersion, targetVersion)
      await writePrivateJson(path, {
        schemaVersion: hasDiagnostic ? 2 : 1,
        sourceVersion,
        targetVersion,
        phase: 'install-requested',
        updatedAt: updatedAt.toISOString(),
        ...(hasDiagnostic ? { update } : {}),
      })
      return true
    }, { dirMode: 0o700, isCommitted: Boolean, onLockCleanupError: this.#onLockCleanupError })
  }

  consumeCompleted(currentVersion, { withReceipt = false } = {}) {
    if (!validVersion(currentVersion)) return Promise.resolve(false)
    return runOrderedFileOperation(this.path, async path => {
      const text = await readReceiptFile(path)
      const receipt = parseReceipt(text)
      if (receipt?.targetVersion !== currentVersion) return false
      // A concurrent install may publish a different receipt for the same version.
      return withWritableFileLock(path, async () => {
        if (await readReceiptFile(path) !== text) return false
        await rm(path, { force: true })
        return withReceipt ? receipt : true
      }, { createParent: false, isCommitted: Boolean, onLockCleanupError: this.#onLockCleanupError })
    })
  }
}
