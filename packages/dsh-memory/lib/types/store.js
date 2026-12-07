import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { assertMemorySnapshot, emptyMemorySnapshot, isSafeMemoryId, MEMORY_SCHEMA_VERSION, MemoryValidationError, normalizeMemorySnapshot, } from "./core/schema.js";
import { findRecallRecord, summarizeRecall } from "./core/recall.js";
import { memoryIndexGeneration } from "./memory-index-generation.js";
import { describeMemoryVersionChange, readLegacyMemoryReplacements, updateLegacyMemoryReplacements, } from "./core/memory-versions.js";
import { SqliteWorkerClient } from "./sqlite-worker.js";
import { parseTurnSource } from "./core/turn-queue.js";
import { DEFAULT_MEMORY_REVIEW_STATS } from "./core/review-stats.js";
import { DEFAULT_GROWTH_OBSERVATION_STATE, parseGrowthCaptureReference, parseGrowthObservationSource, } from "./core/growth-observations.js";
import { DEFAULT_GROWTH_MEMORY_REVIEW_STATE, } from "./core/growth-memory-review.js";
export const MEMORY_DIR_MODE = 0o700;
export const MEMORY_FILE_MODE = 0o600;
export class MemoryStoreError extends Error {
    code;
    filename;
    constructor(message, code, filename) {
        super(message);
        this.code = code;
        this.filename = filename;
        this.name = 'MemoryStoreError';
    }
}
function digestMemoryId(id) {
    return createHash('sha256').update(id).digest('hex');
}
function legacyReceiptDigests(value, field) {
    if (!value || typeof value !== 'object')
        return [];
    const digests = value[field];
    if (digests === undefined)
        return [];
    if (!Array.isArray(digests) || !digests.every(digest => typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest))) {
        throw new Error('Invalid memory receipts');
    }
    return [...new Set(digests)];
}
function errorCode(error) {
    if (typeof error !== 'object' || error === null)
        return undefined;
    const code = error.code;
    return typeof code === 'string' ? code : undefined;
}
function isFutureMemoryVersion(value) {
    return typeof value === 'object'
        && value !== null
        && !Array.isArray(value)
        && typeof value.version === 'number'
        && Number.isSafeInteger(value.version)
        && value.version > MEMORY_SCHEMA_VERSION;
}
/** One private database per principal with an independently readable legacy JSON source. */
export class MemoryStore {
    rootDir;
    lockWaitMs;
    useSqlite;
    databases = new Map();
    constructor(options = {}) {
        this.rootDir = resolve(options.rootDir ?? dshHomePath('memory'));
        this.lockWaitMs = options.lockWaitMs ?? 10_000;
        this.useSqlite = options.storage === 'sqlite';
    }
    filenameForPrincipal(principalId) {
        if (!isSafeMemoryId(principalId))
            throw new TypeError('invalid memory principal id');
        const ownerDir = resolve(this.rootDir, principalId);
        const ownerRelative = relative(this.rootDir, ownerDir);
        // Opaque IDs normally have no path separators, but Windows also treats a
        // leading drive-letter colon as a drive-relative path. Keep every owner
        // directory beneath the configured memory root even if a malformed or
        // future ID reaches this low-level store.
        if (ownerRelative === '..' || ownerRelative.startsWith(`..${sep}`) || isAbsolute(ownerRelative)) {
            throw new TypeError('invalid memory principal id');
        }
        return resolve(ownerDir, 'memories.json');
    }
    async load(principalId) {
        const filename = this.filenameForPrincipal(principalId);
        await this.ensureRoot();
        await this.ensureOwnerDirectory(principalId);
        return this.withLock(filename, async () => (await this.loadUnlocked(filename, principalId)).snapshot);
    }
    async recall(query) {
        return this.readProjected(query.principalId, 'recall', [query], ({ snapshot }) => summarizeRecall(snapshot.items, query, query.indexed !== undefined && memoryIndexGeneration(snapshot).revision === query.indexed.revision));
    }
    async readRecall(query, id, updatedAt) {
        return this.readProjected(query.principalId, 'read-record', [query, id, updatedAt], ({ snapshot }) => findRecallRecord(snapshot.items, query, id, updatedAt));
    }
    async hasConfirmedTurn(principalId, key) {
        return this.readTurnReceipt(principalId, key, 'has-confirmed-turn');
    }
    async hasReviewedTurn(principalId, key) {
        return this.readTurnReceipt(principalId, key, 'has-reviewed-turn');
    }
    async readTurnReceipt(principalId, key, operation) {
        const digest = digestMemoryId(key);
        return this.readProjected(principalId, operation, [digest], ({ confirmedTurnDigests }) => confirmedTurnDigests?.includes(digest) === true);
    }
    async readTurnRetention(principalId) {
        return await this.turnQueueCall(principalId, 'turn-retention') ?? { enabled: false, revision: 0 };
    }
    async readTurnQueue(principalId, now) {
        return await this.turnQueueCall(principalId, 'read-turn-queue', now) ?? { enabled: false, revision: 0, candidates: [] };
    }
    async setTurnRetention(principalId, enabled) {
        const result = await this.turnQueueCall(principalId, 'set-turn-retention', enabled);
        if (!result)
            throw new MemoryStoreError('turn queue is unavailable', 'io');
        return result;
    }
    async retainTurnCandidate(principalId, item, key, revision, now) {
        return this.turnQueueCall(principalId, 'retain-turn-candidate', item, key, revision, now);
    }
    async discardTurnCandidate(principalId, id) {
        return await this.turnQueueCall(principalId, 'discard-turn-candidate', id) === true;
    }
    async dismissTurnCandidate(principalId, id, key, now) {
        return await this.turnQueueCall(principalId, 'dismiss-turn-candidate', id, digestMemoryId(key), now) === true;
    }
    async readTurnSource(principalId, id, updatedAt) {
        const record = await this.readVersionEvidence(principalId, id, updatedAt);
        return record?.source ? { item: record.item, source: record.source } : undefined;
    }
    async readVersionEvidence(principalId, id, updatedAt) {
        return this.readProjected(principalId, 'read-version-evidence', [id, updatedAt], ({ snapshot, versionReplacements }) => {
            const link = versionReplacements?.find(entry => entry.id === id && entry.updatedAt === updatedAt);
            const item = link && snapshot.items.find(entry => entry.id === id && entry.updatedAt === updatedAt);
            return item && link ? { item, replacesUpdatedAt: link.replacesUpdatedAt } : undefined;
        });
    }
    async readReviewStats(principalId, now) {
        return await this.turnQueueCall(principalId, 'read-review-stats', now) ?? { ...DEFAULT_MEMORY_REVIEW_STATS };
    }
    async readGrowthReport(principalId, window) {
        return this.existingTurnQueueCall(principalId, 'read-growth-report', window);
    }
    async setReviewMode(principalId, mode, revision, now) {
        const result = await this.turnQueueCall(principalId, 'set-review-mode', mode, revision, now);
        if (!result)
            throw new MemoryStoreError('memory review is unavailable', 'io');
        return result;
    }
    async growthObservationState(principalId, now) {
        return await this.existingTurnQueueCall(principalId, 'read-growth-observation-state', now)
            ?? { ...DEFAULT_GROWTH_OBSERVATION_STATE };
    }
    async setGrowthObservationMode(principalId, mode, revision, now) {
        const result = await this.turnQueueCall(principalId, 'set-growth-observation-mode', mode, revision, now);
        if (!result)
            throw new MemoryStoreError('growth observation data is unavailable', 'io');
        return result;
    }
    async recordGrowthObservation(principalId, source, revision, now) {
        const reference = parseGrowthObservationSource(source);
        if (!reference)
            return false;
        return await this.turnQueueCall(principalId, 'record-growth-observation', reference, revision, now) === true;
    }
    async admitGrowthCapture(principalId, reference, revision, now) {
        const item = parseGrowthCaptureReference(reference);
        if (!item)
            return false;
        return await this.existingTurnQueueCall(principalId, 'admit-growth-capture', item, revision, now) === true;
    }
    async growthCaptureQueue(principalId, now) {
        return await this.existingTurnQueueCall(principalId, 'list-growth-captures', now) ?? { jobs: [] };
    }
    async isGrowthCaptureCurrent(principalId, reference, revision, now) {
        return await this.existingTurnQueueCall(principalId, 'growth-capture-is-current', reference, revision, now) === true;
    }
    async settleGrowthCapture(principalId, reference, revision, now, disposition) {
        return await this.existingTurnQueueCall(principalId, 'settle-growth-capture', reference, revision, now, disposition) === true;
    }
    async growthMemoryReviewState(principalId, now) {
        return await this.existingTurnQueueCall(principalId, 'read-growth-memory-review-state', now)
            ?? { ...DEFAULT_GROWTH_MEMORY_REVIEW_STATE };
    }
    async setGrowthMemoryReviewEnabled(principalId, enabled, revision, now) {
        const result = await this.turnQueueCall(principalId, 'set-growth-memory-review-enabled', enabled, revision, now);
        if (!result)
            throw new MemoryStoreError('growth memory review is unavailable', 'io');
        return result;
    }
    async nextGrowthMemoryReviewWork(principalId, now) {
        return this.existingTurnQueueCall(principalId, 'next-growth-memory-review-work', now);
    }
    async isGrowthMemoryReviewWorkCurrent(principalId, work, now) {
        return await this.existingTurnQueueCall(principalId, 'is-growth-memory-review-work-current', work, now) === true;
    }
    async finishGrowthMemoryReviewWork(principalId, work, decision, now) {
        return await this.existingTurnQueueCall(principalId, 'finish-growth-memory-review-work', work, decision, now) === true;
    }
    async growthMemoryReviewCandidates(principalId, now) {
        return await this.existingTurnQueueCall(principalId, 'list-growth-memory-review-candidates', now) ?? [];
    }
    async isGrowthMemoryReviewCandidateCurrent(principalId, candidate, now) {
        return await this.existingTurnQueueCall(principalId, 'is-growth-memory-review-candidate-current', candidate, now) === true;
    }
    async dismissGrowthMemoryReviewCandidate(principalId, candidate, now) {
        return await this.existingTurnQueueCall(principalId, 'dismiss-growth-memory-review-candidate', candidate, now) === true;
    }
    async dismissGrowthMemoryReviewSource(principalId, key, now) {
        return await this.existingTurnQueueCall(principalId, 'dismiss-growth-memory-review-source', key, now) === true;
    }
    async existingTurnQueueCall(principalId, operation, ...args) {
        if (!this.useSqlite)
            return undefined;
        if (!this.databases.has(principalId)) {
            try {
                await lstat(this.sqliteFilename(principalId));
            }
            catch (error) {
                if (errorCode(error) === 'ENOENT')
                    return undefined;
                throw new MemoryStoreError('unable to access memory turn data', 'io');
            }
        }
        return this.turnQueueCall(principalId, operation, ...args);
    }
    async turnQueueCall(principalId, operation, ...args) {
        if (!this.useSqlite)
            return undefined;
        const filename = this.filenameForPrincipal(principalId);
        await this.ensureRoot();
        await this.ensureOwnerDirectory(principalId);
        try {
            return await this.sqlite(principalId).call(operation, ...args);
        }
        catch (error) {
            if (errorCode(error) === 'memory-review-conflict')
                throw new MemoryValidationError('memory review settings changed', 'conflict');
            if (errorCode(error) === 'memory-growth-conflict')
                throw new MemoryValidationError('growth observation settings changed', 'conflict');
            if (errorCode(error) === 'memory-growth-review-conflict')
                throw new MemoryValidationError('growth memory review settings changed', 'conflict');
            throw new MemoryStoreError('unable to access memory turn data', 'io', filename);
        }
    }
    async readProjected(principalId, operation, args, project) {
        const filename = this.filenameForPrincipal(principalId);
        await this.ensureRoot();
        await this.ensureOwnerDirectory(principalId);
        return this.withLock(filename, async () => {
            const database = this.sqlite(principalId);
            if (database) {
                try {
                    const stored = await database.call(operation, ...args);
                    if (stored !== undefined)
                        return stored.value;
                }
                catch {
                    throw new MemoryStoreError('unable to read memory database', 'io', filename);
                }
            }
            // The first read of a legacy owner still uses the existing locked migration.
            return project(await this.loadUnlocked(filename, principalId));
        });
    }
    async close() {
        const closed = Promise.allSettled([...this.databases.values()].map(database => database.close()));
        this.databases.clear();
        await closed;
    }
    sqliteFilename(principal) {
        return resolve(dirname(this.filenameForPrincipal(principal)), 'memories.v1.sqlite');
    }
    sqlite(principal) {
        if (!this.useSqlite)
            return undefined;
        const existing = this.databases.get(principal);
        if (existing)
            return existing;
        const path = this.sqliteFilename(principal);
        const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
        const prefix = extension === '.ts' ? './host/' : './';
        const file = (name) => new URL(prefix + name + extension, import.meta.url);
        const client = new SqliteWorkerClient(file('sqlite-worker-runtime'), file('memory-sqlite-endpoint'), { path, principal });
        this.databases.set(principal, client);
        return client;
    }
    async loadUnlocked(filename, principalId, checks = []) {
        const database = this.sqlite(principalId);
        if (database) {
            try {
                const stored = await database.call('read', checks);
                if (stored)
                    return stored;
            }
            catch {
                throw new MemoryStoreError('unable to read memory database', 'io', filename);
            }
        }
        const raw = await this.readRaw(filename);
        if (raw === undefined)
            return { snapshot: emptyMemorySnapshot() };
        let value;
        try {
            value = JSON.parse(raw.replace(/^\uFEFF/u, ''));
        }
        catch {
            await this.backupCorruptFile(filename, raw);
            throw new MemoryStoreError('memory snapshot is corrupt', 'corrupt', filename);
        }
        let snapshot;
        let deletedDigests;
        let confirmedTurnDigests;
        try {
            snapshot = normalizeMemorySnapshot(value, principalId);
            deletedDigests = legacyReceiptDigests(value, 'deletedDigests');
            confirmedTurnDigests = legacyReceiptDigests(value, 'confirmedTurnDigests');
        }
        catch (error) {
            const unsupported = isFutureMemoryVersion(value);
            const code = unsupported ? 'unsupported-version' : 'corrupt';
            if (!unsupported)
                await this.backupCorruptFile(filename, raw);
            throw new MemoryStoreError(code === 'unsupported-version' ? 'memory snapshot version is unsupported' : 'memory snapshot is corrupt', code, filename);
        }
        const versionReplacements = readLegacyMemoryReplacements(value, snapshot);
        const revision = database
            ? await this.writeDatabase(database, filename, undefined, snapshot, deletedDigests, confirmedTurnDigests, undefined, undefined, undefined, versionReplacements)
            : undefined;
        return { snapshot, revision, deletedDigests, confirmedTurnDigests, versionReplacements };
    }
    async save(principalId, snapshot) {
        const filename = this.filenameForPrincipal(principalId);
        assertMemorySnapshot(snapshot, principalId);
        await this.ensureRoot();
        await this.ensureOwnerDirectory(principalId);
        return this.withLock(filename, async () => {
            // Never overwrite an existing document before validating its version.
            // This preserves forward-version data for a newer compatible build and
            // keeps malformed files recoverable through the .corrupt backup.
            const checks = snapshot.items.map(item => digestMemoryId(item.id));
            const current = await this.loadUnlocked(filename, principalId, checks);
            const deleted = new Set(current.deletedDigests);
            if (checks.some(digest => deleted.has(digest)))
                throw new MemoryStoreError('memory snapshot contains a deleted item', 'io', filename);
            await this.commit(principalId, filename, current, snapshot, []);
            return normalizeMemorySnapshot(snapshot, principalId);
        });
    }
    /** Check deletion receipts under the same lock as the update. Returning null keeps the current revision. */
    async update(principalId, update, { checkDeletedIds = [], recordDeletions = false, confirmTurn, confirmTurnFor, pendingTurn, recordVersionOf } = {}) {
        const filename = this.filenameForPrincipal(principalId);
        await this.ensureRoot();
        await this.ensureOwnerDirectory(principalId);
        return this.withLock(filename, async () => {
            const checks = checkDeletedIds.map(digestMemoryId);
            const current = await this.loadUnlocked(filename, principalId, checks);
            const deleted = new Set(current.deletedDigests);
            const deletedIds = new Set(checkDeletedIds.filter((_, index) => deleted.has(checks[index])));
            const previousIds = recordDeletions ? current.snapshot.items.map(item => item.id) : [];
            const next = await update(current.snapshot, deletedIds);
            if (next === null)
                return current.snapshot;
            assertMemorySnapshot(next, principalId);
            const source = confirmTurnFor === undefined || confirmTurn === undefined ? undefined : parseTurnSource(confirmTurn);
            if (confirmTurnFor !== undefined && !source)
                throw new MemoryValidationError('invalid confirmed turn source');
            const sourceRecord = source && confirmTurnFor ? { id: confirmTurnFor, source } : undefined;
            const versionChange = recordVersionOf === undefined ? undefined : describeMemoryVersionChange(recordVersionOf, current.snapshot, next);
            await this.commit(principalId, filename, current, next, previousIds, confirmTurn, pendingTurn, sourceRecord, versionChange);
            return normalizeMemorySnapshot(next, principalId);
        });
    }
    async commit(principalId, filename, current, next, previousIds, confirmTurn, pendingTurn, sourceRecord, versionChange) {
        let deleted = [];
        if (previousIds.length) {
            const retained = new Set(next.items.map(item => item.id));
            deleted = previousIds.filter(id => !retained.has(id)).map(digestMemoryId);
        }
        const confirmed = confirmTurn === undefined ? [] : [digestMemoryId(confirmTurn)];
        const db = this.sqlite(principalId);
        if (db) {
            await this.writeDatabase(db, filename, current.revision, next, deleted, confirmed, pendingTurn, sourceRecord, versionChange);
        }
        else {
            const known = current.confirmedTurnDigests ?? [];
            if (confirmed.some(digest => known.includes(digest)))
                throw new MemoryValidationError('turn suggestion already confirmed', 'conflict');
            const replacements = updateLegacyMemoryReplacements(current.versionReplacements ?? [], next, versionChange);
            await this.writeJson(filename, next, [...new Set([...(current.deletedDigests ?? []), ...deleted])], [...known, ...confirmed], replacements);
        }
    }
    async writeDatabase(database, filename, expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord, versionChange, legacyReplacements) {
        try {
            return await database.call('write', expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord, versionChange, legacyReplacements);
        }
        catch (error) {
            if (errorCode(error) === 'turn-already-confirmed')
                throw new MemoryValidationError('turn suggestion already confirmed', 'conflict');
            if (errorCode(error) === 'turn-candidate-unavailable')
                throw new MemoryValidationError('turn suggestion is unavailable', 'conflict');
            throw new MemoryStoreError('unable to write memory database', 'io', filename);
        }
    }
    async withLock(filename, operation) {
        const deadline = performance.now() + this.lockWaitMs;
        let remainingMs = this.lockWaitMs;
        for (let attempt = 0;; attempt += 1) {
            let operationStarted = false;
            try {
                return await withFileLock(filename, () => {
                    operationStarted = true;
                    return operation();
                }, { waitMs: remainingMs });
            }
            catch (error) {
                // On Windows the owner can release a lock between the SDK's failed
                // exclusive create and its lstat. Retry acquisition through the SDK,
                // never remove somebody else's lock or replay a started transaction.
                const io = error;
                if (operationStarted || process.platform !== 'win32' || attempt >= 3
                    || io?.code !== 'EPERM' || io.syscall !== 'open' || io.path !== `${filename}.lock`)
                    throw error;
                remainingMs = deadline - performance.now();
                if (remainingMs <= 0)
                    throw error;
                await new Promise(resolve => setTimeout(resolve, Math.min(20 * 2 ** attempt, remainingMs)));
                remainingMs = deadline - performance.now();
                if (remainingMs <= 0)
                    throw error;
            }
        }
    }
    async ensureRoot() {
        await mkdir(this.rootDir, { recursive: true, mode: MEMORY_DIR_MODE });
        try {
            await chmod(this.rootDir, MEMORY_DIR_MODE);
        }
        catch (error) {
            if (process.platform !== 'win32')
                throw error;
        }
    }
    async ensureOwnerDirectory(principalId) {
        const ownerDir = dirname(this.filenameForPrincipal(principalId));
        await mkdir(ownerDir, { recursive: true, mode: MEMORY_DIR_MODE });
        try {
            await chmod(ownerDir, MEMORY_DIR_MODE);
        }
        catch (error) {
            if (process.platform !== 'win32')
                throw error;
        }
    }
    async readRaw(filename) {
        try {
            return await readFile(filename, 'utf8');
        }
        catch (error) {
            if (errorCode(error) === 'ENOENT')
                return undefined;
            throw new MemoryStoreError('unable to read memory snapshot', 'io', filename);
        }
    }
    /** Keep the first invalid snapshot for recovery without replacing the source file. */
    async backupCorruptFile(filename, content) {
        const backupFilename = filename + '.corrupt';
        try {
            await readFile(backupFilename, 'utf8');
            return;
        }
        catch (error) {
            if (errorCode(error) !== 'ENOENT')
                return;
        }
        try {
            await writeFileAtomic(backupFilename, content, {
                mode: MEMORY_FILE_MODE,
                dirMode: MEMORY_DIR_MODE,
            });
        }
        catch {
            // A backup is best effort; the original invalid document remains untouched.
        }
    }
    async writeJson(filename, snapshot, deletedDigests, confirmedTurnDigests, versionReplacements) {
        try {
            const document = {
                ...snapshot,
                ...(deletedDigests.length ? { deletedDigests } : {}),
                ...(confirmedTurnDigests.length ? { confirmedTurnDigests } : {}),
                ...(versionReplacements.length ? { versionReplacements } : {}),
            };
            await writeFileAtomic(filename, `${JSON.stringify(document, null, 2)}\n`, {
                mode: MEMORY_FILE_MODE,
                dirMode: MEMORY_DIR_MODE,
            });
        }
        catch {
            throw new MemoryStoreError('unable to write memory snapshot', 'io', filename);
        }
    }
}
