// @ts-check
import { constants } from 'node:fs'
import { copyFile, link, lstat } from 'node:fs/promises'

/** Publish a complete staged file only where no directory entry exists.
 * @param {string} stagingFile
 * @param {string} target
 * @param {(stagingFile: string, target: string) => Promise<boolean>} [onUnsupported]
 * @returns {Promise<boolean>} whether a new file was created
 */
export async function publishExclusiveFile(stagingFile, target, onUnsupported) {
  try {
    try {
      await link(stagingFile, target)
    } catch (error) {
      const { code } = /** @type {NodeJS.ErrnoException} */ (error)
      // libuv maps Windows ERROR_INVALID_FUNCTION to EISDIR.
      const unsupportedOnWindows = process.platform === 'win32' && code === 'EISDIR' && (await lstat(stagingFile)).isFile()
      if (!unsupportedOnWindows && code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'ENOSYS') throw error
      if (onUnsupported) return await onUnsupported(stagingFile, target)
      // Some removable or network file systems do not support hard links.
      await copyFile(stagingFile, target, constants.COPYFILE_EXCL)
    }
    return true
  } catch (error) {
    if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'EEXIST') return false
    throw error
  }
}
