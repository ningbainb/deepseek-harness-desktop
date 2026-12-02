import { closeSync, lstatSync, openSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const APPLICATION_ID = 0x44534f31

// Keep one latest journal per file in its original directory. SQLite releases
// the exclusive connection lock automatically if a process exits mid-move.
export async function withMoveOwnership<T>(journalPath: string, run: (db: DatabaseSync) => Promise<T>): Promise<T> {
  const file = join(dirname(journalPath), 'organizer-ownership.sqlite')
  try { closeSync(openSync(file, 'wx', 0o600)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Invalid file organizer ownership database.')
  }
  const { DatabaseSync: Database } = require('node:sqlite') as typeof import('node:sqlite')
  const db = new Database(file)
  try {
    db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
    const app = db.prepare('PRAGMA application_id').get()?.application_id
    if (app === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec(`CREATE TABLE owners (slot TEXT PRIMARY KEY, journal TEXT NOT NULL) WITHOUT ROWID; PRAGMA application_id=${APPLICATION_ID}`)
    } else if (app !== APPLICATION_ID) {
      throw new Error('Invalid file organizer ownership database.')
    }
    db.exec('COMMIT')
    // EXCLUSIVE locking mode keeps the lock across COMMIT, including the
    // interval between publishing ownership and changing filesystem entries.
    return await run(db)
  } catch (error) {
    const code = (error as { errcode?: number }).errcode
    if (code === 5 || code === 6) throw new Error('Another file organization action is running. Try again when it finishes.', { cause: error })
    throw error
  } finally { db.close() }
}
