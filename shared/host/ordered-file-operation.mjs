// @ts-check
import { resolve } from 'node:path'

/** @type {Map<string, Promise<unknown>>} */
const pendingWrites = new Map()

/**
 * Serialize operations on one absolute path. An operation may write directly under its own lock.
 * @template T
 * @param {string} path
 * @param {(absolute: string) => T | Promise<T>} perform
 * @returns {Promise<T>}
 */
export async function runOrderedFileOperation(path, perform) {
  const absolute = resolve(path)
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  const previous = pendingWrites.get(key) ?? Promise.resolve()
  const operation = previous.catch(() => {}).then(() => perform(absolute))
  pendingWrites.set(key, operation)
  try {
    return await operation
  } finally {
    if (pendingWrites.get(key) === operation) pendingWrites.delete(key)
  }
}
