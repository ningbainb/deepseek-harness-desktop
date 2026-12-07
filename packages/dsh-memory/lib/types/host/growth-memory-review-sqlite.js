import { createHash, randomUUID } from 'node:crypto';
import { parseGrowthObservationSource } from "../core/growth-observations.js";
import { MAX_PENDING_MEMORY_SUGGESTIONS } from "../core/schema.js";
import { parseTurnSource, TURN_CANDIDATE_RETENTION_MS } from "../core/turn-queue.js";
import { GROWTH_OBSERVATION_RETENTION_MS } from "./growth-observations-sqlite.js";
import { transaction } from "./private-sqlite.js";
const retryDelayMs = [60_000, 300_000];
const sourceColumns = 'o.session_id, o.workspace_id, o.event_seq, o.event_time, o.input_seq, o.input_time, o.kind';
function validTime(value) {
    return Number.isSafeInteger(value) && value >= 0;
}
function validDigest(value) {
    return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}
function digestKey(key) {
    return createHash('sha256').update(key).digest('hex');
}
function sourceKey({ sessionId, seq, time }) {
    return JSON.stringify([sessionId, seq, time]);
}
function readSource(row) {
    const source = parseGrowthObservationSource({
        sessionId: row.session_id, workspaceId: row.workspace_id ?? undefined, seq: row.event_seq, time: row.event_time,
        inputSeq: row.input_seq, inputTime: row.input_time, kind: row.kind,
    });
    if (source?.kind !== 'memory-request')
        throw new Error('Invalid memory review source');
    return source;
}
function sameSource(left, right) {
    return left.sessionId === right.sessionId && left.workspaceId === right.workspaceId && left.seq === right.seq
        && left.time === right.time && left.inputSeq === right.inputSeq && left.inputTime === right.inputTime && left.kind === right.kind;
}
function readCandidate(row) {
    const source = readSource(row);
    const key = sourceKey(source);
    const { candidate_id: id, created_at: createdAt, content_digest: contentDigest, review_revision: reviewRevision } = row;
    if (typeof id !== 'string' || typeof createdAt !== 'number' || !validTime(createdAt) || !validDigest(contentDigest)
        || typeof reviewRevision !== 'number' || !validTime(reviewRevision) || row.origin_digest !== digestKey(key)) {
        throw new Error('Invalid memory review candidate');
    }
    return { id, key, source, createdAt, contentDigest, reviewRevision };
}
export function initializeGrowthMemoryReview(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_growth_review_policy_v1 (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    revision INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_growth_review_work_v1 (
    session_id TEXT NOT NULL,
    event_seq INTEGER NOT NULL,
    origin_digest TEXT NOT NULL CHECK (length(origin_digest) = 64),
    review_revision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('retry', 'ready', 'done')),
    attempts INTEGER NOT NULL,
    retry_at INTEGER,
    candidate_id TEXT UNIQUE,
    created_at INTEGER,
    content_digest TEXT CHECK (length(content_digest) = 64),
    PRIMARY KEY (session_id, event_seq),
    FOREIGN KEY (session_id, event_seq) REFERENCES memory_growth_observation_v1 (session_id, event_seq) ON DELETE CASCADE
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS memory_growth_review_origin_v1 ON memory_growth_review_work_v1 (origin_digest);
  CREATE INDEX IF NOT EXISTS memory_growth_review_observations_v1 ON memory_growth_observation_v1 (kind, event_time, session_id, event_seq);
  CREATE TRIGGER IF NOT EXISTS memory_growth_review_capture_off_v1
  AFTER INSERT ON memory_growth_mode_v1 WHEN NEW.mode = 'off'
  BEGIN
    UPDATE memory_growth_review_policy_v1 SET enabled = 0, revision = revision + 1 WHERE enabled = 1;
    DELETE FROM memory_growth_review_work_v1;
  END;`);
}
export function openGrowthMemoryReview(db, onDismissed) {
    const readPolicy = db.prepare('SELECT enabled, revision FROM memory_growth_review_policy_v1 WHERE id = 1');
    const writePolicy = db.prepare('INSERT OR REPLACE INTO memory_growth_review_policy_v1 VALUES (1, ?, ?)');
    const readCaptureMode = db.prepare('SELECT mode FROM memory_growth_mode_v1 WHERE id = 1');
    const clear = db.prepare('DELETE FROM memory_growth_review_work_v1');
    const oldPendingCount = db.prepare('SELECT count(*) AS count FROM memory_turn_candidate_v1 WHERE expires_at > ?');
    const oldPendingOrigin = db.prepare('SELECT 1 FROM memory_turn_candidate_v1 WHERE origin_digest = ? AND expires_at > ?');
    const removeOldOrigin = db.prepare('DELETE FROM memory_turn_candidate_v1 WHERE origin_digest = ?');
    const confirmed = db.prepare('SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?');
    const dismissed = db.prepare('SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?');
    const recordDismissal = db.prepare('INSERT INTO memory_turn_dismissal_v1 (digest) VALUES (?)');
    const discardOrigin = db.prepare(`UPDATE memory_growth_review_work_v1 SET status = 'done', candidate_id = NULL,
    created_at = NULL, content_digest = NULL WHERE origin_digest = ? AND status = 'ready'`);
    const markWork = db.prepare(`INSERT INTO memory_growth_review_work_v1
    (session_id, event_seq, origin_digest, review_revision, status, attempts, retry_at, candidate_id, created_at, content_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (session_id, event_seq) DO UPDATE SET status = excluded.status, attempts = excluded.attempts,
      retry_at = excluded.retry_at, candidate_id = excluded.candidate_id, created_at = excluded.created_at,
      content_digest = excluded.content_digest`);
    const liveSource = `o.kind = 'memory-request' AND o.event_time <= :now
    AND o.event_time > max(:observationFrom, g.expired_through)`;
    const enabledSource = `JOIN memory_growth_review_policy_v1 AS p ON p.id = 1 AND p.enabled = 1
    JOIN memory_growth_mode_v1 AS g ON g.id = 1 AND g.mode <> 'off'`;
    const readyRows = `FROM memory_growth_review_work_v1 AS w
    JOIN memory_growth_observation_v1 AS o ON o.session_id = w.session_id AND o.event_seq = w.event_seq
    ${enabledSource}
    WHERE o.kind = 'memory-request' AND o.event_time > max(:observationFrom, g.expired_through)
      AND w.status = 'ready' AND w.review_revision = p.revision AND w.created_at > :pendingFrom
      AND NOT EXISTS (SELECT 1 FROM memory_turn_confirmation_v1 AS c WHERE c.digest = w.origin_digest)
      AND NOT EXISTS (SELECT 1 FROM memory_turn_dismissal_v1 AS d WHERE d.digest = w.origin_digest)
      AND NOT EXISTS (SELECT 1 FROM memory_turn_candidate_v1 AS c WHERE c.origin_digest = w.origin_digest AND c.expires_at > :now)`;
    const visibleRows = `${readyRows} AND w.created_at <= :now AND o.event_time <= :now`;
    const readyColumns = `${sourceColumns}, w.candidate_id, w.created_at, w.content_digest, w.origin_digest, w.review_revision`;
    const listReady = db.prepare(`SELECT ${readyColumns} ${visibleRows} ORDER BY w.created_at DESC, w.candidate_id`);
    const countReady = db.prepare(`SELECT count(*) AS count ${visibleRows}`);
    const countOccupied = db.prepare(`SELECT count(*) AS count ${readyRows}`);
    const findReady = db.prepare(`SELECT ${readyColumns} ${visibleRows} AND w.candidate_id = :id`);
    const hasReadyOrigin = db.prepare(`SELECT 1 ${readyRows} AND w.origin_digest = :digest`);
    const expiredRows = `WHERE w.status = 'ready' AND (w.created_at <= :pendingFrom OR EXISTS (
    SELECT 1 FROM memory_growth_observation_v1 AS o
    WHERE o.session_id = w.session_id AND o.event_seq = w.event_seq AND o.event_time <= :observationFrom))`;
    const findExpired = db.prepare(`SELECT 1 FROM memory_growth_review_work_v1 AS w ${expiredRows} LIMIT 1`);
    const retireExpiredRows = db.prepare(`UPDATE memory_growth_review_work_v1 AS w
    SET status = 'done', candidate_id = NULL, created_at = NULL, content_digest = NULL ${expiredRows}`);
    const dueWork = `SELECT ${sourceColumns}, p.revision AS review_revision, g.revision AS growth_revision, coalesce(w.attempts, 0) AS attempts
    FROM memory_growth_observation_v1 AS o
    ${enabledSource}
    LEFT JOIN memory_growth_review_work_v1 AS w ON w.session_id = o.session_id AND w.event_seq = o.event_seq
    WHERE ${liveSource} AND g.mode = 'active'
      AND (w.status IS NULL OR (w.status = 'retry' AND w.review_revision = p.revision AND w.retry_at <= :now))`;
    const nextDue = db.prepare(`${dueWork} ORDER BY o.event_time, o.session_id, o.event_seq LIMIT 1`);
    const exactDue = db.prepare(`${dueWork} AND o.session_id = :sessionId AND o.event_seq = :seq
    AND p.revision = :reviewRevision AND g.revision = :growthRevision`);
    const exactSource = db.prepare(`SELECT ${sourceColumns}, p.revision AS review_revision
    FROM memory_growth_observation_v1 AS o ${enabledSource}
    WHERE ${liveSource} AND o.session_id = :sessionId AND o.event_seq = :seq AND o.event_time = :time`);
    function observationWindow(now) {
        return { now, observationFrom: now - GROWTH_OBSERVATION_RETENTION_MS };
    }
    function pendingWindow(now) {
        return { ...observationWindow(now), pendingFrom: now - TURN_CANDIDATE_RETENTION_MS };
    }
    function retireExpired(now) {
        const { observationFrom, pendingFrom } = pendingWindow(now);
        const cutoffs = { observationFrom, pendingFrom };
        if (findExpired.get(cutoffs))
            retireExpiredRows.run(cutoffs);
    }
    function occupiedCount(now) {
        retireExpired(now);
        return Number(countOccupied.get(pendingWindow(now))?.count ?? 0);
    }
    function capacityExhausted(now) {
        return occupiedCount(now) + Number(oldPendingCount.get(now)?.count ?? 0) >= MAX_PENDING_MEMORY_SUGGESTIONS;
    }
    function policy() {
        const row = readPolicy.get();
        return { enabled: row?.enabled === 1, revision: Number(row?.revision ?? 0) };
    }
    function state(now) {
        if (!validTime(now))
            throw new Error('Invalid memory review time');
        retireExpired(now);
        return { ...policy(), pending: Number(countReady.get(pendingWindow(now))?.count ?? 0) };
    }
    function currentWork(work, now) {
        const source = parseGrowthObservationSource(work?.source);
        if (source?.kind !== 'memory-request' || !validTime(now) || !validTime(work.reviewRevision) || !validTime(work.growthRevision))
            return undefined;
        const row = exactDue.get({
            ...observationWindow(now), sessionId: source.sessionId, seq: source.seq,
            reviewRevision: work.reviewRevision, growthRevision: work.growthRevision,
        });
        return row && sameSource(readSource(row), source) ? row : undefined;
    }
    function findCandidate(id, now) {
        retireExpired(now);
        const row = findReady.get({ ...pendingWindow(now), id });
        return row ? readCandidate(row) : undefined;
    }
    function isCurrentCandidate(candidate, now) {
        if (!candidate?.source || typeof candidate.id !== 'string' || !validTime(now))
            return false;
        const current = findCandidate(candidate.id, now);
        return current !== undefined && current.key === candidate.key && current.reviewRevision === candidate.reviewRevision
            && current.createdAt === candidate.createdAt && current.contentDigest === candidate.contentDigest && sameSource(current.source, candidate.source);
    }
    function dismiss(digest, now) {
        if (confirmed.get(digest) || dismissed.get(digest))
            return false;
        recordDismissal.run(digest);
        discardOrigin.run(digest);
        removeOldOrigin.run(digest);
        onDismissed(now);
        return true;
    }
    return {
        state,
        occupiedCount,
        hasPendingOrigin: (digest, now) => hasReadyOrigin.get({ ...pendingWindow(now), digest }) !== undefined,
        setEnabled(enabled, revision, now) {
            if (typeof enabled !== 'boolean' || !validTime(revision) || !validTime(now))
                throw new Error('Invalid memory review settings');
            return transaction(db, () => {
                const prior = policy();
                const captureMode = readCaptureMode.get()?.mode;
                if (prior.revision !== revision || (enabled && captureMode !== 'active' && captureMode !== 'paused')) {
                    throw Object.assign(new Error('Memory review settings changed'), { code: 'memory-growth-review-conflict' });
                }
                if (prior.enabled !== enabled) {
                    writePolicy.run(Number(enabled), revision + 1);
                    if (!enabled)
                        clear.run();
                }
                return state(now);
            });
        },
        next(now) {
            if (!validTime(now) || capacityExhausted(now))
                return undefined;
            const row = nextDue.get(observationWindow(now));
            if (!row)
                return undefined;
            return { source: readSource(row), growthRevision: Number(row.growth_revision), reviewRevision: Number(row.review_revision) };
        },
        isWorkCurrent: (work, now) => currentWork(work, now) !== undefined,
        finish(work, decision, now) {
            return transaction(db, () => {
                const row = currentWork(work, now);
                if (!row)
                    return false;
                const source = readSource(row);
                const attempts = Number(row.attempts) + 1;
                const digest = digestKey(sourceKey(source));
                const args = [source.sessionId, source.seq, digest, work.reviewRevision];
                if (decision?.kind === 'unusable' || confirmed.get(digest) || dismissed.get(digest) || oldPendingOrigin.get(digest, now)) {
                    markWork.run(...args, 'done', attempts, null, null, null, null);
                }
                else if (decision?.kind === 'retry') {
                    const delay = retryDelayMs[attempts - 1];
                    if (delay !== undefined && validTime(now + delay))
                        markWork.run(...args, 'retry', attempts, now + delay, null, null, null);
                    else
                        markWork.run(...args, 'done', attempts, null, null, null, null);
                }
                else if (decision?.kind === 'ready' && validDigest(decision.contentDigest) && !capacityExhausted(now)) {
                    markWork.run(...args, 'ready', attempts, null, randomUUID(), now, decision.contentDigest);
                }
                else
                    return false;
                return true;
            });
        },
        candidates(now) {
            if (!validTime(now))
                return [];
            retireExpired(now);
            return listReady.all(pendingWindow(now)).map(row => readCandidate(row));
        },
        isCurrentCandidate,
        dismissCandidate(candidate, now) {
            return transaction(db, () => isCurrentCandidate(candidate, now) && dismiss(digestKey(candidate.key), now));
        },
        dismissSource(key, now) {
            const source = parseTurnSource(key);
            if (!source || !validTime(now))
                return false;
            return transaction(db, () => {
                const row = exactSource.get({ ...observationWindow(now), ...source });
                return row !== undefined && sourceKey(readSource(row)) === key && dismiss(digestKey(key), now);
            });
        },
        take(id, digest, now) {
            const candidate = findCandidate(id, now);
            if (!candidate || digestKey(candidate.key) !== digest)
                return false;
            discardOrigin.run(digest);
            return true;
        },
        discardOrigin: (digest) => { discardOrigin.run(digest); },
    };
}
