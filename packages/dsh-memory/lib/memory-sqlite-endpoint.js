import { F as normalizeMemorySnapshot, O as assertMemorySnapshot, a as findRecallRecord, l as summarizeRecall, t as memoryIndexGeneration } from "./memory-index-generation-CTUX9V30.js";
import { createRequire } from "node:module";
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
      ) STRICT, WITHOUT ROWID;`);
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
	return {
		dispatch(operation, args) {
			if (operation === "has-confirmed-turn") {
				if (!readRevision.get()) return void 0;
				const [digest] = args;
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
			const [expected, snapshot, deletedDigests, confirmedTurnDigests] = args;
			assertMemorySnapshot(snapshot, principal);
			return transaction(db, () => {
				const stored = readRevision.get()?.revision;
				const actual = stored === void 0 ? void 0 : Number(stored);
				if (actual !== expected) throw Object.assign(/* @__PURE__ */ new Error("Memory was updated"), { code: "write-conflict" });
				const revision = (actual ?? 0) + 1;
				for (const digest of deletedDigests) recordDeletion.run(digest);
				for (const digest of confirmedTurnDigests) if (recordConfirmation.run(digest).changes === 0) throw Object.assign(/* @__PURE__ */ new Error("Turn suggestion already confirmed"), { code: "turn-already-confirmed" });
				db.prepare("INSERT OR REPLACE INTO memory_snapshot VALUES (1, ?, ?)").run(revision, JSON.stringify(snapshot));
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
