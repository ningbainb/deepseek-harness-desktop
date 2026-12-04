/**
 * Preserve an operation's error or committed result when releasing its lock fails.
 * @template T
 * @param {(run: () => Promise<T>) => Promise<T>} lock
 * @param {() => T | Promise<T>} perform
 * @param {{ isCommitted?: (value: T) => boolean, onLockCleanupError?: (error: unknown) => unknown }} [options]
 * @returns {Promise<T>}
 */
export async function keepFileLockReceipt(lock, perform, { isCommitted, onLockCleanupError } = {}) {
  let outcome
  try {
    return await lock(async () => {
      try {
        const value = await perform()
        outcome = { ok: true, value }
        return value
      } catch (error) {
        outcome = { ok: false, error }
        throw error
      }
    })
  } catch (error) {
    if (!outcome) throw error
    if (onLockCleanupError && (outcome.ok || !Object.is(error, outcome.error))) {
      try { void Promise.resolve(onLockCleanupError(error)).catch(() => {}) } catch { /* Diagnostic only. */ }
    }
    if (!outcome.ok) throw outcome.error
    if (isCommitted?.(outcome.value)) return outcome.value
    throw error
  }
}
