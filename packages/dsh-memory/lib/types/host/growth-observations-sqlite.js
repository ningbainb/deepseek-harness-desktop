import { DEFAULT_GROWTH_OBSERVATION_STATE, parseGrowthObservationSource, } from "../core/growth-observations.js";
import { isMemoryReviewMode } from "../core/review-stats.js";
import { transaction } from "./private-sqlite.js";
const MAX_OBSERVATIONS = 128;
export const GROWTH_OBSERVATION_RETENTION_MS = 30 * 86_400_000;
function isSafeTimestamp(value) {
    return Number.isSafeInteger(value) && value >= 0;
}
export function initializeGrowthObservations(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_growth_mode_v1 (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL CHECK (mode IN ('off', 'active', 'paused')),
    revision INTEGER NOT NULL,
    active_since INTEGER NOT NULL,
    expired_through INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_growth_observation_v1 (
    session_id TEXT NOT NULL,
    event_seq INTEGER NOT NULL,
    event_time INTEGER NOT NULL,
    input_seq INTEGER NOT NULL,
    input_time INTEGER NOT NULL,
    workspace_id TEXT,
    grant_revision INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('correction', 'memory-request')),
    PRIMARY KEY (session_id, event_seq)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS memory_growth_observation_time_v1 ON memory_growth_observation_v1 (event_time);`);
}
export function openGrowthObservations(db) {
    const readGrant = db.prepare('SELECT mode, revision, active_since, expired_through FROM memory_growth_mode_v1 WHERE id = 1');
    const saveGrant = db.prepare('INSERT OR REPLACE INTO memory_growth_mode_v1 VALUES (1, ?, ?, ?, ?)');
    const rememberExpiry = db.prepare('UPDATE memory_growth_mode_v1 SET expired_through = ? WHERE id = 1');
    const count = db.prepare('SELECT count(*) AS count FROM memory_growth_observation_v1');
    const clear = db.prepare('DELETE FROM memory_growth_observation_v1');
    const expire = db.prepare('DELETE FROM memory_growth_observation_v1 WHERE event_time <= ?');
    const insert = db.prepare(`INSERT OR IGNORE INTO memory_growth_observation_v1
    (session_id, event_seq, event_time, input_seq, input_time, workspace_id, grant_revision, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const summarize = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(o.kind = 'correction'), 0) AS corrections,
    coalesce(sum(o.kind = 'memory-request'), 0) AS memory_requests, max(o.event_time) AS last_observed_at
    FROM memory_growth_mode_v1 p LEFT JOIN memory_growth_observation_v1 o
      ON p.mode <> 'off' AND o.event_time > p.expired_through AND o.event_time BETWEEN ? AND ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`);
    function grant() {
        const row = readGrant.get();
        if (!row)
            return { mode: 'off', revision: 0, activeSince: 0, expiredThrough: -1 };
        const activeSince = Number(row.active_since);
        const expiredThrough = Number(row.expired_through);
        const revision = Number(row.revision);
        if (!isMemoryReviewMode(row.mode) || !isSafeTimestamp(revision)
            || !isSafeTimestamp(activeSince) || !Number.isSafeInteger(expiredThrough) || expiredThrough < -1) {
            throw new Error('Invalid growth observation grant');
        }
        return { mode: row.mode, revision, activeSince, expiredThrough };
    }
    function readBetween(startAt, now) {
        if (!isSafeTimestamp(now))
            throw new Error('Invalid growth observation time');
        const row = summarize.get(Math.max(startAt, now - GROWTH_OBSERVATION_RETENTION_MS + 1), now);
        if (!row)
            return { ...DEFAULT_GROWTH_OBSERVATION_STATE };
        if (!isMemoryReviewMode(row.mode))
            throw new Error('Invalid growth observation grant');
        return {
            mode: row.mode,
            revision: Number(row.revision),
            corrections: Number(row.corrections),
            memoryRequests: Number(row.memory_requests),
            ...(typeof row.last_observed_at === 'number' ? { lastObservedAt: row.last_observed_at } : {}),
        };
    }
    function read(now) {
        return readBetween(0, now);
    }
    return {
        read,
        readReport(startAt, asOf) {
            const { mode, corrections, memoryRequests } = readBetween(startAt, asOf);
            return mode === 'off' ? undefined : { corrections, memoryRequests };
        },
        setMode(mode, revision, now) {
            if (!isMemoryReviewMode(mode) || !isSafeTimestamp(revision) || !isSafeTimestamp(now)) {
                throw new Error('Invalid growth observation grant update');
            }
            return transaction(db, () => {
                const current = grant();
                if (current.revision !== revision) {
                    throw Object.assign(new Error('Growth observation settings changed'), { code: 'memory-growth-conflict' });
                }
                if (current.mode !== mode) {
                    if (mode === 'off') {
                        clear.run();
                        saveGrant.run(mode, revision + 1, 0, -1);
                    }
                    else {
                        saveGrant.run(mode, revision + 1, mode === 'active' ? now : current.activeSince, current.expiredThrough);
                    }
                }
                return read(now);
            });
        },
        record(source, revision, now) {
            const item = parseGrowthObservationSource(source);
            if (!item || !isSafeTimestamp(now) || !isSafeTimestamp(revision)
                || item.time > now || item.time <= now - GROWTH_OBSERVATION_RETENTION_MS)
                return false;
            return transaction(db, () => {
                const current = grant();
                if (current.mode !== 'active' || current.revision !== revision || item.inputTime < current.activeSince)
                    return false;
                const expiresThrough = Math.max(current.expiredThrough, now - GROWTH_OBSERVATION_RETENTION_MS);
                if (item.time <= expiresThrough)
                    return false;
                if (expire.run(expiresThrough).changes > 0)
                    rememberExpiry.run(expiresThrough);
                if (Number(count.get()?.count) >= MAX_OBSERVATIONS)
                    return false;
                return insert.run(item.sessionId, item.seq, item.time, item.inputSeq, item.inputTime, item.workspaceId ?? null, revision, item.kind).changes === 1;
            });
        },
    };
}
