import { K as normalizeMemorySnapshot, R as assertMemoryItem, a as growthCaptureRetryDelay, b as summarizeRecall, c as DEFAULT_MEMORY_REVIEW_STATS, d as parseTurnSource, f as memoryIndexGeneration, g as findRecallRecord, i as DEFAULT_GROWTH_OBSERVATION_STATE, l as isMemoryReviewMode, n as sameGrowthMemoryReviewCandidate, o as parseGrowthCaptureReference, r as sameGrowthMemoryReviewSource, s as parseGrowthObservationSource, u as TURN_CANDIDATE_RETENTION_MS, z as assertMemorySnapshot } from "./growth-memory-review-D9uwFtYW.js";
import { createRequire } from "node:module";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
//#region src/host/private-sqlite.ts
const require = createRequire(import.meta.url);
function missing(error) {
	return error?.code === "ENOENT";
}
function verifyDatabaseFiles(path) {
	let existing = false;
	for (const suffix of [
		"",
		"-journal",
		"-wal",
		"-shm"
	]) try {
		const stat = lstatSync(path + suffix);
		if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid local database file");
		if (!suffix) existing = true;
	} catch (error) {
		if (!missing(error)) throw error;
	}
	return existing;
}
function openPrivateSqlite(path) {
	const directory = dirname(path);
	mkdirSync(directory, {
		recursive: true,
		mode: 448
	});
	if (!lstatSync(directory).isDirectory()) throw new Error("Invalid local database directory");
	const file = join(realpathSync(directory), basename(path));
	if (!verifyDatabaseFiles(file)) {
		try {
			closeSync(openSync(file, "wx", 384));
		} catch (error) {
			if (error?.code !== "EEXIST") throw error;
		}
		verifyDatabaseFiles(file);
	}
	if (process.platform !== "win32") chmodSync(file, 384);
	const { DatabaseSync: Database } = require("node:sqlite");
	const db = new Database(file);
	try {
		if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Invalid local database");
		db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA cache_size = -1024");
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
function transaction(db, operation) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = operation();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
//#endregion
//#region src/host/turn-queue-sqlite.ts
function initializeTurnQueue(db) {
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
function openTurnQueue(db, principal, confirmed, onDismissed, growthReview) {
	const selectPolicy = db.prepare("SELECT enabled, revision FROM memory_turn_retention_v1 WHERE id = 1");
	const savePolicy = db.prepare("INSERT OR REPLACE INTO memory_turn_retention_v1 VALUES (1, ?, ?)");
	const clear = db.prepare("DELETE FROM memory_turn_candidate_v1");
	const expire = db.prepare("DELETE FROM memory_turn_candidate_v1 WHERE expires_at <= ?");
	const count = db.prepare("SELECT count(*) AS count FROM memory_turn_candidate_v1");
	const selectAll = db.prepare(`SELECT p.enabled, p.revision, c.payload
    FROM memory_turn_retention_v1 p
    LEFT JOIN memory_turn_candidate_v1 c ON p.enabled = 1 AND c.expires_at > ?
    WHERE p.id = 1 ORDER BY c.expires_at, c.id`);
	const selectOrigin = db.prepare("SELECT payload FROM memory_turn_candidate_v1 WHERE origin_digest = ?");
	const insert = db.prepare("INSERT INTO memory_turn_candidate_v1 VALUES (?, ?, ?, ?)");
	const remove = db.prepare("DELETE FROM memory_turn_candidate_v1 WHERE id = ?");
	const removeOrigin = db.prepare("DELETE FROM memory_turn_candidate_v1 WHERE origin_digest = ?");
	const take = db.prepare("DELETE FROM memory_turn_candidate_v1 WHERE id = ? AND origin_digest = ? AND expires_at > ?");
	const selectDismissal = db.prepare("SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?");
	const recordDismissal = db.prepare("INSERT INTO memory_turn_dismissal_v1 (digest) VALUES (?)");
	function policy() {
		const row = selectPolicy.get();
		return {
			enabled: row?.enabled === 1,
			revision: Number(row?.revision ?? 0)
		};
	}
	function validateCandidate(candidate) {
		assertMemoryItem(candidate.item, principal);
		if (candidate.item.scope !== "session" || candidate.item.source !== "confirmed-suggestion" || [...candidate.item.content].length > 320 || typeof candidate.key !== "string" || candidate.key.length > 256) throw new Error("Invalid turn candidate");
		if (parseTurnSource(candidate.key)?.sessionId !== candidate.item.sessionId) throw new Error("Invalid turn candidate reference");
	}
	function read(payload) {
		const candidate = JSON.parse(String(payload));
		validateCandidate(candidate);
		return candidate;
	}
	function wasDismissed(digest) {
		return selectDismissal.get(digest) !== void 0;
	}
	return {
		policy,
		wasDismissed,
		setRetention(enabled) {
			return transaction(db, () => {
				const current = policy();
				if (current.enabled === enabled) return current;
				const revision = current.revision + 1;
				savePolicy.run(Number(enabled), revision);
				if (!enabled) clear.run();
				return {
					enabled,
					revision
				};
			});
		},
		snapshot(now) {
			const rows = selectAll.all(now);
			return {
				enabled: rows[0]?.enabled === 1,
				revision: Number(rows[0]?.revision ?? 0),
				candidates: rows.filter((row) => row.payload !== null).map((row) => read(row.payload))
			};
		},
		retain(item, key, revision, now) {
			const candidate = {
				item,
				key
			};
			validateCandidate(candidate);
			const digest = createHash("sha256").update(key).digest("hex");
			return transaction(db, () => {
				const current = policy();
				if (!current.enabled || current.revision !== revision || confirmed(digest) || wasDismissed(digest)) return void 0;
				expire.run(now);
				const existing = selectOrigin.get(digest);
				if (existing) return read(existing.payload);
				if (growthReview.hasPendingOrigin(digest, now) || Number(count.get()?.count) + growthReview.occupiedCount(now) >= 32) return void 0;
				insert.run(item.id, digest, now + TURN_CANDIDATE_RETENTION_MS, JSON.stringify(candidate));
				return candidate;
			});
		},
		dismiss(id, digest, now) {
			return transaction(db, () => {
				if (take.run(id, digest, now).changes === 0) return false;
				recordDismissal.run(digest);
				onDismissed(now);
				return true;
			});
		},
		discard(id) {
			return remove.run(id).changes > 0;
		},
		discardOrigin(digest) {
			removeOrigin.run(digest);
		},
		take(id, digest, now) {
			return take.run(id, digest, now).changes > 0;
		}
	};
}
//#endregion
//#region src/host/review-stats-sqlite.ts
const DAY_MS = 864e5;
const REVIEW_DAYS = 30;
function initializeMemoryReview(db) {
	db.exec(`CREATE TABLE IF NOT EXISTS memory_review_mode_v1 (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL CHECK (mode IN ('off', 'active', 'paused')),
    revision INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memory_review_daily_v1 (
    day INTEGER PRIMARY KEY,
    confirmed INTEGER NOT NULL,
    dismissed INTEGER NOT NULL
  ) STRICT;`);
}
function openMemoryReview(db) {
	const readMode = db.prepare("SELECT mode, revision FROM memory_review_mode_v1 WHERE id = 1");
	const saveMode = db.prepare("INSERT OR REPLACE INTO memory_review_mode_v1 VALUES (1, ?, ?)");
	const recount = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(d.confirmed), 0) AS confirmed, coalesce(sum(d.dismissed), 0) AS dismissed
    FROM memory_review_mode_v1 p LEFT JOIN memory_review_daily_v1 d
      ON p.mode <> 'off' AND d.day BETWEEN ? AND ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`);
	const dailyConfirmed = db.prepare(`SELECT day, confirmed FROM memory_review_daily_v1
    WHERE day BETWEEN ? AND ? AND confirmed > 0 ORDER BY day`);
	const record = db.prepare(`INSERT INTO memory_review_daily_v1 VALUES (?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET confirmed = confirmed + excluded.confirmed, dismissed = dismissed + excluded.dismissed`);
	const expire = db.prepare("DELETE FROM memory_review_daily_v1 WHERE day NOT BETWEEN ? AND ?");
	const clear = db.prepare("DELETE FROM memory_review_daily_v1");
	function config() {
		const row = readMode.get();
		return {
			mode: isMemoryReviewMode(row?.mode) ? row.mode : "off",
			revision: Number(row?.revision ?? 0)
		};
	}
	function readDays(start, end) {
		const row = recount.get(start, end);
		if (!isMemoryReviewMode(row?.mode)) return { ...DEFAULT_MEMORY_REVIEW_STATS };
		return {
			mode: row.mode,
			revision: Number(row.revision),
			confirmed: Number(row.confirmed),
			dismissed: Number(row.dismissed)
		};
	}
	function read(now) {
		const day = Math.floor(now / DAY_MS);
		return readDays(day - REVIEW_DAYS + 1, day);
	}
	return {
		read,
		readReport(startAt, asOf) {
			const { mode, confirmed, dismissed } = readDays(Math.floor(startAt / DAY_MS), Math.floor(asOf / DAY_MS));
			return mode === "off" ? void 0 : {
				confirmed,
				dismissed
			};
		},
		readDailyConfirmed(startAt, asOf) {
			return dailyConfirmed.all(Math.floor(startAt / DAY_MS), Math.floor(asOf / DAY_MS)).map((row) => ({
				day: (/* @__PURE__ */ new Date(Number(row.day) * DAY_MS)).toISOString().slice(0, 10),
				count: Number(row.confirmed)
			}));
		},
		setMode(mode, expectedRevision, now) {
			return transaction(db, () => {
				const current = config();
				if (current.revision !== expectedRevision) throw Object.assign(/* @__PURE__ */ new Error("Memory review settings changed"), { code: "memory-review-conflict" });
				if (current.mode !== mode) {
					saveMode.run(mode, current.revision + 1);
					if (mode === "off") clear.run();
				}
				return read(now);
			});
		},
		record(now, decision) {
			if (config().mode !== "active") return;
			const day = Math.floor(now / DAY_MS);
			record.run(day, Number(decision === "confirmed"), Number(decision === "dismissed"));
			expire.run(day - REVIEW_DAYS + 1, day);
		}
	};
}
//#endregion
//#region src/host/growth-observations-sqlite.ts
const MAX_OBSERVATIONS = 128;
const MAX_PENDING_CAPTURES = 32;
const GROWTH_OBSERVATION_RETENTION_MS = 30 * 864e5;
function isSafeTimestamp(value) {
	return Number.isSafeInteger(value) && value >= 0;
}
function observationValues(source, revision) {
	return [
		source.sessionId,
		source.seq,
		source.time,
		source.inputSeq,
		source.inputTime,
		source.workspaceId ?? null,
		revision,
		source.kind
	];
}
function captureValues(item, revision) {
	return [
		...observationValues(item.source, revision),
		item.startSeq,
		item.startTime,
		item.turn,
		item.inputDigest
	];
}
function initializeGrowthObservations(db) {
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
function openGrowthObservations(db) {
	const readGrant = db.prepare("SELECT mode, revision, active_since, expired_through FROM memory_growth_mode_v1 WHERE id = 1");
	const saveGrant = db.prepare("INSERT OR REPLACE INTO memory_growth_mode_v1 VALUES (1, ?, ?, ?, ?)");
	const rememberExpiry = db.prepare("UPDATE memory_growth_mode_v1 SET expired_through = ? WHERE id = 1");
	const count = db.prepare("SELECT count(*) AS count FROM memory_growth_observation_v1");
	const clear = db.prepare("DELETE FROM memory_growth_observation_v1");
	const expire = db.prepare("DELETE FROM memory_growth_observation_v1 WHERE event_time <= ?");
	const insert = db.prepare(`INSERT OR IGNORE INTO memory_growth_observation_v1
    (session_id, event_seq, event_time, input_seq, input_time, workspace_id, grant_revision, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
	const observed = db.prepare("SELECT 1 FROM memory_growth_observation_v1 WHERE session_id = ? AND event_seq = ?");
	const sameObservation = db.prepare(`SELECT 1 FROM memory_growth_observation_v1
    WHERE session_id = ? AND event_seq = ? AND event_time = ? AND input_seq = ? AND input_time = ?
      AND workspace_id IS ? AND grant_revision = ? AND kind = ?`);
	const summarize = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(o.kind = 'correction'), 0) AS corrections,
    coalesce(sum(o.kind = 'memory-request'), 0) AS memory_requests, max(o.event_time) AS last_observed_at
    FROM memory_growth_mode_v1 p LEFT JOIN memory_growth_observation_v1 o
      ON p.mode <> 'off' AND o.event_time > p.expired_through AND o.event_time BETWEEN ? AND ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`);
	const countPending = db.prepare("SELECT count(*) AS count FROM memory_growth_capture_pending_v1");
	const expirePending = db.prepare("DELETE FROM memory_growth_capture_pending_v1 WHERE event_time <= ?");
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
	const earlierPending = db.prepare("SELECT 1 FROM memory_growth_capture_pending_v1 WHERE session_id = ? AND event_seq < ? LIMIT 1");
	const updateRetry = db.prepare(`UPDATE memory_growth_capture_pending_v1 SET attempts = attempts + 1, retry_at = ?
    WHERE session_id = ? AND event_seq = ?`);
	const removePending = db.prepare("DELETE FROM memory_growth_capture_pending_v1 WHERE session_id = ? AND event_seq = ?");
	const alreadyVerified = db.prepare("SELECT 1 FROM memory_growth_capture_watermark_v1 WHERE session_id = ? AND event_seq >= ?");
	const advanceWatermark = db.prepare(`INSERT INTO memory_growth_capture_watermark_v1 (session_id, event_seq, event_time)
    VALUES (?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET event_seq = excluded.event_seq, event_time = excluded.event_time
    WHERE excluded.event_seq > memory_growth_capture_watermark_v1.event_seq`);
	function grant() {
		const row = readGrant.get();
		if (!row) return {
			mode: "off",
			revision: 0,
			activeSince: 0,
			expiredThrough: -1
		};
		const activeSince = Number(row.active_since);
		const expiredThrough = Number(row.expired_through);
		const revision = Number(row.revision);
		if (!isMemoryReviewMode(row.mode) || !isSafeTimestamp(revision) || !isSafeTimestamp(activeSince) || !Number.isSafeInteger(expiredThrough) || expiredThrough < -1) throw new Error("Invalid growth observation grant");
		return {
			mode: row.mode,
			revision,
			activeSince,
			expiredThrough
		};
	}
	function readBetween(startAt, now) {
		if (!isSafeTimestamp(now)) throw new Error("Invalid growth observation time");
		const row = summarize.get(Math.max(startAt, now - GROWTH_OBSERVATION_RETENTION_MS + 1), now);
		if (!row) return { ...DEFAULT_GROWTH_OBSERVATION_STATE };
		if (!isMemoryReviewMode(row.mode)) throw new Error("Invalid growth observation grant");
		return {
			mode: row.mode,
			revision: Number(row.revision),
			corrections: Number(row.corrections),
			memoryRequests: Number(row.memory_requests),
			...typeof row.last_observed_at === "number" ? { lastObservedAt: row.last_observed_at } : {}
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
		if (through > current.expiredThrough && (observations || pending || watermarks)) rememberExpiry.run(through);
		return through;
	}
	function findCapture(item, revision, now) {
		return matchPending.get(...captureValues(item, revision), now - GROWTH_OBSERVATION_RETENTION_MS, now);
	}
	function backOff(item, now, attempts) {
		const retryAt = Math.min(now + growthCaptureRetryDelay(attempts), Number.MAX_SAFE_INTEGER);
		if (updateRetry.run(retryAt, item.sessionId, item.seq).changes !== 1) throw new Error("Could not retry growth capture");
	}
	function consume(item) {
		if (removePending.run(item.sessionId, item.seq).changes !== 1) throw new Error("Could not consume growth capture");
	}
	return {
		read,
		readReport(startAt, asOf) {
			const { mode, corrections, memoryRequests } = readBetween(startAt, asOf);
			return mode === "off" ? void 0 : {
				corrections,
				memoryRequests
			};
		},
		setMode(mode, revision, now) {
			if (!isMemoryReviewMode(mode) || !isSafeTimestamp(revision) || !isSafeTimestamp(now)) throw new Error("Invalid growth observation grant update");
			return transaction(db, () => {
				const current = grant();
				if (current.revision !== revision) throw Object.assign(/* @__PURE__ */ new Error("Growth observation settings changed"), { code: "memory-growth-conflict" });
				if (current.mode !== mode) if (mode === "off") {
					clear.run();
					saveGrant.run(mode, revision + 1, 0, -1);
				} else saveGrant.run(mode, revision + 1, mode === "active" ? now : current.activeSince, current.expiredThrough);
				return read(now);
			});
		},
		record(source, revision, now) {
			const item = parseGrowthObservationSource(source);
			if (!item || !isSafeTimestamp(now) || !isSafeTimestamp(revision) || item.time > now || item.time <= now - 2592e6) return false;
			return transaction(db, () => {
				const current = grant();
				if (current.mode !== "active" || current.revision !== revision || item.inputTime < current.activeSince) return false;
				if (item.time <= prune(current, now)) return false;
				if (Number(count.get()?.count) >= MAX_OBSERVATIONS) return false;
				return insert.run(...observationValues(item, revision)).changes === 1;
			});
		},
		admitCapture(reference, revision, now) {
			const item = parseGrowthCaptureReference(reference);
			if (!item || !isSafeTimestamp(revision) || !isSafeTimestamp(now) || item.source.time > now) return false;
			return transaction(db, () => {
				const current = grant();
				if (current.mode !== "active" || current.revision !== revision || item.startTime < current.activeSince) return false;
				const { sessionId, seq, time } = item.source;
				if (time <= prune(current, now) || alreadyVerified.get(sessionId, seq) || observed.get(sessionId, seq) || Number(countPending.get()?.count) >= MAX_PENDING_CAPTURES) return false;
				return insertPending.run(...captureValues(item, revision), now).changes === 1;
			});
		},
		listCaptures(now) {
			if (!isSafeTimestamp(now)) throw new Error("Invalid growth capture time");
			return transaction(db, () => {
				const current = grant();
				const queue = { jobs: [] };
				if (current.mode !== "active") return queue;
				prune(current, now);
				for (const row of pendingHeads.all(current.revision, current.activeSince)) {
					const retryAt = Number(row.retry_at);
					if (!isSafeTimestamp(retryAt)) throw new Error("Invalid growth capture retry time");
					if (retryAt > now) {
						queue.nextRetryAt = Math.min(queue.nextRetryAt ?? retryAt, retryAt);
						continue;
					}
					const item = parseGrowthCaptureReference({
						source: {
							sessionId: row.session_id,
							seq: row.event_seq,
							time: row.event_time,
							inputSeq: row.input_seq,
							inputTime: row.input_time,
							workspaceId: row.workspace_id ?? void 0,
							kind: row.kind
						},
						startSeq: row.start_seq,
						startTime: row.start_time,
						turn: row.turn,
						inputDigest: row.input_digest
					});
					if (!item) throw new Error("Invalid growth capture reference");
					queue.jobs.push({
						...item,
						revision: current.revision
					});
				}
				return queue;
			});
		},
		isCaptureCurrent(reference, revision, now) {
			const item = parseGrowthCaptureReference(reference);
			return !!item && isSafeTimestamp(revision) && isSafeTimestamp(now) && findCapture(item, revision, now) !== void 0;
		},
		settleCapture(reference, revision, now, disposition) {
			const item = parseGrowthCaptureReference(reference);
			if (!item || !isSafeTimestamp(revision) || !isSafeTimestamp(now) || disposition !== "verified" && disposition !== "invalid" && disposition !== "retry") return false;
			return transaction(db, () => {
				const current = grant();
				if (current.mode !== "active" || current.revision !== revision) return false;
				const { source } = item;
				if (source.time <= prune(current, now)) return false;
				const row = findCapture(item, revision, now);
				if (!row || Number(row.retry_at) > now || earlierPending.get(source.sessionId, source.seq)) return false;
				if (disposition === "retry") {
					backOff(source, now, Number(row.attempts));
					return true;
				}
				if (disposition === "invalid") {
					consume(source);
					return true;
				}
				const values = observationValues(source, revision);
				const existing = observed.get(source.sessionId, source.seq);
				if (alreadyVerified.get(source.sessionId, source.seq) || existing && !sameObservation.get(...values)) {
					consume(source);
					return false;
				}
				if (!existing) {
					if (Number(count.get()?.count) >= MAX_OBSERVATIONS) {
						backOff(source, now, Number(row.attempts));
						return false;
					}
					if (insert.run(...values).changes !== 1) throw new Error("Could not insert growth observation");
				}
				if (advanceWatermark.run(source.sessionId, source.seq, source.time).changes !== 1) throw new Error("Could not advance growth capture watermark");
				consume(source);
				return true;
			});
		}
	};
}
//#endregion
//#region src/host/growth-memory-review-sqlite.ts
const retryDelayMs = [6e4, 3e5];
const sourceColumns = "o.session_id, o.workspace_id, o.event_seq, o.event_time, o.input_seq, o.input_time, o.kind";
function validTime(value) {
	return Number.isSafeInteger(value) && value >= 0;
}
function validDigest(value) {
	return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}
function digestKey(key) {
	return createHash("sha256").update(key).digest("hex");
}
function sourceKey({ sessionId, seq, time }) {
	return JSON.stringify([
		sessionId,
		seq,
		time
	]);
}
function readSource(row) {
	const source = parseGrowthObservationSource({
		sessionId: row.session_id,
		workspaceId: row.workspace_id ?? void 0,
		seq: row.event_seq,
		time: row.event_time,
		inputSeq: row.input_seq,
		inputTime: row.input_time,
		kind: row.kind
	});
	if (source?.kind !== "memory-request" && source?.kind !== "correction") throw new Error("Invalid memory review source");
	return source;
}
function readCandidate(row) {
	const source = readSource(row);
	const key = sourceKey(source);
	const { candidate_id: id, created_at: createdAt, content_digest: contentDigest, review_revision: reviewRevision } = row;
	if (typeof id !== "string" || typeof createdAt !== "number" || !validTime(createdAt) || !validDigest(contentDigest) || typeof reviewRevision !== "number" || !validTime(reviewRevision) || row.origin_digest !== digestKey(key)) throw new Error("Invalid memory review candidate");
	return {
		id,
		key,
		source,
		createdAt,
		contentDigest,
		reviewRevision
	};
}
function initializeGrowthMemoryReview(db) {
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
function openGrowthMemoryReview(db, onDismissed) {
	const readPolicy = db.prepare("SELECT enabled, revision FROM memory_growth_review_policy_v1 WHERE id = 1");
	const writePolicy = db.prepare("INSERT OR REPLACE INTO memory_growth_review_policy_v1 VALUES (1, ?, ?)");
	const readCaptureMode = db.prepare("SELECT mode FROM memory_growth_mode_v1 WHERE id = 1");
	const clear = db.prepare("DELETE FROM memory_growth_review_work_v1");
	const oldPendingCount = db.prepare("SELECT count(*) AS count FROM memory_turn_candidate_v1 WHERE expires_at > ?");
	const oldPendingOrigin = db.prepare("SELECT 1 FROM memory_turn_candidate_v1 WHERE origin_digest = ? AND expires_at > ?");
	const removeOldOrigin = db.prepare("DELETE FROM memory_turn_candidate_v1 WHERE origin_digest = ?");
	const confirmed = db.prepare("SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?");
	const dismissed = db.prepare("SELECT 1 FROM memory_turn_dismissal_v1 WHERE digest = ?");
	const recordDismissal = db.prepare("INSERT INTO memory_turn_dismissal_v1 (digest) VALUES (?)");
	const discardOrigin = db.prepare(`UPDATE memory_growth_review_work_v1 SET status = 'done', candidate_id = NULL,
    created_at = NULL, content_digest = NULL WHERE origin_digest = ? AND status = 'ready'`);
	const markWork = db.prepare(`INSERT INTO memory_growth_review_work_v1
    (session_id, event_seq, origin_digest, review_revision, status, attempts, retry_at, candidate_id, created_at, content_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (session_id, event_seq) DO UPDATE SET status = excluded.status, attempts = excluded.attempts,
      retry_at = excluded.retry_at, candidate_id = excluded.candidate_id, created_at = excluded.created_at,
      content_digest = excluded.content_digest`);
	const liveSource = `o.kind IN ('memory-request', 'correction') AND o.event_time <= :now
    AND o.event_time > max(:observationFrom, g.expired_through)`;
	const enabledSource = `JOIN memory_growth_review_policy_v1 AS p ON p.id = 1 AND p.enabled = 1
    JOIN memory_growth_mode_v1 AS g ON g.id = 1 AND g.mode <> 'off'`;
	const readyRows = `FROM memory_growth_review_work_v1 AS w
    JOIN memory_growth_observation_v1 AS o ON o.session_id = w.session_id AND o.event_seq = w.event_seq
    ${enabledSource}
    WHERE o.kind IN ('memory-request', 'correction') AND o.event_time > max(:observationFrom, g.expired_through)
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
	const nextDue = db.prepare(`${dueWork} ORDER BY (o.kind = 'memory-request') DESC, o.event_time, o.session_id, o.event_seq LIMIT 1`);
	const exactDue = db.prepare(`${dueWork} AND o.session_id = :sessionId AND o.event_seq = :seq
    AND p.revision = :reviewRevision AND g.revision = :growthRevision`);
	const exactSource = db.prepare(`SELECT ${sourceColumns}, p.revision AS review_revision
    FROM memory_growth_observation_v1 AS o ${enabledSource}
    WHERE ${liveSource} AND o.session_id = :sessionId AND o.event_seq = :seq AND o.event_time = :time`);
	function observationWindow(now) {
		return {
			now,
			observationFrom: now - GROWTH_OBSERVATION_RETENTION_MS
		};
	}
	function pendingWindow(now) {
		return {
			...observationWindow(now),
			pendingFrom: now - TURN_CANDIDATE_RETENTION_MS
		};
	}
	function retireExpired(now) {
		const { observationFrom, pendingFrom } = pendingWindow(now);
		const cutoffs = {
			observationFrom,
			pendingFrom
		};
		if (findExpired.get(cutoffs)) retireExpiredRows.run(cutoffs);
	}
	function occupiedCount(now) {
		retireExpired(now);
		return Number(countOccupied.get(pendingWindow(now))?.count ?? 0);
	}
	function capacityExhausted(now) {
		return occupiedCount(now) + Number(oldPendingCount.get(now)?.count ?? 0) >= 32;
	}
	function policy() {
		const row = readPolicy.get();
		return {
			enabled: row?.enabled === 1,
			revision: Number(row?.revision ?? 0)
		};
	}
	function state(now) {
		if (!validTime(now)) throw new Error("Invalid memory review time");
		retireExpired(now);
		return {
			...policy(),
			pending: Number(countReady.get(pendingWindow(now))?.count ?? 0)
		};
	}
	function currentWork(work, now) {
		const source = parseGrowthObservationSource(work?.source);
		if (source === void 0 || !validTime(now) || !validTime(work.reviewRevision) || !validTime(work.growthRevision)) return void 0;
		const row = exactDue.get({
			...observationWindow(now),
			sessionId: source.sessionId,
			seq: source.seq,
			reviewRevision: work.reviewRevision,
			growthRevision: work.growthRevision
		});
		return row && sameGrowthMemoryReviewSource(readSource(row), source) ? row : void 0;
	}
	function findCandidate(id, now) {
		retireExpired(now);
		const row = findReady.get({
			...pendingWindow(now),
			id
		});
		return row ? readCandidate(row) : void 0;
	}
	function isCurrentCandidate(candidate, now) {
		if (!candidate?.source || typeof candidate.id !== "string" || !validTime(now)) return false;
		const current = findCandidate(candidate.id, now);
		return current !== void 0 && sameGrowthMemoryReviewCandidate(current, candidate);
	}
	function dismiss(digest, now) {
		if (confirmed.get(digest) || dismissed.get(digest)) return false;
		recordDismissal.run(digest);
		discardOrigin.run(digest);
		removeOldOrigin.run(digest);
		onDismissed(now);
		return true;
	}
	return {
		state,
		occupiedCount,
		hasPendingOrigin: (digest, now) => hasReadyOrigin.get({
			...pendingWindow(now),
			digest
		}) !== void 0,
		setEnabled(enabled, revision, now) {
			if (typeof enabled !== "boolean" || !validTime(revision) || !validTime(now)) throw new Error("Invalid memory review settings");
			return transaction(db, () => {
				const prior = policy();
				const captureMode = readCaptureMode.get()?.mode;
				if (prior.revision !== revision || enabled && captureMode !== "active" && captureMode !== "paused") throw Object.assign(/* @__PURE__ */ new Error("Memory review settings changed"), { code: "memory-growth-review-conflict" });
				if (prior.enabled !== enabled) {
					writePolicy.run(Number(enabled), revision + 1);
					if (!enabled) clear.run();
				}
				return state(now);
			});
		},
		next(now) {
			if (!validTime(now) || capacityExhausted(now)) return void 0;
			const row = nextDue.get(observationWindow(now));
			if (!row) return void 0;
			return {
				source: readSource(row),
				growthRevision: Number(row.growth_revision),
				reviewRevision: Number(row.review_revision)
			};
		},
		isWorkCurrent: (work, now) => currentWork(work, now) !== void 0,
		finish(work, decision, now) {
			return transaction(db, () => {
				const row = currentWork(work, now);
				if (!row) return false;
				const source = readSource(row);
				const attempts = Number(row.attempts) + 1;
				const digest = digestKey(sourceKey(source));
				const args = [
					source.sessionId,
					source.seq,
					digest,
					work.reviewRevision
				];
				if (decision?.kind === "unusable" || confirmed.get(digest) || dismissed.get(digest) || oldPendingOrigin.get(digest, now)) markWork.run(...args, "done", attempts, null, null, null, null);
				else if (decision?.kind === "retry") {
					const delay = retryDelayMs[attempts - 1];
					if (delay !== void 0 && validTime(now + delay)) markWork.run(...args, "retry", attempts, now + delay, null, null, null);
					else markWork.run(...args, "done", attempts, null, null, null, null);
				} else if (decision?.kind === "ready" && validDigest(decision.contentDigest) && !capacityExhausted(now)) markWork.run(...args, "ready", attempts, null, randomUUID(), now, decision.contentDigest);
				else return false;
				return true;
			});
		},
		candidates(now) {
			if (!validTime(now)) return [];
			retireExpired(now);
			return listReady.all(pendingWindow(now)).map((row) => readCandidate(row));
		},
		isCurrentCandidate,
		dismissCandidate(candidate, now) {
			return transaction(db, () => isCurrentCandidate(candidate, now) && dismiss(digestKey(candidate.key), now));
		},
		dismissSource(key, now) {
			const source = parseTurnSource(key);
			if (!source || !validTime(now)) return false;
			return transaction(db, () => {
				const row = exactSource.get({
					...observationWindow(now),
					...source
				});
				return row !== void 0 && sourceKey(readSource(row)) === key && dismiss(digestKey(key), now);
			});
		},
		take(id, digest, now) {
			const candidate = findCandidate(id, now);
			if (!candidate || digestKey(candidate.key) !== digest) return false;
			discardOrigin.run(digest);
			return true;
		},
		discardOrigin: (digest) => {
			discardOrigin.run(digest);
		}
	};
}
//#endregion
//#region src/host/memory-sqlite-endpoint.ts
function openSqliteEndpoint({ path, principal }) {
	const db = openPrivateSqlite(path);
	try {
		db.exec("PRAGMA foreign_keys = ON");
		transaction(db, () => {
			const current = Number(db.prepare("PRAGMA user_version").get()?.user_version);
			if (current === 0) db.exec(`CREATE TABLE memory_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;
          PRAGMA user_version = 1;`);
			else if (current !== 1) throw new Error("Unsupported memory database");
			db.exec(`CREATE TABLE IF NOT EXISTS memory_deletion_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_turn_confirmation_v1 (
        digest TEXT PRIMARY KEY CHECK (length(digest) = 64)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_turn_source_v1 (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        event_seq INTEGER NOT NULL,
        event_time INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS memory_version_replacement_v1 (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        replaces_updated_at INTEGER NOT NULL CHECK (replaces_updated_at >= 0 AND replaces_updated_at < updated_at)
      ) STRICT, WITHOUT ROWID;`);
			initializeTurnQueue(db);
			initializeMemoryReview(db);
			initializeGrowthObservations(db);
			initializeGrowthMemoryReview(db);
		});
	} catch (error) {
		db.close();
		throw error;
	}
	const read = db.prepare("SELECT revision, payload FROM memory_snapshot WHERE id = 1");
	const readRevision = db.prepare("SELECT revision FROM memory_snapshot WHERE id = 1");
	const readDeleted = db.prepare("SELECT digest FROM memory_deletion_v1 WHERE digest IN (SELECT value FROM json_each(?))");
	const recordDeletion = db.prepare("INSERT OR IGNORE INTO memory_deletion_v1 (digest) VALUES (?)");
	const confirmation = db.prepare("SELECT 1 FROM memory_turn_confirmation_v1 WHERE digest = ?");
	const recordConfirmation = db.prepare("INSERT OR IGNORE INTO memory_turn_confirmation_v1 (digest) VALUES (?)");
	const readEvidence = db.prepare(`WITH requested(id, updated_at) AS (VALUES (?, ?))
    SELECT m.payload, o.event_seq, o.event_time, v.replaces_updated_at FROM memory_snapshot m CROSS JOIN requested r
    LEFT JOIN memory_turn_source_v1 o ON o.id = r.id AND o.updated_at = r.updated_at
    LEFT JOIN memory_version_replacement_v1 v ON v.id = r.id AND v.updated_at = r.updated_at
    WHERE m.id = 1 AND (o.id IS NOT NULL OR v.id IS NOT NULL)`);
	const sourcesExist = db.prepare("SELECT 1 FROM memory_turn_source_v1 LIMIT 1");
	const pruneSources = db.prepare(`DELETE FROM memory_turn_source_v1 WHERE id NOT IN (
    SELECT o.id FROM json_each(?, '$.items') j CROSS JOIN memory_turn_source_v1 o
    WHERE o.id = json_extract(j.value, '$.id') AND o.updated_at = json_extract(j.value, '$.updatedAt')
      AND json_extract(j.value, '$.scope') = 'session' AND json_extract(j.value, '$.source') = 'confirmed-suggestion')`);
	const recordSource = db.prepare("INSERT OR REPLACE INTO memory_turn_source_v1 VALUES (?, ?, ?, ?)");
	const moveSource = db.prepare("UPDATE memory_turn_source_v1 SET updated_at = ? WHERE id = ? AND updated_at = ?");
	const recordReplacement = db.prepare("INSERT OR REPLACE INTO memory_version_replacement_v1 VALUES (?, ?, ?)");
	const moveReplacement = db.prepare("UPDATE memory_version_replacement_v1 SET updated_at = ? WHERE id = ? AND updated_at = ?");
	const replacementsExist = db.prepare("SELECT 1 FROM memory_version_replacement_v1 LIMIT 1");
	const pruneReplacements = db.prepare(`DELETE FROM memory_version_replacement_v1 WHERE id NOT IN (
    SELECT v.id FROM json_each(?, '$.items') j CROSS JOIN memory_version_replacement_v1 v
    WHERE v.id = json_extract(j.value, '$.id') AND v.updated_at = json_extract(j.value, '$.updatedAt'))`);
	const review = openMemoryReview(db);
	const growth = openGrowthObservations(db);
	const onDismissed = (now) => review.record(now, "dismissed");
	const growthReview = openGrowthMemoryReview(db, onDismissed);
	const turnQueue = openTurnQueue(db, principal, (digest) => confirmation.get(digest) !== void 0, onDismissed, growthReview);
	function readGrowthReport({ startAt, asOf }) {
		db.exec("BEGIN");
		try {
			const decisions = review.readReport(startAt, asOf);
			const dailyConfirmed = decisions?.confirmed ? review.readDailyConfirmed(startAt, asOf) : [];
			const conversation = growth.readReport(startAt, asOf);
			db.exec("COMMIT");
			if (decisions === void 0 && conversation === void 0) return void 0;
			return {
				...decisions === void 0 ? {} : { decisions },
				...dailyConfirmed.length === 0 ? {} : { dailyConfirmed },
				...conversation === void 0 ? {} : { conversation }
			};
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	}
	return {
		dispatch(operation, args) {
			if (operation === "turn-retention") return turnQueue.policy();
			if (operation === "set-turn-retention") return turnQueue.setRetention(args[0] === true);
			if (operation === "read-turn-queue") return turnQueue.snapshot(Number(args[0]));
			if (operation === "read-review-stats") return review.read(Number(args[0]));
			if (operation === "set-review-mode") return review.setMode(...args);
			if (operation === "read-growth-report") return readGrowthReport(args[0]);
			if (operation === "read-growth-observation-state") return growth.read(Number(args[0]));
			if (operation === "set-growth-observation-mode") return growth.setMode(...args);
			if (operation === "record-growth-observation") return growth.record(...args);
			if (operation === "admit-growth-capture") return growth.admitCapture(...args);
			if (operation === "list-growth-captures") return growth.listCaptures(Number(args[0]));
			if (operation === "growth-capture-is-current") return growth.isCaptureCurrent(...args);
			if (operation === "settle-growth-capture") return growth.settleCapture(...args);
			if (operation === "read-growth-memory-review-state") return growthReview.state(Number(args[0]));
			if (operation === "set-growth-memory-review-enabled") return growthReview.setEnabled(...args);
			if (operation === "next-growth-memory-review-work") return growthReview.next(Number(args[0]));
			if (operation === "is-growth-memory-review-work-current") return growthReview.isWorkCurrent(...args);
			if (operation === "finish-growth-memory-review-work") return growthReview.finish(...args);
			if (operation === "list-growth-memory-review-candidates") return growthReview.candidates(Number(args[0]));
			if (operation === "is-growth-memory-review-candidate-current") return growthReview.isCurrentCandidate(...args);
			if (operation === "dismiss-growth-memory-review-candidate") return growthReview.dismissCandidate(...args);
			if (operation === "dismiss-growth-memory-review-source") return growthReview.dismissSource(...args);
			if (operation === "retain-turn-candidate") return turnQueue.retain(...args);
			if (operation === "discard-turn-candidate") return turnQueue.discard(String(args[0]));
			if (operation === "dismiss-turn-candidate") return turnQueue.dismiss(...args);
			if (operation === "read-version-evidence") {
				const [id, updatedAt] = args;
				const row = readEvidence.get(id, updatedAt);
				if (!row) return readRevision.get() ? { value: void 0 } : void 0;
				const item = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal).items.find((record) => record.id === id && record.updatedAt === updatedAt);
				if (!item) return { value: void 0 };
				const value = { item };
				if (typeof row.replaces_updated_at === "number") value.replacesUpdatedAt = row.replaces_updated_at;
				if (item.scope === "session" && item.source === "confirmed-suggestion" && item.sessionId && typeof row.event_seq === "number" && typeof row.event_time === "number") value.source = {
					sessionId: item.sessionId,
					seq: row.event_seq,
					time: row.event_time
				};
				return { value };
			}
			if (operation === "has-confirmed-turn" || operation === "has-reviewed-turn") {
				const [digest] = args;
				if (operation === "has-reviewed-turn" && turnQueue.wasDismissed(digest)) return { value: true };
				if (!readRevision.get()) return void 0;
				return { value: confirmation.get(digest) !== void 0 };
			}
			if (operation === "read" || operation === "recall" || operation === "read-record") {
				const row = read.get();
				if (!row) return void 0;
				const snapshot = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal);
				if (operation === "recall") {
					const [query] = args;
					const indexed = query.indexed !== void 0 && memoryIndexGeneration(snapshot).revision === query.indexed.revision;
					return { value: summarizeRecall(snapshot.items, query, indexed) };
				}
				if (operation === "read-record") {
					const [query, id, updatedAt] = args;
					return { value: findRecallRecord(snapshot.items, query, id, updatedAt) };
				}
				const [checks = []] = args;
				const deletedDigests = checks.length ? readDeleted.all(JSON.stringify(checks)).map((row) => String(row.digest)) : [];
				return {
					revision: Number(row.revision),
					snapshot,
					deletedDigests
				};
			}
			if (operation !== "write") throw new Error("Invalid memory database operation");
			const [expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord, versionChange, legacyReplacements = []] = args;
			assertMemorySnapshot(snapshot, principal);
			return transaction(db, () => {
				const stored = readRevision.get()?.revision;
				const actual = stored === void 0 ? void 0 : Number(stored);
				if (actual !== expected) throw Object.assign(/* @__PURE__ */ new Error("Memory was updated"), { code: "write-conflict" });
				const revision = (actual ?? 0) + 1;
				if (pendingTurn) {
					const [digest] = confirmedTurnDigests;
					if (!digest || !turnQueue.take(pendingTurn.id, digest, pendingTurn.now) && !growthReview.take(pendingTurn.id, digest, pendingTurn.now)) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion is unavailable"), { code: "turn-candidate-unavailable" });
				}
				for (const digest of deletedDigests) recordDeletion.run(digest);
				for (const digest of confirmedTurnDigests) {
					if (turnQueue.wasDismissed(digest)) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion is unavailable"), { code: "turn-candidate-unavailable" });
					if (recordConfirmation.run(digest).changes === 0) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion already confirmed"), { code: "turn-already-confirmed" });
					turnQueue.discardOrigin(digest);
					growthReview.discardOrigin(digest);
				}
				const payload = JSON.stringify(snapshot);
				for (const link of legacyReplacements) recordReplacement.run(link.id, link.updatedAt, link.replacesUpdatedAt);
				if (versionChange) {
					const { id, before, after, replacesContent, keepsTurnSource } = versionChange;
					if (replacesContent) recordReplacement.run(id, after, before);
					else moveReplacement.run(after, id, before);
					if (keepsTurnSource) moveSource.run(after, id, before);
				}
				if (replacementsExist.get()) pruneReplacements.run(payload);
				if (sourcesExist.get()) pruneSources.run(payload);
				if (sourceRecord) {
					const { id, source } = sourceRecord;
					const saved = snapshot.items.find((item) => item.id === id && item.source === "confirmed-suggestion" && item.sessionId === source.sessionId);
					if (!saved) throw new Error("Missing confirmed memory for turn source");
					recordSource.run(saved.id, saved.updatedAt, source.seq, source.time);
					review.record(saved.updatedAt, "confirmed");
				}
				db.prepare("INSERT OR REPLACE INTO memory_snapshot VALUES (1, ?, ?)").run(revision, payload);
				return revision;
			});
		},
		close() {
			db.close();
		}
	};
}
//#endregion
export { openSqliteEndpoint };
