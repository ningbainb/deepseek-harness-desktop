import { lstat } from 'node:fs/promises'

/**
 * Ask the SDK to reclaim a departed holder without joining a writer queue.
 * @param {string} path
 * @param {(path: string, run: () => Promise<void>, options: { waitMs: number }) => Promise<void>} withFileLock
 */
export async function recoverExitedFileLock(path, withFileLock) {
  try {
    if (!(await lstat(path + '.lock')).isFile()) return
    // The SDK attempts dead-PID takeover before honoring the zero wait.
    await withFileLock(path, async () => {}, { waitMs: 0 })
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'FILE_LOCK_TIMEOUT') throw error
  }
}
