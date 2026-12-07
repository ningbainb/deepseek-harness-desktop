import { DEFAULT_GROWTH_OBSERVATION_STATE, parseGrowthCaptureReference, parseGrowthObservationSource, } from "../core/growth-observations.js";
import { isMemoryReviewMode } from "../core/review-stats.js";
import { transaction } from "./private-sqlite.js";
const MAX_OBSERVATIONS = 128;
const MAX_PENDING_CAPTURES = 32;
const FIRST_CAPTURE_RETRY_MS = 1_000;
const MAX_CAPTURE_RETRY_MS = 60_000;
export const GROWTH_OBSERVATION_RETENTION_MS = 30 * 86_400_000;
function isSafeTimestamp(value) {
    return Number.isSafeInteger(value) && value >= 0;
}
function observationValues(source, revision) {
    return [source.sessionId, source.seq, source.time, source.inputSeq, source.inputTime,
        source.workspaceId ?? null, revision, source.kind];
}
function captureValues(item, revision) {
    return [...observationValues(item.source, revision), item.startSeq, item.startTime, item.turn, item.inputDigest];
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
  CREATE INDEX IF NOT EXISTS memory_growth_observation_time_v1 ON memory_growth_observation_v1 (event_time);
  CREATE TABLE IF NOT EXISTS memory_growth_capture_pending_v1 (
    session_id TEXT NOT NULL,
    event_seq INTEGER NOT NULL,
    event_time INTEGER NOT NULL,
    input_seq INTEGER NOT NULL,
    input_time INTEGER NOT NULL,
    workspace_id TEXT,
    grant_revision INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('correction', 'memory-request')),
    start_seq INTEGER NOT NULL CHECK (start_seq >= 0 AND start_seq < input_seq AND input_seq < event_seq),
    start_time INTEGER NOT NULL CHECK (start_time >= 0 AND start_time <= input_time AND input_time <= event_time),
    turn INTEGER NOT NULL CHECK (turn >= 0),
    input_digest TEXT NOT NULL CHECK (length(input_digest) = 64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    retry_at INTEGER NOT NULL CHECK (retry_at >= event_time),
    PRIMARY KEY (session_id, event_seq)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS memory_growth_capture_watermark_v1 (
    session_id TEXT PRIMARY KEY,
    event_seq INTEGER NOT NULL,
    event_time INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  -- The predecessor changes modes through INSERT OR REPLACE.
  CREATE TRIGGER IF NOT EXISTS memory_growth_capture_grant_insert_v1 AFTER INSERT ON memory_growth_mode_v1
  BEGIN
    DELETE FROM memory_growth_capture_pending_v1
      WHERE NEW.mode <> 'active' OR grant_revision <> NEW.revision OR start_time < NEW.active_since;
    DELETE FROM memory_growth_capture_watermark_v1 WHERE NEW.mode = 'off';
  END;
  CREATE TRIGGER IF NOT EXISTS memory_growth_capture_grant_update_v1
    AFTER UPDATE OF mode, revision, active_since ON memory_growth_mode_v1
  BEGIN
    DELETE FROM memory_growth_capture_pending_v1
      WHERE NEW.mode <> 'active' OR grant_revision <> NEW.revision OR start_time < NEW.active_since;
    DELETE FROM memory_growth_capture_watermark_v1 WHERE NEW.mode = 'off';
  END;`);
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
    const observed = db.prepare('SELECT 1 FROM memory_growth_observation_v1 WHERE session_id = ? AND event_seq = ?');
    const sameObservation = db.prepare(`SELECT 1 FROM memory_growth_observation_v1
    WHERE session_id = ? AND event_seq = ? AND event_time = ? AND input_seq = ? AND input_time = ?
      AND workspace_id IS ? AND grant_revision = ? AND kind = ?`);
    const summarize = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(o.kind = 'correction'), 0) AS corrections,
    coalesce(sum(o.kind = 'memory-request'), 0) AS memory_requests, max(o.event_time) AS last_observed_at
    FROM memory_growth_mode_v1 p LEFT JOIN memory_growth_observation_v1 o
      ON p.mode <> 'off' AND o.event_time > p.expired_through AND o.event_time BETWEEN ? AND ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`);
    const countPending = db.prepare('SELECT count(*) AS count FROM memory_growth_capture_pending_v1');
    const expirePending = db.prepare('DELETE FROM memory_growth_capture_pending_v1 WHERE event_time <= ?');
    // A previous sequence may have a later timestamp after the wall clock rolls back.
    const expireWatermarks = db.prepare(`DELETE FROM memory_growth_capture_watermark_v1 AS w WHERE event_time <= ? AND NOT EXISTS (
    SELECT 1 FROM memory_growth_observation_v1 o WHERE o.session_id = w.session_id
  )`);
    const insertPending = db.prepare(`INSERT OR IGNORE INTO memory_growth_capture_pending_v1
    (session_id, event_seq, event_time, input_seq, input_time, workspace_id, grant_revision, kind,
      start_seq, start_time, turn, input_digest, retry_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const pendingHeads = db.prepare(`SELECT p.* FROM memory_growth_capture_pending_v1 p
    WHERE p.grant_revision = ? AND p.start_time >= ? AND NOT EXISTS (
      SELECT 1 FROM memory_growth_capture_pending_v1 older
      WHERE older.session_id = p.session_id AND older.event_seq < p.event_seq
    ) ORDER BY p.event_time, p.session_id, p.event_seq`);
    const matchPending = db.prepare(`SELECT p.attempts, p.retry_at FROM memory_growth_capture_pending_v1 p
    JOIN memory_growth_mode_v1 g ON g.id = 1 AND g.mode = 'active' AND g.revision = p.grant_revision
    WHERE p.session_id = ? AND p.event_seq = ? AND p.event_time = ? AND p.input_seq = ? AND p.input_time = ?
      AND p.workspace_id IS ? AND p.grant_revision = ? AND p.kind = ? AND p.start_seq = ?
      AND p.start_time = ? AND p.turn = ? AND p.input_digest = ? AND p.start_time >= g.active_since
      AND p.event_time > max(g.expired_through, ?) AND p.event_time <= ?`);
    const earlierPending = db.prepare('SELECT 1 FROM memory_growth_capture_pending_v1 WHERE session_id = ? AND event_seq < ? LIMIT 1');
    const updateRetry = db.prepare(`UPDATE memory_growth_capture_pending_v1 SET attempts = attempts + 1, retry_at = ?
    WHERE session_id = ? AND event_seq = ?`);
    const removePending = db.prepare('DELETE FROM memory_growth_capture_pending_v1 WHERE session_id = ? AND event_seq = ?');
    const alreadyVerified = db.prepare('SELECT 1 FROM memory_growth_capture_watermark_v1 WHERE session_id = ? AND event_seq >= ?');
    const advanceWatermark = db.prepare(`INSERT INTO memory_growth_capture_watermark_v1 (session_id, event_seq, event_time)
    VALUES (?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET event_seq = excluded.event_seq, event_time = excluded.event_time
    WHERE excluded.event_seq > memory_growth_capture_watermark_v1.event_seq`);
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
    function prune(current, now) {
        const through = Math.max(current.expiredThrough, now - GROWTH_OBSERVATION_RETENTION_MS);
        const observations = expire.run(through).changes;
        const pending = expirePending.run(through).changes;
        const watermarks = expireWatermarks.run(through).changes;
        if (through > current.expiredThrough && (observations || pending || watermarks))
            rememberExpiry.run(through);
        return through;
    }
    function findCapture(item, revision, now) {
        return matchPending.get(...captureValues(item, revision), now - GROWTH_OBSERVATION_RETENTION_MS, now);
    }
    function backOff(item, now, attempts) {
        const delay = Math.min(FIRST_CAPTURE_RETRY_MS * 2 ** attempts, MAX_CAPTURE_RETRY_MS);
        const retryAt = Math.min(now + delay, Number.MAX_SAFE_INTEGER);
        if (updateRetry.run(retryAt, item.sessionId, item.seq).changes !== 1)
            throw new Error('Could not retry growth capture');
    }
    function consume(item) {
        if (removePending.run(item.sessionId, item.seq).changes !== 1)
            throw new Error('Could not consume growth capture');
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
                if (item.time <= prune(current, now))
                    return false;
                if (Number(count.get()?.count) >= MAX_OBSERVATIONS)
                    return false;
                return insert.run(...observationValues(item, revision)).changes === 1;
            });
        },
        admitCapture(reference, revision, now) {
            const item = parseGrowthCaptureReference(reference);
            if (!item || !isSafeTimestamp(revision) || !isSafeTimestamp(now) || item.source.time > now)
                return false;
            return transaction(db, () => {
                const current = grant();
                if (current.mode !== 'active' || current.revision !== revision || item.startTime < current.activeSince)
                    return false;
                const { sessionId, seq, time } = item.source;
                if (time <= prune(current, now) || alreadyVerified.get(sessionId, seq) || observed.get(sessionId, seq)
                    || Number(countPending.get()?.count) >= MAX_PENDING_CAPTURES)
                    return false;
                return insertPending.run(...captureValues(item, revision), now).changes === 1;
            });
        },
        listCaptures(now) {
            if (!isSafeTimestamp(now))
                throw new Error('Invalid growth capture time');
            return transaction(db, () => {
                const current = grant();
                const queue = { jobs: [] };
                if (current.mode !== 'active')
                    return queue;
                prune(current, now);
                for (const row of pendingHeads.all(current.revision, current.activeSince)) {
                    const retryAt = Number(row.retry_at);
                    if (!isSafeTimestamp(retryAt))
                        throw new Error('Invalid growth capture retry time');
                    if (retryAt > now) {
                        queue.nextRetryAt = Math.min(queue.nextRetryAt ?? retryAt, retryAt);
                        continue;
                    }
                    const item = parseGrowthCaptureReference({
                        source: {
                            sessionId: row.session_id, seq: row.event_seq, time: row.event_time, inputSeq: row.input_seq,
                            inputTime: row.input_time, workspaceId: row.workspace_id ?? undefined, kind: row.kind,
                        },
                        startSeq: row.start_seq, startTime: row.start_time, turn: row.turn, inputDigest: row.input_digest,
                    });
                    if (!item)
                        throw new Error('Invalid growth capture reference');
                    queue.jobs.push({ ...item, revision: current.revision });
                }
                return queue;
            });
        },
        isCaptureCurrent(reference, revision, now) {
            const item = parseGrowthCaptureReference(reference);
            return !!item && isSafeTimestamp(revision) && isSafeTimestamp(now) && findCapture(item, revision, now) !== undefined;
        },
        settleCapture(reference, revision, now, disposition) {
            const item = parseGrowthCaptureReference(reference);
            if (!item || !isSafeTimestamp(revision) || !isSafeTimestamp(now)
                || (disposition !== 'verified' && disposition !== 'invalid' && disposition !== 'retry'))
                return false;
            return transaction(db, () => {
                const current = grant();
                if (current.mode !== 'active' || current.revision !== revision)
                    return false;
                const { source } = item;
                if (source.time <= prune(current, now))
                    return false;
                const row = findCapture(item, revision, now);
                if (!row || Number(row.retry_at) > now || earlierPending.get(source.sessionId, source.seq))
                    return false;
                if (disposition === 'retry') {
                    backOff(source, now, Number(row.attempts));
                    return true;
                }
                if (disposition === 'invalid') {
                    consume(source);
                    return true;
                }
                const values = observationValues(source, revision);
                const existing = observed.get(source.sessionId, source.seq);
                if (alreadyVerified.get(source.sessionId, source.seq) || (existing && !sameObservation.get(...values))) {
                    consume(source);
                    return false;
                }
                if (!existing) {
                    if (Number(count.get()?.count) >= MAX_OBSERVATIONS) {
                        backOff(source, now, Number(row.attempts));
                        return false;
                    }
                    if (insert.run(...values).changes !== 1)
                        throw new Error('Could not insert growth observation');
                }
                if (advanceWatermark.run(source.sessionId, source.seq, source.time).changes !== 1) {
                    throw new Error('Could not advance growth capture watermark');
                }
                consume(source);
                return true;
            });
        },
    };
}
