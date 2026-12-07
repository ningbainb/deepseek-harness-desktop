import { createHash } from 'node:crypto';
import { assertMemoryItem, MAX_PENDING_MEMORY_SUGGESTIONS } from "../core/schema.js";
import { TURN_CANDIDATE_RETENTION_MS, parseTurnSource } from "../core/turn-queue.js";
import { transaction } from "./private-sqlite.js";
export function initializeTurnQueue(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_turn_retention_v1 (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      revision INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_turn_candidate_v1 (
      id TEXT PRIMARY KEY,
      origin_digest TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS memory_turn_dismissal_v1 (
      digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
    ) STRICT, WITHOUT ROWID;`);
}
export function openTurnQueue(db, principal, confirmed, onDismissed, growthReview) {
    const selectPolicy = db.prepare('SELECT enabled, revision FROM memory_turn_retention_v1 WHERE id = 1');
    const savePolicy = db.prepare('INSERT OR REPLACE INTO memory_turn_retention_v1 VALUES (1, ?, ?)');
    const clear = db.prepare('DELETE FROM memory_turn_candidate_v1');
    const expire = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE expires_at <= ?');
    const count = db.prepare('SELECT count(*) AS count FROM memory_turn_candidate_v1');
    const selectAll = db.prepare(`SELECT p.enabled, p.revision, c.payload
    FROM memory_turn_retention_v1 p
    LEFT JOIN memory_turn_candidate_v1 c ON p.enabled = 1 AND c.expires_at > ?
    WHERE p.id = 1 ORDER BY c.expires_at, c.id`);
    const selectOrigin = db.prepare('SELECT payload FROM memory_turn_candidate_v1 WHERE origin_digest = ?');
    const insert = db.prepare('INSERT INTO memory_turn_candidate_v1 VALUES (?, ?, ?, ?)');
    const remove = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE id = ?');
    const removeOrigin = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE origin_digest = ?');
    const take = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE id = ? AND origin_digest = ? AND expires_at > ?');
    const selectDismissal = db.prepare('SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?');
    const recordDismissal = db.prepare('INSERT INTO memory_turn_dismissal_v1 (digest) VALUES (?)');
    function policy() {
        const row = selectPolicy.get();
        return { enabled: row?.enabled === 1, revision: Number(row?.revision ?? 0) };
    }
    function validateCandidate(candidate) {
        assertMemoryItem(candidate.item, principal);
        if (candidate.item.scope !== 'session' || candidate.item.source !== 'confirmed-suggestion'
            || [...candidate.item.content].length > 320 || typeof candidate.key !== 'string' || candidate.key.length > 256) {
            throw new Error('Invalid turn candidate');
        }
        if (parseTurnSource(candidate.key)?.sessionId !== candidate.item.sessionId) {
            throw new Error('Invalid turn candidate reference');
        }
    }
    function read(payload) {
        const candidate = JSON.parse(String(payload));
        validateCandidate(candidate);
        return candidate;
    }
    function wasDismissed(digest) {
        return selectDismissal.get(digest) !== undefined;
    }
    return {
        policy,
        wasDismissed,
        setRetention(enabled) {
            return transaction(db, () => {
                const current = policy();
                if (current.enabled === enabled)
                    return current;
                const revision = current.revision + 1;
                savePolicy.run(Number(enabled), revision);
                if (!enabled)
                    clear.run();
                return { enabled, revision };
            });
        },
        snapshot(now) {
            const rows = selectAll.all(now);
            return {
                enabled: rows[0]?.enabled === 1,
                revision: Number(rows[0]?.revision ?? 0),
                candidates: rows.filter(row => row.payload !== null).map(row => read(row.payload)),
            };
        },
        retain(item, key, revision, now) {
            const candidate = { item, key };
            validateCandidate(candidate);
            const digest = createHash('sha256').update(key).digest('hex');
            return transaction(db, () => {
                const current = policy();
                if (!current.enabled || current.revision !== revision || confirmed(digest) || wasDismissed(digest))
                    return undefined;
                expire.run(now);
                const existing = selectOrigin.get(digest);
                if (existing)
                    return read(existing.payload);
                if (growthReview.hasPendingOrigin(digest, now)
                    || Number(count.get()?.count) + growthReview.occupiedCount(now) >= MAX_PENDING_MEMORY_SUGGESTIONS)
                    return undefined;
                insert.run(item.id, digest, now + TURN_CANDIDATE_RETENTION_MS, JSON.stringify(candidate));
                return candidate;
            });
        },
        dismiss(id, digest, now) {
            return transaction(db, () => {
                if (take.run(id, digest, now).changes === 0)
                    return false;
                recordDismissal.run(digest);
                onDismissed(now);
                return true;
            });
        },
        discard(id) { return remove.run(id).changes > 0; },
        discardOrigin(digest) { removeOrigin.run(digest); },
        take(id, digest, now) { return take.run(id, digest, now).changes > 0; },
    };
}
