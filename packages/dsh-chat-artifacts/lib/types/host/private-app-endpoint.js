import { createHash } from 'node:crypto';
import { asObject } from "../core/mcp-apps.js";
import { APP_ENTRY_LIMIT, APP_STORAGE_QUOTA, APP_VALUE_LIMIT, appStorageInput, parseFlashcardReview, parsePrivateAppBundle, parsePrivateAppSyncRecords, privateAppDefinition, PRIVATE_APP_KIND, PRIVATE_APP_STATE_KEY, } from "../core/private-app.js";
import { openPrivateSqlite, transaction } from "./private-sqlite.js";
function fail(code) { throw Object.assign(new Error('Private app database request failed'), { code }); }
const revision = (json) => createHash('sha256').update(json).digest('hex');
function encodeEntry(key, value) {
    let json;
    try {
        json = JSON.stringify(value);
    }
    catch {
        return fail('invalid');
    }
    if (typeof json !== 'string')
        return fail('invalid');
    const valueBytes = Buffer.byteLength(json);
    if (valueBytes > APP_VALUE_LIMIT)
        return fail('value-too-large');
    return { key, json, bytes: valueBytes + Buffer.byteLength(key) };
}
function createSchema(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS private_app (
      principal TEXT NOT NULL,
      app TEXT NOT NULL,
      definition TEXT NOT NULL,
      revision INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (principal, app)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS private_app_value (
      principal TEXT NOT NULL,
      app TEXT NOT NULL,
      key TEXT NOT NULL,
      json TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes > 0),
      PRIMARY KEY (principal, app, key)
    ) WITHOUT ROWID;
  `);
}
export function openSqliteEndpoint(options) {
    const path = asObject(options)?.path;
    if (typeof path !== 'string')
        return fail('invalid');
    const db = openPrivateSqlite(path);
    try {
        createSchema(db);
    }
    catch (error) {
        db.close();
        throw error;
    }
    const app = db.prepare('SELECT definition, revision, pinned FROM private_app WHERE principal = ? AND app = ?');
    const rows = db.prepare('SELECT key, json FROM private_app_value WHERE principal = ? AND app = ? ORDER BY key');
    const keys = db.prepare('SELECT key FROM private_app_value WHERE principal = ? AND app = ? ORDER BY key');
    const value = db.prepare('SELECT json, bytes FROM private_app_value WHERE principal = ? AND app = ? AND key = ?');
    const usage = db.prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS count FROM private_app_value WHERE principal = ? AND app = ?');
    const set = db.prepare(`
    INSERT INTO private_app_value (principal, app, key, json, bytes) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(principal, app, key) DO UPDATE SET json = excluded.json, bytes = excluded.bytes
  `);
    const remove = db.prepare('DELETE FROM private_app_value WHERE principal = ? AND app = ? AND key = ?');
    const appCount = db.prepare('SELECT COUNT(*) AS count FROM private_app WHERE principal = ?');
    const insert = db.prepare('INSERT INTO private_app (principal, app, definition, revision, pinned, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    function scope(args) {
        const [principal, app] = args;
        if (typeof principal !== 'string' || !principal || principal.length > 256 || typeof app !== 'string'
            || !/^(?:app_[a-f0-9]{32}|mcp_[a-f0-9]{64})$/u.test(app))
            return fail('invalid');
        return { principal, app };
    }
    function describe(id, row) {
        if (typeof row.definition !== 'string' || typeof row.revision !== 'number')
            return fail('unavailable');
        const card = {
            ...privateAppDefinition(JSON.parse(row.definition)), kindMarker: PRIVATE_APP_KIND,
            appId: id, revision: row.revision,
        };
        return { card, pinned: row.pinned === 1 };
    }
    function storage(operation, scope, input) {
        const args = [scope.principal, scope.app];
        const data = appStorageInput(operation, input);
        if (operation === 'keys')
            return { keys: keys.all(...args).map(row => row.key) };
        const key = String(data.key);
        if (operation === 'get') {
            const found = value.get(...args, key);
            return found && typeof found.json === 'string'
                ? { found: true, value: JSON.parse(found.json), revision: revision(found.json) }
                : { found: false, revision: null };
        }
        if (operation === 'delete')
            return { deleted: Number(remove.run(...args, key).changes) !== 0 };
        const entry = encodeEntry(key, data.value);
        return transaction(db, () => {
            const old = value.get(...args, key);
            if (Object.hasOwn(data, 'expected') && data.expected !== (typeof old?.json === 'string' ? revision(old.json) : null))
                return fail('revision-conflict');
            const current = usage.get(...args);
            if (Number(current?.bytes) - Number(old?.bytes ?? 0) + entry.bytes > APP_STORAGE_QUOTA
                || !old && Number(current?.count) >= APP_ENTRY_LIMIT)
                return fail('quota');
            set.run(...args, entry.key, entry.json, entry.bytes);
            return { saved: true, revision: revision(entry.json) };
        });
    }
    function addApp(owner, data, entries, pinned) {
        const definition = privateAppDefinition(data);
        const values = entries.map(item => encodeEntry(item.key, item.value));
        if (values.reduce((bytes, entry) => bytes + entry.bytes, 0) > APP_STORAGE_QUOTA)
            return fail('quota');
        return transaction(db, () => {
            const count = appCount.get(owner.principal);
            if (Number(count?.count) >= 128)
                return fail('app-limit');
            const args = [owner.principal, owner.app];
            const json = JSON.stringify(definition);
            insert.run(...args, json, 1, Number(pinned), Date.now());
            for (const item of values)
                set.run(...args, item.key, item.json, item.bytes);
            return describe(owner.app, { definition: json, revision: 1, pinned: Number(pinned) });
        });
    }
    function exportSync(principal) {
        // Carry sidebar order in the existing backup array, newest first.
        const snapshot = db.prepare('SELECT app, definition, revision, pinned FROM private_app WHERE principal = ? ORDER BY updated_at DESC, app');
        const total = db.prepare(`
      SELECT COALESCE(SUM(value.bytes), 0) AS bytes FROM private_app_value AS value
      JOIN private_app AS app USING (principal, app) WHERE app.principal = ?
    `);
        db.exec('BEGIN');
        try {
            if (Number(total.get(principal)?.bytes) > 28 * 1024 * 1024)
                return fail('quota');
            return snapshot.all(principal).map(row => ({
                id: String(row.app), revision: row.revision, pinned: row.pinned === 1,
                bundle: {
                    format: 'dshapp', version: 1, definition: privateAppDefinition(JSON.parse(String(row.definition))),
                    entries: rows.all(principal, row.app).map(item => ({ key: item.key, value: JSON.parse(String(item.json)) })),
                },
            }));
        }
        finally {
            db.exec('ROLLBACK');
        }
    }
    function restoreSync(principal, raw) {
        const records = parsePrivateAppSyncRecords(raw);
        return transaction(db, () => {
            const newRecords = records.filter(record => !app.get(principal, record.id));
            if (Number(appCount.get(principal)?.count) + newRecords.length > 128)
                return fail('app-limit');
            const restoredAt = Date.now();
            for (const [index, { id, revision, pinned, bundle }] of newRecords.entries()) {
                insert.run(principal, id, JSON.stringify(bundle.definition), revision, pinned ? 1 : 0, restoredAt - index);
                for (const item of bundle.entries) {
                    const entry = encodeEntry(item.key, item.value);
                    set.run(principal, id, entry.key, entry.json, entry.bytes);
                }
            }
            return { added: newRecords.length, skipped: records.length - newRecords.length };
        });
    }
    async function reviewFlashcard(owner, input) {
        let review;
        try {
            review = parseFlashcardReview(input);
        }
        catch {
            return fail('invalid');
        }
        const { cardId, grade, expected } = review;
        const key = PRIVATE_APP_STATE_KEY;
        const current = storage('get', owner, { key });
        if (!('value' in current) || current.revision !== expected)
            return fail('revision-conflict');
        const state = asObject(current.value);
        if (!Array.isArray(state?.entries))
            return fail('invalid');
        const entries = state.entries;
        const index = entries.findIndex(item => asObject(item)?.id === cardId);
        const card = asObject(entries[index]);
        if (!card || typeof card.text !== 'string' || !card.text.trim() || typeof card.detail !== 'string' || !card.detail.trim())
            return fail('invalid');
        const now = new Date();
        if (typeof card.due === 'number' && Number.isSafeInteger(card.due) && card.due > now.getTime())
            return fail('revision-conflict');
        const { scheduleFlashcard } = await import("./flashcard-schedule.js");
        const next = { ...state, entries: entries.with(index, scheduleFlashcard(card, grade, now)) };
        const saved = storage('set', owner, { key, value: next, expected });
        if (typeof saved.revision !== 'string')
            return fail('unavailable');
        return { value: next, revision: saved.revision };
    }
    return {
        dispatch(operation, args) {
            const owner = scope(args);
            const identity = [owner.principal, owner.app];
            if (operation === 'mcp-storage' && owner.app.startsWith('mcp_')) {
                return storage(String(args[2]), owner, asObject(args[3]) ?? {});
            }
            if (!owner.app.startsWith('app_'))
                return fail('invalid');
            if (operation === 'sync-export')
                return exportSync(owner.principal);
            if (operation === 'sync-restore')
                return restoreSync(owner.principal, args[2]);
            if (operation === 'list-pinned') {
                const pinned = db.prepare('SELECT app, definition, revision, pinned FROM private_app WHERE principal = ? AND pinned = 1 ORDER BY updated_at DESC, app');
                return pinned.all(owner.principal).map(row => describe(String(row.app), row).card);
            }
            if (operation === 'create')
                return addApp(owner, args[2], [], false);
            if (operation === 'import') {
                const bundle = parsePrivateAppBundle(args[2]);
                // File imports have no chat card to reopen them from.
                return addApp(owner, bundle.definition, bundle.entries, true);
            }
            const row = app.get(...identity);
            if (!row)
                return fail('not-found');
            switch (operation) {
                case 'describe': return describe(owner.app, row);
                case 'storage': return storage(String(args[2]), owner, asObject(args[3]) ?? {});
                case 'review-flashcard': {
                    if (privateAppDefinition(JSON.parse(String(row.definition))).kind !== 'flashcards')
                        return fail('kind-conflict');
                    return reviewFlashcard(owner, args[2]);
                }
                case 'export': return {
                    format: 'dshapp', version: 1, definition: privateAppDefinition(JSON.parse(String(row.definition))),
                    entries: args[2] === true ? rows.all(...identity).map(item => ({ key: item.key, value: JSON.parse(String(item.json)) })) : [],
                };
                case 'pin': {
                    db.prepare('UPDATE private_app SET pinned = ?, updated_at = ? WHERE principal = ? AND app = ?')
                        .run(args[2] === true ? 1 : 0, Date.now(), ...identity);
                    return { pinned: args[2] === true };
                }
                case 'revise': {
                    const definition = privateAppDefinition(args[2]);
                    if (privateAppDefinition(JSON.parse(String(row.definition))).kind !== definition.kind)
                        return fail('kind-conflict');
                    const result = db.prepare('UPDATE private_app SET definition = ?, revision = revision + 1, updated_at = ? WHERE principal = ? AND app = ? AND revision = ?')
                        .run(JSON.stringify(definition), Date.now(), ...identity, Number(args[3]));
                    if (Number(result.changes) !== 1)
                        return fail('revision-conflict');
                    return describe(owner.app, app.get(...identity));
                }
                default: return fail('invalid');
            }
        },
        close() { db.close(); },
    };
}
