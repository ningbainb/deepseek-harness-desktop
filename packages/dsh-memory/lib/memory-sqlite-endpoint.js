import { N as assertMemoryItem, P as assertMemorySnapshot, V as normalizeMemorySnapshot, a as TURN_CANDIDATE_RETENTION_MS, d as findRecallRecord, h as summarizeRecall, i as isMemoryReviewMode, n as parseGrowthObservationSource, o as parseTurnSource, r as DEFAULT_MEMORY_REVIEW_STATS, s as memoryIndexGeneration, t as DEFAULT_GROWTH_OBSERVATION_STATE } from "./growth-observations-Czt3pRVl.js";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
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
function openTurnQueue(db, principal, confirmed, onDismissed) {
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
				if (Number(count.get()?.count) >= 32) return void 0;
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
	function read(now) {
		const day = Math.floor(now / DAY_MS);
		const row = recount.get(day - REVIEW_DAYS + 1, day);
		if (!isMemoryReviewMode(row?.mode)) return { ...DEFAULT_MEMORY_REVIEW_STATS };
		return {
			mode: row.mode,
			revision: Number(row.revision),
			confirmed: Number(row.confirmed),
			dismissed: Number(row.dismissed)
		};
	}
	return {
		read,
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
const RETENTION_MS = 30 * 864e5;
function isSafeTimestamp(value) {
	return Number.isSafeInteger(value) && value >= 0;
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
  CREATE INDEX IF NOT EXISTS memory_growth_observation_time_v1 ON memory_growth_observation_v1 (event_time);`);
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
	const summarize = db.prepare(`SELECT p.mode, p.revision,
    coalesce(sum(o.kind = 'correction'), 0) AS corrections,
    coalesce(sum(o.kind = 'memory-request'), 0) AS memory_requests, max(o.event_time) AS last_observed_at
    FROM memory_growth_mode_v1 p LEFT JOIN memory_growth_observation_v1 o
      ON p.mode <> 'off' AND o.event_time > max(?, p.expired_through) AND o.event_time <= ?
    WHERE p.id = 1 GROUP BY p.mode, p.revision`);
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
	function read(now) {
		if (!isSafeTimestamp(now)) throw new Error("Invalid growth observation time");
		const row = summarize.get(now - RETENTION_MS, now);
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
	return {
		read,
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
			if (!item || !isSafeTimestamp(now) || !isSafeTimestamp(revision) || item.time > now || item.time <= now - RETENTION_MS) return false;
			return transaction(db, () => {
				const current = grant();
				if (current.mode !== "active" || current.revision !== revision || item.inputTime < current.activeSince) return false;
				const expiresThrough = Math.max(current.expiredThrough, now - RETENTION_MS);
				if (item.time <= expiresThrough) return false;
				if (expire.run(expiresThrough).changes > 0) rememberExpiry.run(expiresThrough);
				if (Number(count.get()?.count) >= MAX_OBSERVATIONS) return false;
				return insert.run(item.sessionId, item.seq, item.time, item.inputSeq, item.inputTime, item.workspaceId ?? null, revision, item.kind).changes === 1;
			});
		}
	};
}
//#endregion
//#region src/host/memory-sqlite-endpoint.ts
function openSqliteEndpoint({ path, principal }) {
	const db = openPrivateSqlite(path);
	try {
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
      ) STRICT, WITHOUT ROWID;`);
			initializeTurnQueue(db);
			initializeMemoryReview(db);
			initializeGrowthObservations(db);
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
	const readSource = db.prepare(`SELECT m.payload, o.event_seq, o.event_time
    FROM memory_snapshot m JOIN memory_turn_source_v1 o ON o.id = ? AND o.updated_at = ?
    WHERE m.id = 1`);
	const sourcesExist = db.prepare("SELECT 1 FROM memory_turn_source_v1 LIMIT 1");
	const pruneSources = db.prepare(`DELETE FROM memory_turn_source_v1 WHERE id NOT IN (
    SELECT o.id FROM json_each(?, '$.items') j CROSS JOIN memory_turn_source_v1 o
    WHERE o.id = json_extract(j.value, '$.id') AND o.updated_at = json_extract(j.value, '$.updatedAt')
      AND json_extract(j.value, '$.scope') = 'session' AND json_extract(j.value, '$.source') = 'confirmed-suggestion')`);
	const recordSource = db.prepare("INSERT OR REPLACE INTO memory_turn_source_v1 VALUES (?, ?, ?, ?)");
	const review = openMemoryReview(db);
	const growth = openGrowthObservations(db);
	const turnQueue = openTurnQueue(db, principal, (digest) => confirmation.get(digest) !== void 0, (now) => review.record(now, "dismissed"));
	return {
		dispatch(operation, args) {
			if (operation === "turn-retention") return turnQueue.policy();
			if (operation === "set-turn-retention") return turnQueue.setRetention(args[0] === true);
			if (operation === "read-turn-queue") return turnQueue.snapshot(Number(args[0]));
			if (operation === "read-review-stats") return review.read(Number(args[0]));
			if (operation === "set-review-mode") return review.setMode(...args);
			if (operation === "read-growth-observation-state") return growth.read(Number(args[0]));
			if (operation === "set-growth-observation-mode") return growth.setMode(...args);
			if (operation === "record-growth-observation") return growth.record(...args);
			if (operation === "retain-turn-candidate") return turnQueue.retain(...args);
			if (operation === "discard-turn-candidate") return turnQueue.discard(String(args[0]));
			if (operation === "dismiss-turn-candidate") return turnQueue.dismiss(...args);
			if (operation === "read-turn-source") {
				const [id, updatedAt] = args;
				const row = readSource.get(id, updatedAt);
				if (!row) return void 0;
				const item = normalizeMemorySnapshot(JSON.parse(String(row.payload)), principal).items.find((record) => record.id === id && record.updatedAt === updatedAt);
				if (item?.scope !== "session" || item.source !== "confirmed-suggestion" || !item.sessionId) return void 0;
				return {
					item,
					source: {
						sessionId: item.sessionId,
						seq: Number(row.event_seq),
						time: Number(row.event_time)
					}
				};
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
			const [expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord] = args;
			assertMemorySnapshot(snapshot, principal);
			return transaction(db, () => {
				const stored = readRevision.get()?.revision;
				const actual = stored === void 0 ? void 0 : Number(stored);
				if (actual !== expected) throw Object.assign(/* @__PURE__ */ new Error("Memory was updated"), { code: "write-conflict" });
				const revision = (actual ?? 0) + 1;
				if (pendingTurn && (!confirmedTurnDigests[0] || !turnQueue.take(pendingTurn.id, confirmedTurnDigests[0], pendingTurn.now))) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion is unavailable"), { code: "turn-candidate-unavailable" });
				for (const digest of deletedDigests) recordDeletion.run(digest);
				for (const digest of confirmedTurnDigests) {
					if (turnQueue.wasDismissed(digest)) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion is unavailable"), { code: "turn-candidate-unavailable" });
					if (recordConfirmation.run(digest).changes === 0) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion already confirmed"), { code: "turn-already-confirmed" });
					turnQueue.discardOrigin(digest);
				}
				const payload = JSON.stringify(snapshot);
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
