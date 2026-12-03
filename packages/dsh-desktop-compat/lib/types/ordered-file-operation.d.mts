/**
 * Serialize operations on one absolute path. An operation may write directly under its own lock.
 * @template T
 * @param {string} path
 * @param {(absolute: string) => T | Promise<T>} perform
 * @returns {Promise<T>}
 */
export function runOrderedFileOperation<T>(path: string, perform: (absolute: string) => T | Promise<T>): Promise<T>;
