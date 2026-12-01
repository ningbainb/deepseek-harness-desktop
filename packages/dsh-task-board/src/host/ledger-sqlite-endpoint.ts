import { ledgerDocumentV3Hash, parseLedgerDocumentV3, type TaskLedgerDocumentV3 } from '../core/store-v3.ts'
import { openPrivateSqlite, transaction } from './private-sqlite.ts'

export function openSqliteEndpoint({ path }: { path: string }) {
  const db = openPrivateSqlite(path)
  try {
    transaction(db, () => {
      const current = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (current === 1) return
      if (current !== 0) throw new Error('Unsupported task ledger database')
      db.exec(`
        CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, fields TEXT NOT NULL) STRICT;
        CREATE TABLE ledger_rows (
          kind TEXT NOT NULL, row_key TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY (kind, row_key)
        ) WITHOUT ROWID, STRICT;
        CREATE INDEX ledger_order ON ledger_rows(kind, position);
        PRAGMA user_version = 1;
      `)
    })
  } catch (error) { db.close(); throw error }

  const readMetadata = db.prepare('SELECT revision, fields FROM ledger WHERE id = 1')
  const ordered = db.prepare('SELECT payload FROM ledger_rows WHERE kind = ? ORDER BY position')
  const rowKeys = db.prepare('SELECT row_key FROM ledger_rows WHERE kind = ?')
  const deleteRow = db.prepare('DELETE FROM ledger_rows WHERE kind = ? AND row_key = ?')
  const put = db.prepare(`
    INSERT INTO ledger_rows (kind, row_key, position, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(kind, row_key) DO UPDATE SET position = excluded.position, payload = excluded.payload
    WHERE position <> excluded.position OR payload <> excluded.payload
  `)

  function read(): TaskLedgerDocumentV3 | undefined {
    const meta = readMetadata.get()
    if (!meta) return undefined
    const values = (kind: string) => ordered.all(kind).map(row => JSON.parse(String(row.payload)) as unknown)
    const document = parseLedgerDocumentV3(JSON.stringify({
      ...JSON.parse(String(meta.fields)), revision: Number(meta.revision),
      projects: values('projects'), tasks: values('tasks'), evidences: values('evidences'),
    }))
    if (!document) throw new Error('Invalid task ledger database')
    return document
  }

  function syncRows<T>(kind: string, values: T[], keyFor: (value: T) => string): void {
    const known = new Set(rowKeys.all(kind).map(row => String(row.row_key)))
    const occurrences = new Map<string, number>()
    values.forEach((value, position) => {
      const id = keyFor(value)
      const occurrence = occurrences.get(id) ?? 0
      occurrences.set(id, occurrence + 1)
      // Old ledgers can contain duplicate raw IDs. Preserve them as distinct records.
      const key = JSON.stringify([id, occurrence])
      put.run(kind, key, position, JSON.stringify(value))
      known.delete(key)
    })
    for (const obsolete of known) deleteRow.run(kind, obsolete)
  }

  return {
    dispatch(operation: string, args: readonly unknown[]) {
      if (operation === 'revision') {
        const current = readMetadata.get()
        return current && Number(current.revision)
      }
      if (operation === 'load') {
        db.exec('BEGIN')
        try {
          const document = read()
          db.exec('COMMIT')
          return document
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      if (operation !== 'publish') throw new Error('Invalid task ledger operation')
      const [expected, input] = args as [number | undefined, TaskLedgerDocumentV3]
      return transaction(db, () => {
        const current = readMetadata.get()
        const actual = current && Number(current.revision)
        if (actual !== expected) throw Object.assign(new Error('Task ledger revision changed'), { code: 'task-ledger-conflict' })
        const { projects, tasks, evidences, revision, ...fields } = input
        syncRows('projects', projects, row => row.id)
        syncRows('tasks', tasks, row => row.id)
        syncRows('evidences', evidences, row => row.evidenceId)
        db.prepare('INSERT OR REPLACE INTO ledger VALUES (1, ?, ?)').run(revision, JSON.stringify(fields))
        const verified = read()
        if (!verified || ledgerDocumentV3Hash(verified) !== ledgerDocumentV3Hash(input)) {
          throw new Error('Task ledger database verification failed')
        }
      })
    },
    close() { db.close() },
  }
}
