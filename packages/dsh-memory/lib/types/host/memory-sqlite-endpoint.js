import { assertMemorySnapshot, normalizeMemorySnapshot } from "../core/schema.js";
import { findRecallRecord, summarizeRecall } from "../core/recall.js";
import { memoryIndexGeneration } from "../memory-index-generation.js";
import { openPrivateSqlite, transaction } from "./private-sqlite.js";
import { initializeTurnQueue, openTurnQueue } from "./turn-queue-sqlite.js";
export function openSqliteEndpoint({ path, principal }) {
    const db = openPrivateSqlite(path);
    try {
        transaction(db, () => {
            const current = Number(db.prepare('PRAGMA user_version').get()?.user_version);
            if (current === 0) {
                db.exec(`CREATE TABLE memory_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
          PRAGMA user_version = 1;`);
            }
            else if (current !== 1)
                throw new Error('Unsupported memory database');
            // Leave the v1 snapshot readable by the previous Desktop build.
            db.exec(`CREATE TABLE IF NOT EXISTS memory_deletion_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_turn_confirmation_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;`);
            initializeTurnQueue(db);
        });
    }
    catch (error) {
        db.close();
        throw error;
    }
    const read = db.prepare('SELECT revision, payload FROM memory_snapshot WHERE id = 1');
    const readRevision = db.prepare('SELECT revision FROM memory_snapshot WHERE id = 1');
    const readDeleted = db.prepare('SELECT digest FROM memory_deletion_v1 WHERE digest IN (SELECT value FROM json_each(?))');
    const recordDeletion = db.prepare('INSERT OR IGNORE INTO memory_deletion_v1 (digest) VALUES (?)');
    const confirmation = db.prepare('SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?');
    const recordConfirmation = db.prepare('INSERT OR IGNORE INTO memory_turn_confirmation_v1 (digest) VALUES (?)');
    const turnQueue = openTurnQueue(db, principal, digest => confirmation.get(digest) !== undefined);
    return {
        dispatch(operation, args) {
            if (operation === 'turn-retention')
                return turnQueue.policy();
            if (operation === 'set-turn-retention')
                return turnQueue.setRetention(args[0] === true);
            if (operation === 'read-turn-queue')
                return turnQueue.snapshot(Number(args[0]));
            if (operation === 'retain-turn-candidate')
                return turnQueue.retain(...args);
            if (operation === 'discard-turn-candidate')
                return turnQueue.discard(String(args[0]));
            if (operation === 'dismiss-turn-candidate')
                return turnQueue.dismiss(...args);
            if (operation === 'has-confirmed-turn' || operation === 'has-reviewed-turn') {
                const [digest] = args;
                // A user can dismiss a suggestion before creating their first memory.
                if (operation === 'has-reviewed-turn' && turnQueue.wasDismissed(digest))
                    return { value: true };
                if (!readRevision.get())
                    return undefined;
                return { value: confirmation.get(digest) !== undefined };
            }
            if (operation === 'read' || operation === 'recall' || operation === 'read-record') {
                const row = read.get();
                if (!row)
                    return undefined;
                const snapshot = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal);
                if (operation === 'recall') {
                    const [query] = args;
                    const indexed = query.indexed !== undefined && memoryIndexGeneration(snapshot).revision === query.indexed.revision;
                    return { value: summarizeRecall(snapshot.items, query, indexed) };
                }
                if (operation === 'read-record') {
                    const [query, id, updatedAt] = args;
                    return { value: findRecallRecord(snapshot.items, query, id, updatedAt) };
                }
                const [checks = []] = args;
                const deletedDigests = checks.length ? readDeleted.all(JSON.stringify(checks)).map(row => String(row.digest)) : [];
                return { revision: Number(row.revision), snapshot, deletedDigests };
            }
            if (operation !== 'write')
                throw new Error('Invalid memory database operation');
            const [expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn] = args;
            assertMemorySnapshot(snapshot, principal);
            return transaction(db, () => {
                const stored = readRevision.get()?.revision;
                const actual = stored === undefined ? undefined : Number(stored);
                if (actual !== expected)
                    throw Object.assign(new Error('Memory was updated'), { code: 'write-conflict' });
                const revision = (actual ?? 0) + 1;
                if (pendingTurn && (!confirmedTurnDigests[0] || !turnQueue.take(pendingTurn.id, confirmedTurnDigests[0], pendingTurn.now))) {
                    throw Object.assign(new Error('Turn suggestion is unavailable'), { code: 'turn-candidate-unavailable' });
                }
                for (const digest of deletedDigests)
                    recordDeletion.run(digest);
                for (const digest of confirmedTurnDigests) {
                    if (turnQueue.wasDismissed(digest)) {
                        throw Object.assign(new Error('Turn suggestion is unavailable'), { code: 'turn-candidate-unavailable' });
                    }
                    if (recordConfirmation.run(digest).changes === 0) {
                        throw Object.assign(new Error('Turn suggestion already confirmed'), { code: 'turn-already-confirmed' });
                    }
                    turnQueue.discardOrigin(digest);
                }
                db.prepare('INSERT OR REPLACE INTO memory_snapshot VALUES (1, ?, ?)').run(revision, JSON.stringify(snapshot));
                return revision;
            });
        },
        close() { db.close(); },
    };
}
