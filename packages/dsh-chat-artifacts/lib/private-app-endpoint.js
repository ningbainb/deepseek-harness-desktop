import { T as asObject, a as PRIVATE_APP_STATE_KEY, c as appStorageInput, d as parsePrivateAppSyncRecords, f as privateAppDefinition, g as tableCells, i as PRIVATE_APP_KIND, l as parseFlashcardReview, m as keepsTableFields, u as parsePrivateAppBundle, v as tableRowKey } from "./private-app-DcMCf-ug.js";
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
//#region src/host/private-app-endpoint.ts
function fail(code) {
	throw Object.assign(/* @__PURE__ */ new Error("Private app database request failed"), { code });
}
const revision = (json) => createHash("sha256").update(json).digest("hex");
function encodeEntry(key, value) {
	let json;
	try {
		json = JSON.stringify(value);
	} catch {
		return fail("invalid");
	}
	if (typeof json !== "string") return fail("invalid");
	const valueBytes = Buffer.byteLength(json);
	if (valueBytes > 98304) return fail("value-too-large");
	return {
		key,
		json,
		bytes: valueBytes + Buffer.byteLength(key)
	};
}
function prepareStore(db, name) {
	db.exec(`
    CREATE TABLE IF NOT EXISTS ${name} (
      principal TEXT NOT NULL,
      app TEXT NOT NULL,
      definition TEXT NOT NULL,
      revision INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (principal, app)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS ${name}_value (
      principal TEXT NOT NULL,
      app TEXT NOT NULL,
      key TEXT NOT NULL,
      json TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes > 0),
      PRIMARY KEY (principal, app, key)
    ) WITHOUT ROWID;
  `);
	return {
		insert: db.prepare(`INSERT INTO ${name} (principal, app, definition, revision, pinned, updated_at) VALUES (?, ?, ?, ?, ?, ?)`),
		pin: db.prepare(`UPDATE ${name} SET pinned = ?, updated_at = ? WHERE principal = ? AND app = ?`),
		revise: db.prepare(`UPDATE ${name} SET definition = ?, revision = revision + 1, updated_at = ? WHERE principal = ? AND app = ? AND revision = ?`),
		rows: db.prepare(`SELECT key, json FROM ${name}_value WHERE principal = ? AND app = ? ORDER BY key`),
		keys: db.prepare(`SELECT key FROM ${name}_value WHERE principal = ? AND app = ? ORDER BY key`),
		value: db.prepare(`SELECT json, bytes FROM ${name}_value WHERE principal = ? AND app = ? AND key = ?`),
		usage: db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS count FROM ${name}_value WHERE principal = ? AND app = ?`),
		set: db.prepare(`
      INSERT INTO ${name}_value (principal, app, key, json, bytes) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(principal, app, key) DO UPDATE SET json = excluded.json, bytes = excluded.bytes
    `),
		remove: db.prepare(`DELETE FROM ${name}_value WHERE principal = ? AND app = ? AND key = ?`),
		total: db.prepare(`SELECT COALESCE(SUM(v.bytes), 0) AS bytes FROM ${name}_value AS v
      JOIN ${name} AS a USING (principal, app) WHERE a.principal = ?`)
	};
}
function prepareApps(db) {
	const legacy = prepareStore(db, "private_app");
	const tables = prepareStore(db, "private_table_app");
	db.exec(`
    CREATE TEMP VIEW all_private_apps AS
      SELECT *, 0 AS is_table FROM private_app UNION ALL SELECT *, 1 FROM private_table_app;
    CREATE TEMP VIEW preview_tables AS
      SELECT * FROM private_app WHERE CASE WHEN json_valid(definition) THEN json_extract(definition, '$.kind') END = 'table';
  `);
	if (db.prepare("SELECT 1 FROM preview_tables LIMIT 1").get()) transaction(db, () => db.exec(`
    INSERT INTO private_table_app SELECT * FROM preview_tables;
    INSERT INTO private_table_app_value SELECT v.* FROM private_app_value AS v JOIN preview_tables USING (principal, app);
    DELETE FROM private_app_value WHERE (principal, app) IN (SELECT principal, app FROM preview_tables);
    DELETE FROM private_app WHERE (principal, app) IN (SELECT principal, app FROM preview_tables);
  `));
	return {
		legacy,
		tables
	};
}
function openSqliteEndpoint(options) {
	const path = asObject(options)?.path;
	if (typeof path !== "string") return fail("invalid");
	const db = openPrivateSqlite(path);
	let stores;
	try {
		stores = prepareApps(db);
	} catch (error) {
		db.close();
		throw error;
	}
	const { legacy, tables } = stores;
	const app = db.prepare("SELECT definition, revision, pinned, is_table FROM all_private_apps WHERE principal = ? AND app = ?");
	const appCount = db.prepare("SELECT COUNT(*) AS count FROM all_private_apps WHERE principal = ?");
	function scope(args) {
		const [principal, app] = args;
		if (typeof principal !== "string" || !principal || principal.length > 256 || typeof app !== "string" || !/^(?:app_[a-f0-9]{32}|mcp_[a-f0-9]{64})$/u.test(app)) return fail("invalid");
		return {
			principal,
			app
		};
	}
	function describe(id, row) {
		if (typeof row.definition !== "string" || typeof row.revision !== "number") return fail("unavailable");
		return {
			card: {
				...privateAppDefinition(JSON.parse(row.definition)),
				kindMarker: PRIVATE_APP_KIND,
				appId: id,
				revision: row.revision
			},
			pinned: row.pinned === 1
		};
	}
	function storage(operation, scope, input, store = legacy) {
		const { keys, value, usage, set, remove } = store;
		const args = [scope.principal, scope.app];
		const data = appStorageInput(operation, input);
		if (operation === "keys") return { keys: keys.all(...args).map((row) => row.key) };
		const key = String(data.key);
		if (operation === "get") {
			const found = value.get(...args, key);
			return found && typeof found.json === "string" ? {
				found: true,
				value: JSON.parse(found.json),
				revision: revision(found.json)
			} : {
				found: false,
				revision: null
			};
		}
		return transaction(db, () => {
			let next = data.value;
			if (scope.app.startsWith("app_")) {
				const row = app.get(...args);
				if (!row) return fail("not-found");
				const { fields } = privateAppDefinition(JSON.parse(String(row.definition)));
				if (fields) {
					if (row.revision !== data.appRevision || !Object.hasOwn(data, "expected")) return fail("revision-conflict");
					try {
						tableRowKey(key);
						if (operation === "set") next = tableCells(fields, data.value);
					} catch {
						return fail("invalid");
					}
				}
			}
			const old = value.get(...args, key);
			if (Object.hasOwn(data, "expected") && data.expected !== (typeof old?.json === "string" ? revision(old.json) : null)) return fail("revision-conflict");
			if (operation === "delete") return { deleted: Number(remove.run(...args, key).changes) !== 0 };
			const entry = encodeEntry(key, next);
			const current = usage.get(...args);
			if (Number(current?.bytes) - Number(old?.bytes ?? 0) + entry.bytes > 5242880 || !old && Number(current?.count) >= 512) return fail("quota");
			set.run(...args, entry.key, entry.json, entry.bytes);
			return {
				saved: true,
				revision: revision(entry.json)
			};
		});
	}
	function tableBatch(owner, appRevision, input) {
		const { value, usage, set, remove } = tables;
		const batch = asObject(input);
		const entries = batch?.entries;
		if (!Array.isArray(entries) || !entries.length || entries.length > 512 || batch?.operation !== "append" && batch?.operation !== "undo") return fail("invalid");
		const identity = [owner.principal, owner.app];
		return transaction(db, () => {
			const current = app.get(...identity);
			if (!current || current.revision !== appRevision) return fail("revision-conflict");
			const { fields } = privateAppDefinition(JSON.parse(String(current.definition)));
			if (!fields) return fail("invalid");
			const budget = usage.get(...identity);
			let bytes = Number(budget?.bytes);
			if (batch.operation === "append" && Number(budget?.count) + entries.length > 512) return fail("quota");
			const revisions = [];
			for (const raw of entries) {
				const item = asObject(raw);
				if (!item || Object.keys(item).length !== 2) return fail("invalid");
				let key;
				try {
					key = tableRowKey(item.key);
				} catch {
					return fail("invalid");
				}
				const existing = value.get(...identity, key);
				if (batch.operation === "undo") {
					if (typeof existing?.json !== "string" || item.revision !== revision(existing.json)) return fail("revision-conflict");
					remove.run(...identity, key);
					continue;
				}
				if (existing) return fail("revision-conflict");
				let cells;
				try {
					cells = tableCells(fields, item.value);
				} catch {
					return fail("invalid");
				}
				const entry = encodeEntry(key, cells);
				bytes += entry.bytes;
				if (bytes > 5242880) return fail("quota");
				set.run(...identity, key, entry.json, entry.bytes);
				revisions.push(revision(entry.json));
			}
			return revisions;
		});
	}
	function addApp(owner, data, entries, pinned) {
		const definition = privateAppDefinition(data);
		const values = entries.map((item) => encodeEntry(item.key, item.value));
		if (values.reduce((bytes, entry) => bytes + entry.bytes, 0) > 5242880) return fail("quota");
		return transaction(db, () => {
			const count = appCount.get(owner.principal);
			if (Number(count?.count) >= 128) return fail("app-limit");
			const args = [owner.principal, owner.app];
			if (app.get(...args)) return fail("revision-conflict");
			const { insert, set } = definition.kind === "table" ? tables : legacy;
			const json = JSON.stringify(definition);
			insert.run(...args, json, 1, Number(pinned), Date.now());
			for (const item of values) set.run(...args, item.key, item.json, item.bytes);
			return describe(owner.app, {
				definition: json,
				revision: 1,
				pinned: Number(pinned)
			});
		});
	}
	function bundle(principal, id, json, withData) {
		const definition = privateAppDefinition(JSON.parse(json));
		const { rows } = definition.kind === "table" ? tables : legacy;
		return {
			format: "dshapp",
			version: 1,
			definition,
			entries: withData ? rows.all(principal, id).map((item) => ({
				key: item.key,
				value: JSON.parse(String(item.json))
			})) : []
		};
	}
	function exportSync(principal) {
		const snapshot = db.prepare("SELECT app, definition, revision, pinned FROM all_private_apps WHERE principal = ? ORDER BY updated_at DESC, app");
		db.exec("BEGIN");
		try {
			if (Number(legacy.total.get(principal)?.bytes) + Number(tables.total.get(principal)?.bytes) > 28 * 1024 * 1024) return fail("quota");
			return snapshot.all(principal).map((row) => ({
				id: String(row.app),
				revision: row.revision,
				pinned: row.pinned === 1,
				bundle: bundle(principal, String(row.app), String(row.definition), true)
			}));
		} finally {
			db.exec("ROLLBACK");
		}
	}
	function restoreSync(principal, raw) {
		const records = parsePrivateAppSyncRecords(raw);
		return transaction(db, () => {
			const newRecords = records.filter((record) => !app.get(principal, record.id));
			if (Number(appCount.get(principal)?.count) + newRecords.length > 128) return fail("app-limit");
			const restoredAt = Date.now();
			for (const [index, { id, revision, pinned, bundle }] of newRecords.entries()) {
				const { insert, set } = bundle.definition.kind === "table" ? tables : legacy;
				insert.run(principal, id, JSON.stringify(bundle.definition), revision, pinned ? 1 : 0, restoredAt - index);
				for (const item of bundle.entries) {
					const entry = encodeEntry(item.key, item.value);
					set.run(principal, id, entry.key, entry.json, entry.bytes);
				}
			}
			return {
				added: newRecords.length,
				skipped: records.length - newRecords.length
			};
		});
	}
	async function reviewFlashcard(owner, input) {
		let review;
		try {
			review = parseFlashcardReview(input);
		} catch {
			return fail("invalid");
		}
		const { cardId, grade, expected } = review;
		const key = PRIVATE_APP_STATE_KEY;
		const current = storage("get", owner, { key });
		if (!("value" in current) || current.revision !== expected) return fail("revision-conflict");
		const state = asObject(current.value);
		if (!Array.isArray(state?.entries)) return fail("invalid");
		const entries = state.entries;
		const index = entries.findIndex((item) => asObject(item)?.id === cardId);
		const card = asObject(entries[index]);
		if (!card || typeof card.text !== "string" || !card.text.trim() || typeof card.detail !== "string" || !card.detail.trim()) return fail("invalid");
		const now = /* @__PURE__ */ new Date();
		if (typeof card.due === "number" && Number.isSafeInteger(card.due) && card.due > now.getTime()) return fail("revision-conflict");
		const { scheduleFlashcard } = await import("./flashcard-schedule-D-g0he49.js");
		const next = {
			...state,
			entries: entries.with(index, scheduleFlashcard(card, grade, now))
		};
		const saved = storage("set", owner, {
			key,
			value: next,
			expected
		});
		if (typeof saved.revision !== "string") return fail("unavailable");
		return {
			value: next,
			revision: saved.revision
		};
	}
	return {
		dispatch(operation, args) {
			const owner = scope(args);
			const identity = [owner.principal, owner.app];
			if (operation === "mcp-storage" && owner.app.startsWith("mcp_")) return storage(String(args[2]), owner, asObject(args[3]) ?? {});
			if (!owner.app.startsWith("app_")) return fail("invalid");
			if (operation === "sync-export") return exportSync(owner.principal);
			if (operation === "sync-restore") return restoreSync(owner.principal, args[2]);
			if (operation === "list-pinned" || operation === "list-unpinned") return db.prepare("SELECT app, definition, revision, pinned FROM all_private_apps WHERE principal = ? AND pinned = ? ORDER BY updated_at DESC, app").all(owner.principal, Number(operation === "list-pinned")).map((row) => describe(String(row.app), row).card);
			if (operation === "create") return addApp(owner, args[2], [], false);
			if (operation === "import") {
				const bundle = parsePrivateAppBundle(args[2]);
				return addApp(owner, bundle.definition, bundle.entries, true);
			}
			if (operation === "export") {
				db.exec("BEGIN");
				try {
					const current = app.get(...identity);
					if (!current) return fail("not-found");
					return bundle(owner.principal, owner.app, String(current.definition), args[2] === true);
				} finally {
					db.exec("ROLLBACK");
				}
			}
			const row = app.get(...identity);
			if (!row) return fail("not-found");
			const store = row.is_table === 1 ? tables : legacy;
			switch (operation) {
				case "describe": return describe(owner.app, row);
				case "table-batch": return tableBatch(owner, args[2], args[3]);
				case "table-rows":
					if (!privateAppDefinition(JSON.parse(String(row.definition))).fields) return fail("kind-conflict");
					return tables.rows.all(...identity).map((item) => ({
						key: item.key,
						value: JSON.parse(String(item.json)),
						revision: revision(String(item.json))
					}));
				case "storage": return storage(String(args[2]), owner, asObject(args[3]) ?? {}, store);
				case "review-flashcard":
					if (privateAppDefinition(JSON.parse(String(row.definition))).kind !== "flashcards") return fail("kind-conflict");
					return reviewFlashcard(owner, args[2]);
				case "pin":
					store.pin.run(args[2] === true ? 1 : 0, Date.now(), ...identity);
					return { pinned: args[2] === true };
				case "revise": {
					const definition = privateAppDefinition(args[2]);
					const previous = privateAppDefinition(JSON.parse(String(row.definition)));
					if (previous.kind !== definition.kind || previous.fields && !keepsTableFields(previous.fields, definition.fields)) return fail("kind-conflict");
					const result = store.revise.run(JSON.stringify(definition), Date.now(), ...identity, Number(args[3]));
					if (Number(result.changes) !== 1) return fail("revision-conflict");
					return describe(owner.app, app.get(...identity));
				}
				default: return fail("invalid");
			}
		},
		close() {
			db.close();
		}
	};
}
//#endregion
export { openSqliteEndpoint };
