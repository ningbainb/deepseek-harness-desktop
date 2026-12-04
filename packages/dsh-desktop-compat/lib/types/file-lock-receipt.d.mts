/**
 * Preserve an operation's error or committed result when releasing its lock fails.
 * @template T
 * @param {(run: () => Promise<T>) => Promise<T>} lock
 * @param {() => T | Promise<T>} perform
 * @param {{ isCommitted?: (value: T) => boolean, onLockCleanupError?: (error: unknown) => unknown }} [options]
 * @returns {Promise<T>}
 */
export function keepFileLockReceipt<T>(lock: (run: () => Promise<T>) => Promise<T>, perform: () => T | Promise<T>, { isCommitted, onLockCleanupError }?: {
    isCommitted?: (value: T) => boolean;
    onLockCleanupError?: (error: unknown) => unknown;
}): Promise<T>;
