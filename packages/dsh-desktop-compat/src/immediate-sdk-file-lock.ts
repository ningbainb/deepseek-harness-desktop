import {
  closeSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync,
  type BigIntStats,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { FileLockError, withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { recoverExitedFileLock } from './sdk-file-lock-recovery.mjs'

const pidRecord = String(process.pid) + '\n'
const failedReleases = new Map<string, BigIntStats>()
const linkUnsupported = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

function sameLockFile(current: BigIntStats | undefined, owned: BigIntStats): boolean {
  return Boolean(current?.isFile() && owned.ino !== 0n && current.ino === owned.ino
    && current.dev === owned.dev && current.birthtimeNs === owned.birthtimeNs)
}

function retryRelease(lock: string): void {
  const owned = failedReleases.get(lock)
  if (!owned) return
  try {
    const inspect = () => lstatSync(lock, { bigint: true, throwIfNoEntry: false })
    if (sameLockFile(inspect(), owned) && readFileSync(lock, 'utf8') === pidRecord
      && sameLockFile(inspect(), owned)) {
      rmSync(lock, { force: true })
    }
    failedReleases.delete(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') failedReleases.delete(lock)
    // Keep the receipt after a transient read or removal failure. The next
    // exclusive create still determines whether the lock is available.
  }
}

function release(lock: string, owned?: BigIntStats): void {
  try { rmSync(lock, { force: true }) } catch {
    if (owned && owned.ino !== 0n) failedReleases.set(lock, owned)
    process.emitWarning('Market skin profile lock cleanup failed.', { code: 'DSH_PROFILE_LOCK_CLEANUP' })
  }
}

function publishWithoutLink(lock: string): BigIntStats {
  const handle = openSync(lock, 'wx', 0o600)
  let owned
  let complete = false
  try {
    try {
      owned = fstatSync(handle, { bigint: true })
      writeFileSync(handle, pidRecord, 'utf8')
      complete = true
    } finally {
      closeSync(handle)
    }
    return owned
  } catch (error) {
    release(lock, complete ? owned : undefined)
    throw error
  }
}

function publishLock(lock: string): BigIntStats {
  const record = join(dirname(lock), '.dsh-profile-lock-' + randomUUID())
  const handle = openSync(record, 'wx', 0o600)
  try {
    let owned
    try {
      writeFileSync(handle, pidRecord, 'utf8')
      owned = fstatSync(handle, { bigint: true })
    } finally {
      closeSync(handle)
    }
    try {
      // Publish the complete SDK PID record without overwriting another lock.
      linkSync(record, lock)
      return owned
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EEXIST' || code === 'EPERM' && lstatSync(lock, { throwIfNoEntry: false })) throw error
      // libuv can map Windows ERROR_INVALID_FUNCTION to EISDIR.
      if (!linkUnsupported.has(code ?? '') && !(process.platform === 'win32' && code === 'EISDIR')) throw error
      return publishWithoutLink(lock)
    }
  } finally {
    try { rmSync(record, { force: true }) } catch {
      process.emitWarning('Market skin lock staging cleanup failed.', { code: 'DSH_SKIN_TEMP_CLEANUP' })
    }
  }
}

const pendingRecoveries = new Set<string>()

function recoverAfterContention(paths: readonly string[]): void {
  for (const path of paths) {
    if (pendingRecoveries.has(path)) continue
    pendingRecoveries.add(path)
    void recoverExitedFileLock(path, withFileLock).catch(() => {
      process.emitWarning('Market skin profile lock recovery failed.', { code: 'DSH_PROFILE_LOCK_RECOVERY' })
    }).finally(() => pendingRecoveries.delete(path))
  }
}

/** Acquire the SDK-compatible lock paths in caller order and release them in reverse. */
export function withImmediateSdkFileLocks<T>(
  paths: readonly string[], perform: () => T, { recoverOnContention = true } = {},
): T {
  const targets = paths.map(path => resolve(path))
  const acquired: { lock: string; owned: BigIntStats }[] = []
  try {
    for (const path of targets) {
      const lock = path + '.lock'
      retryRelease(lock)
      try {
        const owned = publishLock(lock)
        acquired.push({ lock, owned })
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        if (code !== 'EEXIST' && !(code === 'EPERM' && lstatSync(lock, { throwIfNoEntry: false }))) throw error
        if (recoverOnContention) recoverAfterContention(targets)
        throw new FileLockError(lock)
      }
    }
    return perform()
  } finally {
    for (const { lock, owned } of acquired.reverse()) release(lock, owned)
  }
}
