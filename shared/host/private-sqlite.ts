import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' }

function verifyDatabaseFiles(path: string): boolean {
  let existing = false
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    try {
      const stat = lstatSync(path + suffix)
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid local database file')
      if (!suffix) existing = true
    } catch (error) {
      if (!missing(error)) throw error
    }
  }
  return existing
}

export function openPrivateSqlite(path: string): DatabaseSync {
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!lstatSync(directory).isDirectory()) throw new Error('Invalid local database directory')
  const file = join(realpathSync(directory), basename(path))
  if (!verifyDatabaseFiles(file)) {
    try { closeSync(openSync(file, 'wx', 0o600)) }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error }
    verifyDatabaseFiles(file)
  }
  if (process.platform !== 'win32') chmodSync(file, 0o600)
  const { DatabaseSync: Database } = require('node:sqlite') as typeof import('node:sqlite')
  const db = new Database(file)
  try {
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new Error('Invalid local database')
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA cache_size = -1024')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
