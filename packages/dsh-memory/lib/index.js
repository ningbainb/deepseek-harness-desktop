import { A as MAX_MEMORY_INJECTION_LENGTH, B as assertMemoryItem, C as memoryScopeMatches, D as MAX_MEMORY_CONTENT_LENGTH, E as visitMemoryTerms, F as MAX_PENDING_MEMORY_SUGGESTIONS, G as isMemoryScope, H as containsSensitiveMemoryContent, I as MEMORY_SCHEMA_VERSION, J as normalizeMemorySnapshot, K as isMemorySource, L as MEMORY_SENSITIVE_MESSAGE, M as MAX_MEMORY_QUERY_LENGTH, N as MAX_MEMORY_TAGS, O as MAX_MEMORY_ID_LENGTH, P as MAX_MEMORY_TAG_LENGTH, R as MEMORY_SETTINGS_NAMESPACE, S as memoryQueryTerms, T as renderMemoryItems, U as createMemoryItem, V as assertMemorySnapshot, W as emptyMemorySnapshot, Y as toPublicMemoryItem, _ as matchesRecallScope, a as growthCaptureRetryDelay, b as summarizeRecall, c as DEFAULT_MEMORY_REVIEW_STATS, d as parseTurnSource, f as memoryIndexGeneration, g as findRecallRecord, h as MAX_MEMORY_L1_SUMMARY_LENGTH, i as DEFAULT_GROWTH_OBSERVATION_STATE, j as MAX_MEMORY_ITEMS, k as MAX_MEMORY_INJECTION_ITEMS, l as isMemoryReviewMode, m as MAX_MEMORY_L0_SUMMARY_LENGTH, n as sameGrowthMemoryReviewCandidate, o as parseGrowthCaptureReference, p as MAX_MEMORY_L0_INJECTION_LENGTH, q as isSafeMemoryId, s as parseGrowthObservationSource, t as DEFAULT_GROWTH_MEMORY_REVIEW_STATE, v as rankIndexedMemories, w as rankMemories, x as MEMORY_PROMPT_SECTION_TEMPLATE, y as renderMemoryRecall, z as MemoryValidationError } from "./growth-memory-review-DEn71SUO.js";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { carrierKeyOf } from "@deepseek-ai/dsh-scope";
import z from "@deepseek-ai/schemastery";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile } from "node:fs/promises";
import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { Worker } from "node:worker_threads";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { SessionId } from "@deepseek-ai/dsh-session";
//#region src/core/config.ts
const DEFAULT_MEMORY_CONFIG = {
	version: 1,
	enabled: true,
	suggestAfterTurns: false
};
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function assertMemoryConfig(value) {
	if (!isRecord(value) || value.version !== 1 || typeof value.enabled !== "boolean" || value.suggestAfterTurns !== void 0 && typeof value.suggestAfterTurns !== "boolean") throw new Error("invalid memory settings");
}
function normalizeMemoryConfig(value) {
	if (value === void 0) return { ...DEFAULT_MEMORY_CONFIG };
	assertMemoryConfig(value);
	return {
		version: 1,
		enabled: value.enabled,
		...value.suggestAfterTurns === void 0 ? {} : { suggestAfterTurns: value.suggestAfterTurns }
	};
}
//#endregion
//#region src/core/memory-versions.ts
function describeMemoryVersionChange(id, current, next) {
	const previous = current.items.find((item) => item.id === id);
	const updated = next.items.find((item) => item.id === id);
	if (!previous || !updated || updated.updatedAt <= previous.updatedAt) return void 0;
	const replacesContent = previous.content !== updated.content;
	return {
		id,
		before: previous.updatedAt,
		after: updated.updatedAt,
		replacesContent,
		keepsTurnSource: !replacesContent && previous.scope === "session" && updated.scope === "session" && previous.sessionId === updated.sessionId && previous.workspaceId === updated.workspaceId && previous.source === "confirmed-suggestion" && updated.source === "confirmed-suggestion"
	};
}
/** Legacy files can carry private links alongside the v1 snapshot without changing exports. */
function readLegacyMemoryReplacements(value, snapshot) {
	if (value === null || typeof value !== "object") return [];
	const rows = value.versionReplacements;
	if (!Array.isArray(rows)) return [];
	const live = new Map(snapshot.items.map((item) => [item.id, item.updatedAt]));
	const links = /* @__PURE__ */ new Map();
	for (const candidate of rows.slice(0, MAX_MEMORY_ITEMS)) {
		if (candidate === null || typeof candidate !== "object") continue;
		const { id, updatedAt, replacesUpdatedAt } = candidate;
		if (isSafeMemoryId(id) && typeof updatedAt === "number" && updatedAt === live.get(id) && typeof replacesUpdatedAt === "number" && Number.isSafeInteger(replacesUpdatedAt) && replacesUpdatedAt >= 0 && replacesUpdatedAt < updatedAt) links.set(id, {
			id,
			updatedAt,
			replacesUpdatedAt
		});
	}
	return [...links.values()];
}
function updateLegacyMemoryReplacements(previous, next, change) {
	const live = new Map(next.items.map((item) => [item.id, item.updatedAt]));
	const links = previous.filter((link) => live.get(link.id) === link.updatedAt);
	if (change) {
		const replacesUpdatedAt = change.replacesContent ? change.before : previous.find((link) => link.id === change.id && link.updatedAt === change.before)?.replacesUpdatedAt;
		if (replacesUpdatedAt !== void 0) links.push({
			id: change.id,
			updatedAt: change.after,
			replacesUpdatedAt
		});
	}
	return links;
}
//#endregion
//#region src/sqlite-worker.ts
var SqliteWorkerError = class extends Error {
	code;
	constructor(code = "unavailable") {
		super("Local database operation failed");
		this.code = code;
		this.name = "SqliteWorkerError";
	}
};
const MAX_PENDING = 128;
const poolKey = Symbol.for("ningbainb.dsh.shared-sqlite-worker.v1");
const globalWorkers = globalThis;
const WORKER_ENV_ALLOWLIST = [
	"TEMP",
	"TMP",
	"TMPDIR",
	"USERPROFILE",
	"LOCALAPPDATA",
	"SystemRoot",
	"WINDIR"
];
function safeWorkerEnv() {
	const env = {};
	for (const key of WORKER_ENV_ALLOWLIST) {
		const value = process.env[key];
		if (typeof value === "string") env[key] = value;
	}
	return env;
}
var WorkerPool = class {
	worker;
	channels = /* @__PURE__ */ new Set();
	pending = /* @__PURE__ */ new Map();
	nextId = 0;
	dead = false;
	constructor(url) {
		this.worker = new Worker(url, {
			env: safeWorkerEnv(),
			execArgv: [],
			stdout: true,
			stderr: true,
			resourceLimits: {
				maxOldGenerationSizeMb: 192,
				maxYoungGenerationSizeMb: 24
			}
		});
		this.worker.stdout.resume();
		this.worker.stderr.resume();
		this.worker.on("message", (reply) => {
			const callback = this.pending.get(reply.id);
			if (callback === void 0) return;
			this.pending.delete(reply.id);
			if (reply.ok) callback.resolve(reply.result);
			else callback.reject(new SqliteWorkerError(reply.code));
			this.releaseIfIdle();
		});
		this.worker.once("error", () => this.rejectPending());
		this.worker.once("exit", () => this.rejectPending());
		this.worker.unref();
	}
	call(command) {
		if (this.dead || this.pending.size >= MAX_PENDING && command.operation !== "$close") return Promise.reject(new SqliteWorkerError("busy"));
		const isClose = command.operation === "$close";
		const isNewChannel = !isClose && !this.channels.has(command.channel);
		if (isClose) {
			if (!this.channels.delete(command.channel)) return Promise.resolve(void 0);
		} else if (isNewChannel) this.channels.add(command.channel);
		const id = this.nextId++;
		this.worker.ref();
		return new Promise((resolve, reject) => {
			this.pending.set(id, {
				resolve,
				reject
			});
			try {
				this.worker.postMessage({
					id,
					...command
				});
			} catch {
				this.pending.delete(id);
				if (isNewChannel) this.channels.delete(command.channel);
				this.releaseIfIdle();
				reject(new SqliteWorkerError());
			}
		});
	}
	releaseIfIdle() {
		if (this.pending.size !== 0) return;
		if (this.channels.size > 0) this.worker.unref();
		else {
			this.rejectPending();
			this.worker.terminate();
		}
	}
	rejectPending() {
		this.dead = true;
		if (globalWorkers[poolKey] === this) delete globalWorkers[poolKey];
		for (const { reject } of this.pending.values()) reject(new SqliteWorkerError());
		this.pending.clear();
	}
};
/** One lazily opened connection group in the process-wide SQLite Worker. */
var SqliteWorkerClient = class {
	channel = randomUUID();
	used = false;
	closed = false;
	runtime;
	endpoint;
	options;
	constructor(runtime, endpoint, options) {
		this.runtime = runtime;
		this.endpoint = endpoint;
		this.options = options;
	}
	call(operation, ...args) {
		if (this.closed) return Promise.reject(new SqliteWorkerError());
		const pool = globalWorkers[poolKey] ??= new WorkerPool(this.runtime);
		this.used = true;
		return pool.call({
			channel: this.channel,
			endpoint: this.endpoint.href,
			options: this.options,
			operation,
			args
		});
	}
	async close() {
		if (this.closed) return;
		this.closed = true;
		if (!this.used || !globalWorkers[poolKey]) return;
		await globalWorkers[poolKey].call({
			channel: this.channel,
			endpoint: this.endpoint.href,
			options: void 0,
			operation: "$close",
			args: []
		});
	}
};
var MemoryStoreError = class extends Error {
	code;
	filename;
	constructor(message, code, filename) {
		super(message);
		this.code = code;
		this.filename = filename;
		this.name = "MemoryStoreError";
	}
};
function digestMemoryId(id) {
	return createHash("sha256").update(id).digest("hex");
}
function legacyReceiptDigests(value, field) {
	if (!value || typeof value !== "object") return [];
	const digests = value[field];
	if (digests === void 0) return [];
	if (!Array.isArray(digests) || !digests.every((digest) => typeof digest === "string" && /^[0-9a-f]{64}$/u.test(digest))) throw new Error("Invalid memory receipts");
	return [...new Set(digests)];
}
function errorCode(error) {
	if (typeof error !== "object" || error === null) return void 0;
	const code = error.code;
	return typeof code === "string" ? code : void 0;
}
function isFutureMemoryVersion(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) && typeof value.version === "number" && Number.isSafeInteger(value.version) && value.version > 1;
}
/** One private database per principal with an independently readable legacy JSON source. */
var MemoryStore = class {
	rootDir;
	lockWaitMs;
	useSqlite;
	databases = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		this.rootDir = resolve(options.rootDir ?? dshHomePath("memory"));
		this.lockWaitMs = options.lockWaitMs ?? 1e4;
		this.useSqlite = options.storage === "sqlite";
	}
	filenameForPrincipal(principalId) {
		if (!isSafeMemoryId(principalId)) throw new TypeError("invalid memory principal id");
		const ownerDir = resolve(this.rootDir, principalId);
		const ownerRelative = relative(this.rootDir, ownerDir);
		if (ownerRelative === ".." || ownerRelative.startsWith(`..${sep}`) || isAbsolute(ownerRelative)) throw new TypeError("invalid memory principal id");
		return resolve(ownerDir, "memories.json");
	}
	async load(principalId) {
		const filename = this.filenameForPrincipal(principalId);
		await this.ensureRoot();
		await this.ensureOwnerDirectory(principalId);
		return this.withLock(filename, async () => (await this.loadUnlocked(filename, principalId)).snapshot);
	}
	async recall(query) {
		return this.readProjected(query.principalId, "recall", [query], ({ snapshot }) => summarizeRecall(snapshot.items, query, query.indexed !== void 0 && memoryIndexGeneration(snapshot).revision === query.indexed.revision));
	}
	async readRecall(query, id, updatedAt) {
		return this.readProjected(query.principalId, "read-record", [
			query,
			id,
			updatedAt
		], ({ snapshot }) => findRecallRecord(snapshot.items, query, id, updatedAt));
	}
	async hasConfirmedTurn(principalId, key) {
		return this.readTurnReceipt(principalId, key, "has-confirmed-turn");
	}
	async hasReviewedTurn(principalId, key) {
		return this.readTurnReceipt(principalId, key, "has-reviewed-turn");
	}
	async readTurnReceipt(principalId, key, operation) {
		const digest = digestMemoryId(key);
		return this.readProjected(principalId, operation, [digest], ({ confirmedTurnDigests }) => confirmedTurnDigests?.includes(digest) === true);
	}
	async readTurnRetention(principalId) {
		return await this.turnQueueCall(principalId, "turn-retention") ?? {
			enabled: false,
			revision: 0
		};
	}
	async readTurnQueue(principalId, now) {
		return await this.turnQueueCall(principalId, "read-turn-queue", now) ?? {
			enabled: false,
			revision: 0,
			candidates: []
		};
	}
	async setTurnRetention(principalId, enabled) {
		const result = await this.turnQueueCall(principalId, "set-turn-retention", enabled);
		if (!result) throw new MemoryStoreError("turn queue is unavailable", "io");
		return result;
	}
	async retainTurnCandidate(principalId, item, key, revision, now) {
		return this.turnQueueCall(principalId, "retain-turn-candidate", item, key, revision, now);
	}
	async discardTurnCandidate(principalId, id) {
		return await this.turnQueueCall(principalId, "discard-turn-candidate", id) === true;
	}
	async dismissTurnCandidate(principalId, id, key, now) {
		return await this.turnQueueCall(principalId, "dismiss-turn-candidate", id, digestMemoryId(key), now) === true;
	}
	async readTurnSource(principalId, id, updatedAt) {
		const record = await this.readVersionEvidence(principalId, id, updatedAt);
		return record?.source ? {
			item: record.item,
			source: record.source
		} : void 0;
	}
	async readVersionEvidence(principalId, id, updatedAt) {
		return this.readProjected(principalId, "read-version-evidence", [id, updatedAt], ({ snapshot, versionReplacements }) => {
			const link = versionReplacements?.find((entry) => entry.id === id && entry.updatedAt === updatedAt);
			const item = link && snapshot.items.find((entry) => entry.id === id && entry.updatedAt === updatedAt);
			return item && link ? {
				item,
				replacesUpdatedAt: link.replacesUpdatedAt
			} : void 0;
		});
	}
	async readReviewStats(principalId, now) {
		return await this.turnQueueCall(principalId, "read-review-stats", now) ?? { ...DEFAULT_MEMORY_REVIEW_STATS };
	}
	async readGrowthReport(principalId, window) {
		return this.existingTurnQueueCall(principalId, "read-growth-report", window);
	}
	async setReviewMode(principalId, mode, revision, now) {
		const result = await this.turnQueueCall(principalId, "set-review-mode", mode, revision, now);
		if (!result) throw new MemoryStoreError("memory review is unavailable", "io");
		return result;
	}
	async growthObservationState(principalId, now) {
		return await this.existingTurnQueueCall(principalId, "read-growth-observation-state", now) ?? { ...DEFAULT_GROWTH_OBSERVATION_STATE };
	}
	async setGrowthObservationMode(principalId, mode, revision, now) {
		const result = await this.turnQueueCall(principalId, "set-growth-observation-mode", mode, revision, now);
		if (!result) throw new MemoryStoreError("growth observation data is unavailable", "io");
		return result;
	}
	async recordGrowthObservation(principalId, source, revision, now) {
		const reference = parseGrowthObservationSource(source);
		if (!reference) return false;
		return await this.turnQueueCall(principalId, "record-growth-observation", reference, revision, now) === true;
	}
	async admitGrowthCapture(principalId, reference, revision, now) {
		const item = parseGrowthCaptureReference(reference);
		if (!item) return false;
		return await this.existingTurnQueueCall(principalId, "admit-growth-capture", item, revision, now) === true;
	}
	async growthCaptureQueue(principalId, now) {
		return await this.existingTurnQueueCall(principalId, "list-growth-captures", now) ?? { jobs: [] };
	}
	async isGrowthCaptureCurrent(principalId, reference, revision, now) {
		return await this.existingTurnQueueCall(principalId, "growth-capture-is-current", reference, revision, now) === true;
	}
	async settleGrowthCapture(principalId, reference, revision, now, disposition) {
		return await this.existingTurnQueueCall(principalId, "settle-growth-capture", reference, revision, now, disposition) === true;
	}
	async growthMemoryReviewState(principalId, now) {
		return await this.existingTurnQueueCall(principalId, "read-growth-memory-review-state", now) ?? { ...DEFAULT_GROWTH_MEMORY_REVIEW_STATE };
	}
	async setGrowthMemoryReviewEnabled(principalId, enabled, revision, now) {
		const result = await this.turnQueueCall(principalId, "set-growth-memory-review-enabled", enabled, revision, now);
		if (!result) throw new MemoryStoreError("growth memory review is unavailable", "io");
		return result;
	}
	async nextGrowthMemoryReviewWork(principalId, now) {
		return this.existingTurnQueueCall(principalId, "next-growth-memory-review-work", now);
	}
	async isGrowthMemoryReviewWorkCurrent(principalId, work, now) {
		return await this.existingTurnQueueCall(principalId, "is-growth-memory-review-work-current", work, now) === true;
	}
	async finishGrowthMemoryReviewWork(principalId, work, decision, now) {
		return await this.existingTurnQueueCall(principalId, "finish-growth-memory-review-work", work, decision, now) === true;
	}
	async growthMemoryReviewCandidates(principalId, now) {
		return await this.existingTurnQueueCall(principalId, "list-growth-memory-review-candidates", now) ?? [];
	}
	async isGrowthMemoryReviewCandidateCurrent(principalId, candidate, now) {
		return await this.existingTurnQueueCall(principalId, "is-growth-memory-review-candidate-current", candidate, now) === true;
	}
	async dismissGrowthMemoryReviewCandidate(principalId, candidate, now) {
		return await this.existingTurnQueueCall(principalId, "dismiss-growth-memory-review-candidate", candidate, now) === true;
	}
	async dismissGrowthMemoryReviewSource(principalId, key, now) {
		return await this.existingTurnQueueCall(principalId, "dismiss-growth-memory-review-source", key, now) === true;
	}
	async existingTurnQueueCall(principalId, operation, ...args) {
		if (!this.useSqlite) return void 0;
		if (!this.databases.has(principalId)) try {
			await lstat(this.sqliteFilename(principalId));
		} catch (error) {
			if (errorCode(error) === "ENOENT") return void 0;
			throw new MemoryStoreError("unable to access memory turn data", "io");
		}
		return this.turnQueueCall(principalId, operation, ...args);
	}
	async turnQueueCall(principalId, operation, ...args) {
		if (!this.useSqlite) return void 0;
		const filename = this.filenameForPrincipal(principalId);
		await this.ensureRoot();
		await this.ensureOwnerDirectory(principalId);
		try {
			return await this.sqlite(principalId).call(operation, ...args);
		} catch (error) {
			if (errorCode(error) === "memory-review-conflict") throw new MemoryValidationError("memory review settings changed", "conflict");
			if (errorCode(error) === "memory-growth-conflict") throw new MemoryValidationError("growth observation settings changed", "conflict");
			if (errorCode(error) === "memory-growth-review-conflict") throw new MemoryValidationError("growth memory review settings changed", "conflict");
			throw new MemoryStoreError("unable to access memory turn data", "io", filename);
		}
	}
	async readProjected(principalId, operation, args, project) {
		const filename = this.filenameForPrincipal(principalId);
		await this.ensureRoot();
		await this.ensureOwnerDirectory(principalId);
		return this.withLock(filename, async () => {
			const database = this.sqlite(principalId);
			if (database) try {
				const stored = await database.call(operation, ...args);
				if (stored !== void 0) return stored.value;
			} catch {
				throw new MemoryStoreError("unable to read memory database", "io", filename);
			}
			return project(await this.loadUnlocked(filename, principalId));
		});
	}
	async close() {
		const closed = Promise.allSettled([...this.databases.values()].map((database) => database.close()));
		this.databases.clear();
		await closed;
	}
	sqliteFilename(principal) {
		return resolve(dirname(this.filenameForPrincipal(principal)), "memories.v1.sqlite");
	}
	sqlite(principal) {
		if (!this.useSqlite) return void 0;
		const existing = this.databases.get(principal);
		if (existing) return existing;
		const path = this.sqliteFilename(principal);
		const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
		const prefix = extension === ".ts" ? "./host/" : "./";
		const file = (name) => new URL(prefix + name + extension, import.meta.url);
		const client = new SqliteWorkerClient(file("sqlite-worker-runtime"), file("memory-sqlite-endpoint"), {
			path,
			principal
		});
		this.databases.set(principal, client);
		return client;
	}
	async loadUnlocked(filename, principalId, checks = []) {
		const database = this.sqlite(principalId);
		if (database) try {
			const stored = await database.call("read", checks);
			if (stored) return stored;
		} catch {
			throw new MemoryStoreError("unable to read memory database", "io", filename);
		}
		const raw = await this.readRaw(filename);
		if (raw === void 0) return { snapshot: emptyMemorySnapshot() };
		let value;
		try {
			value = JSON.parse(raw.replace(/^\uFEFF/u, ""));
		} catch {
			await this.backupCorruptFile(filename, raw);
			throw new MemoryStoreError("memory snapshot is corrupt", "corrupt", filename);
		}
		let snapshot;
		let deletedDigests;
		let confirmedTurnDigests;
		try {
			snapshot = normalizeMemorySnapshot(value, principalId);
			deletedDigests = legacyReceiptDigests(value, "deletedDigests");
			confirmedTurnDigests = legacyReceiptDigests(value, "confirmedTurnDigests");
		} catch (error) {
			const unsupported = isFutureMemoryVersion(value);
			const code = unsupported ? "unsupported-version" : "corrupt";
			if (!unsupported) await this.backupCorruptFile(filename, raw);
			throw new MemoryStoreError(code === "unsupported-version" ? "memory snapshot version is unsupported" : "memory snapshot is corrupt", code, filename);
		}
		const versionReplacements = readLegacyMemoryReplacements(value, snapshot);
		const revision = database ? await this.writeDatabase(database, filename, void 0, snapshot, deletedDigests, confirmedTurnDigests, void 0, void 0, void 0, versionReplacements) : void 0;
		return {
			snapshot,
			revision,
			deletedDigests,
			confirmedTurnDigests,
			versionReplacements
		};
	}
	async save(principalId, snapshot) {
		const filename = this.filenameForPrincipal(principalId);
		assertMemorySnapshot(snapshot, principalId);
		await this.ensureRoot();
		await this.ensureOwnerDirectory(principalId);
		return this.withLock(filename, async () => {
			const checks = snapshot.items.map((item) => digestMemoryId(item.id));
			const current = await this.loadUnlocked(filename, principalId, checks);
			const deleted = new Set(current.deletedDigests);
			if (checks.some((digest) => deleted.has(digest))) throw new MemoryStoreError("memory snapshot contains a deleted item", "io", filename);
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
			const previousIds = recordDeletions ? current.snapshot.items.map((item) => item.id) : [];
			const next = await update(current.snapshot, deletedIds);
			if (next === null) return current.snapshot;
			assertMemorySnapshot(next, principalId);
			const source = confirmTurnFor === void 0 || confirmTurn === void 0 ? void 0 : parseTurnSource(confirmTurn);
			if (confirmTurnFor !== void 0 && !source) throw new MemoryValidationError("invalid confirmed turn source");
			const sourceRecord = source && confirmTurnFor ? {
				id: confirmTurnFor,
				source
			} : void 0;
			const versionChange = recordVersionOf === void 0 ? void 0 : describeMemoryVersionChange(recordVersionOf, current.snapshot, next);
			await this.commit(principalId, filename, current, next, previousIds, confirmTurn, pendingTurn, sourceRecord, versionChange);
			return normalizeMemorySnapshot(next, principalId);
		});
	}
	async commit(principalId, filename, current, next, previousIds, confirmTurn, pendingTurn, sourceRecord, versionChange) {
		let deleted = [];
		if (previousIds.length) {
			const retained = new Set(next.items.map((item) => item.id));
			deleted = previousIds.filter((id) => !retained.has(id)).map(digestMemoryId);
		}
		const confirmed = confirmTurn === void 0 ? [] : [digestMemoryId(confirmTurn)];
		const db = this.sqlite(principalId);
		if (db) await this.writeDatabase(db, filename, current.revision, next, deleted, confirmed, pendingTurn, sourceRecord, versionChange);
		else {
			const known = current.confirmedTurnDigests ?? [];
			if (confirmed.some((digest) => known.includes(digest))) throw new MemoryValidationError("turn suggestion already confirmed", "conflict");
			const replacements = updateLegacyMemoryReplacements(current.versionReplacements ?? [], next, versionChange);
			await this.writeJson(filename, next, [.../* @__PURE__ */ new Set([...current.deletedDigests ?? [], ...deleted])], [...known, ...confirmed], replacements);
		}
	}
	async writeDatabase(database, filename, expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord, versionChange, legacyReplacements) {
		try {
			return await database.call("write", expected, snapshot, deletedDigests, confirmedTurnDigests, pendingTurn, sourceRecord, versionChange, legacyReplacements);
		} catch (error) {
			if (errorCode(error) === "turn-already-confirmed") throw new MemoryValidationError("turn suggestion already confirmed", "conflict");
			if (errorCode(error) === "turn-candidate-unavailable") throw new MemoryValidationError("turn suggestion is unavailable", "conflict");
			throw new MemoryStoreError("unable to write memory database", "io", filename);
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
			} catch (error) {
				const io = error;
				if (operationStarted || process.platform !== "win32" || attempt >= 3 || io?.code !== "EPERM" || io.syscall !== "open" || io.path !== `${filename}.lock`) throw error;
				remainingMs = deadline - performance.now();
				if (remainingMs <= 0) throw error;
				await new Promise((resolve) => setTimeout(resolve, Math.min(20 * 2 ** attempt, remainingMs)));
				remainingMs = deadline - performance.now();
				if (remainingMs <= 0) throw error;
			}
		}
	}
	async ensureRoot() {
		await mkdir(this.rootDir, {
			recursive: true,
			mode: 448
		});
		try {
			await chmod(this.rootDir, 448);
		} catch (error) {
			if (process.platform !== "win32") throw error;
		}
	}
	async ensureOwnerDirectory(principalId) {
		const ownerDir = dirname(this.filenameForPrincipal(principalId));
		await mkdir(ownerDir, {
			recursive: true,
			mode: 448
		});
		try {
			await chmod(ownerDir, 448);
		} catch (error) {
			if (process.platform !== "win32") throw error;
		}
	}
	async readRaw(filename) {
		try {
			return await readFile(filename, "utf8");
		} catch (error) {
			if (errorCode(error) === "ENOENT") return void 0;
			throw new MemoryStoreError("unable to read memory snapshot", "io", filename);
		}
	}
	/** Keep the first invalid snapshot for recovery without replacing the source file. */
	async backupCorruptFile(filename, content) {
		const backupFilename = filename + ".corrupt";
		try {
			await readFile(backupFilename, "utf8");
			return;
		} catch (error) {
			if (errorCode(error) !== "ENOENT") return;
		}
		try {
			await writeFileAtomic(backupFilename, content, {
				mode: 384,
				dirMode: 448
			});
		} catch {}
	}
	async writeJson(filename, snapshot, deletedDigests, confirmedTurnDigests, versionReplacements) {
		try {
			const document = {
				...snapshot,
				...deletedDigests.length ? { deletedDigests } : {},
				...confirmedTurnDigests.length ? { confirmedTurnDigests } : {},
				...versionReplacements.length ? { versionReplacements } : {}
			};
			await writeFileAtomic(filename, `${JSON.stringify(document, null, 2)}\n`, {
				mode: 384,
				dirMode: 448
			});
		} catch {
			throw new MemoryStoreError("unable to write memory snapshot", "io", filename);
		}
	}
};
//#endregion
//#region src/core/memory-sync.ts
function record(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function sameSyncTarget(item, target) {
	return item.scope === target.scope && item.workspaceId === ("workspaceId" in target ? target.workspaceId : void 0);
}
function toSyncRecord({ id, content, tags, pinned, source, createdAt, updatedAt, expiresAt }) {
	return {
		id,
		content,
		tags: [...tags],
		pinned,
		source,
		createdAt,
		updatedAt,
		...expiresAt === void 0 ? {} : { expiresAt }
	};
}
function safeSyncRecord(item) {
	return !containsSensitiveMemoryContent(item.content) && !containsSensitiveMemoryContent([item.id, ...item.tags].join(" "));
}
function parseSyncPayload(payload, selection) {
	const invalid = () => new MemoryValidationError("memory sync payload is invalid");
	if (!record(payload) || Object.keys(payload).some((key) => ![
		"version",
		"target",
		"items"
	].includes(key)) || payload.version !== 1 || !record(payload.target) || Object.keys(payload.target).some((key) => !["scope", "workspaceId"].includes(key)) || !sameSyncTarget(payload.target, selection) || !Array.isArray(payload.items) || payload.items.length > 2e3) throw invalid();
	const ids = /* @__PURE__ */ new Set();
	return payload.items.map((input) => {
		if (!record(input) || Object.keys(input).some((key) => ![
			"id",
			"content",
			"tags",
			"pinned",
			"source",
			"createdAt",
			"updatedAt",
			"expiresAt"
		].includes(key))) throw invalid();
		const item = {
			...input,
			...selection
		};
		assertMemoryItem(item, selection.principalId);
		if (!safeSyncRecord(item) || ids.has(item.id)) throw invalid();
		ids.add(item.id);
		return item;
	});
}
//#endregion
//#region src/core/growth-report.ts
const GROWTH_REPORT_MEMORY_SERVICE = "dshMemoryGrowthReport";
function isGrowthReportPeriod(value) {
	return value === "day" || value === "week" || value === "month";
}
function growthReportWindow(period, asOf) {
	const start = new Date(asOf);
	start.setUTCHours(0, 0, 0, 0);
	if (period === "week") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
	else if (period === "month") start.setUTCDate(start.getUTCDate() - 29);
	return {
		period,
		startAt: start.getTime(),
		asOf
	};
}
function isGrowthReportWindow(value) {
	if (typeof value !== "object" || value === null) return false;
	const { period, startAt, asOf } = value;
	return isGrowthReportPeriod(period) && typeof asOf === "number" && Number.isSafeInteger(asOf) && asOf >= 0 && Number.isFinite(new Date(asOf).getTime()) && startAt === growthReportWindow(period, asOf).startAt;
}
//#endregion
//#region src/core/service.ts
var MemoryAccessError = class extends Error {
	code;
	constructor(code = "access-denied") {
		super("memory access is unavailable");
		this.code = code;
		this.name = "MemoryAccessError";
	}
};
var MemoryNotFoundError = class extends Error {
	constructor() {
		super("memory item is unavailable");
		this.name = "MemoryNotFoundError";
	}
};
const MEMORY_CACHE_TTL_MS = 1e4;
const MEMORY_RECALL_CACHE_LIMIT = 64;
function safeId(value) {
	return value !== void 0 && isSafeMemoryId(value) ? value : void 0;
}
function asPrincipal(value) {
	return isSafeMemoryId(value) ? value : void 0;
}
function asWorkspace(value) {
	return safeId(value);
}
function asSession(value) {
	return safeId(value);
}
function cloneContext(context) {
	return { ...context };
}
function isExpired(item, now) {
	return item.expiresAt !== void 0 && item.expiresAt <= now;
}
function draftInput(principalId, draft, source, now) {
	return {
		...draft.id === void 0 ? {} : { id: draft.id },
		principalId,
		scope: draft.scope,
		...draft.scope === "workspace" ? { workspaceId: asWorkspace(draft.workspaceId) } : {},
		...draft.scope === "session" ? { sessionId: asSession(draft.sessionId) } : {},
		content: draft.content,
		tags: draft.tags,
		pinned: draft.pinned,
		source,
		createdAt: now,
		updatedAt: now,
		...draft.expiresAt === void 0 ? {} : { expiresAt: draft.expiresAt }
	};
}
/**
* Host-side memory service. It deliberately keeps a synchronous cache for
* prompt assembly and a separate async path for settings/tools. A failed load
* never replaces a principal's cache with another principal's data.
*/
var MemoryService = class {
	store;
	now;
	userScope;
	resolveWorkspaceForSession;
	warningSink;
	searchBridge;
	validateRetainedTurn;
	readGrowthMemoryRequest;
	indexGenerations = /* @__PURE__ */ new WeakMap();
	cache = /* @__PURE__ */ new Map();
	loading = /* @__PURE__ */ new Map();
	loadedAt = /* @__PURE__ */ new Map();
	generations = /* @__PURE__ */ new Map();
	recalls = /* @__PURE__ */ new Map();
	pending = /* @__PURE__ */ new Map();
	confirming = /* @__PURE__ */ new WeakSet();
	activity = /* @__PURE__ */ new Map();
	ignored = /* @__PURE__ */ new Map();
	growthReportConsentGeneration = 0;
	pendingGrowthReportConsentChanges = 0;
	pendingGrowthCaptureConsentChanges = 0;
	growthGrant;
	loadingGrowthGrant;
	constructor(options) {
		this.store = options.store ?? new MemoryStore();
		this.now = options.now ?? (() => Date.now());
		this.userScope = options.userScope;
		this.resolveWorkspaceForSession = options.resolveWorkspaceForSession;
		this.warningSink = options.warningSink;
		this.searchBridge = options.search;
		this.validateRetainedTurn = options.validateRetainedTurn;
		this.readGrowthMemoryRequest = options.readGrowthMemoryRequest;
	}
	indexGeneration(snapshot) {
		const cached = this.indexGenerations.get(snapshot);
		if (cached) return cached;
		const generation = memoryIndexGeneration(snapshot);
		this.indexGenerations.set(snapshot, generation);
		return generation;
	}
	async memoryIndexSource(scope) {
		if (!this.authorizedContext({ scope })) throw new MemoryAccessError();
		const snapshot = await this.loadPrincipal(scope.principalId);
		if (!snapshot || !this.authorizedContext({ scope })) throw new MemoryAccessError();
		return this.indexGeneration(snapshot);
	}
	primeIndex(context, snapshot) {
		try {
			const bridge = this.searchBridge?.();
			if (!bridge || !this.authorizedContext(context)) return;
			const generation = this.indexGeneration(snapshot);
			bridge.syncMemory(context.scope, generation.revision, generation.docs).catch(() => {});
		} catch {}
	}
	primeQuery(context, query) {
		if (!query.trim() || !this.authorizedContext(context)) return;
		try {
			this.searchBridge?.()?.warmMemoryQuery(context.scope, query).catch(() => {});
		} catch {}
	}
	async preloadMemorySearch(context, query, snapshot = this.cache.get(context.scope.principalId)) {
		if (!snapshot || !query.trim() || !this.authorizedContext(context)) return;
		await this.waitIndexedSearch(context, query, this.indexGeneration(snapshot).revision);
		if (this.authorizedContext(context)) await this.loadPrincipal(context.scope.principalId);
	}
	async waitIndexedSearch(context, query, revision) {
		const bridge = this.searchBridge?.();
		if (!bridge?.preloadMemorySearch) return;
		const filter = {
			...this.queryFor(context, query),
			limit: 5,
			exclude: this.ignored.get(this.activityKey(context))
		};
		let timer;
		try {
			const deadline = new Promise((resolve) => {
				timer = setTimeout(resolve, 80);
			});
			await Promise.race([bridge.preloadMemorySearch(context.scope, revision, query, filter), deadline]);
		} catch {} finally {
			clearTimeout(timer);
		}
	}
	rankSnapshot(snapshot, context, query) {
		const ignored = this.ignored.get(this.activityKey(context));
		const request = this.queryFor(context, query);
		try {
			const hits = (this.searchBridge?.())?.searchMemory(context.scope, this.indexGeneration(snapshot).revision, query, {
				...request,
				limit: 5,
				exclude: ignored
			});
			if (hits !== void 0) return rankIndexedMemories(snapshot.items.filter((item) => !ignored?.has(item.id) && matchesRecallScope(item, request) && this.targetContext(context, item)), hits).map((match) => ({
				...match,
				item: {
					...match.item,
					tags: [...match.item.tags]
				}
			}));
		} catch {}
		return rankMemories(snapshot.items.filter((item) => !ignored?.has(item.id)), request);
	}
	desktopScope() {
		try {
			if (this.userScope.availabilityState() !== "ready") return void 0;
			const principalId = asPrincipal(this.userScope.localPrincipal().id);
			return principalId === void 0 ? void 0 : {
				principalId,
				source: "desktop"
			};
		} catch {
			return;
		}
	}
	currentScope() {
		try {
			if (this.userScope.availabilityState() !== "ready") return void 0;
			const scope = this.userScope.currentScope() ?? this.desktopScope();
			if (scope === void 0 || asPrincipal(scope.principalId) === void 0) return void 0;
			return {
				...scope,
				principalId: asPrincipal(scope.principalId)
			};
		} catch {
			return;
		}
	}
	localContext() {
		const scope = this.desktopScope();
		return scope === void 0 ? void 0 : this.contextFor(scope);
	}
	contextForCurrentSession(sessionId) {
		const scope = this.currentScope();
		return scope === void 0 ? void 0 : this.contextFor(scope, { sessionId });
	}
	contextFor(scope, target = {}) {
		try {
			if (this.userScope.availabilityState() !== "ready") return void 0;
			const principalId = asPrincipal(scope.principalId);
			if (principalId === void 0) return void 0;
			const normalizedScope = {
				...scope,
				principalId
			};
			if (!this.allowed(normalizedScope, {
				kind: "principal",
				principalId
			})) return void 0;
			const sessionId = asSession(target.sessionId);
			let workspaceId = asWorkspace(target.workspaceId);
			if (target.sessionId !== void 0 && sessionId === void 0) return void 0;
			if (target.workspaceId !== void 0 && workspaceId === void 0) return void 0;
			if (sessionId !== void 0) {
				const ownership = this.sessionOwnership(sessionId);
				if (ownership === void 0) return void 0;
				if (normalizedScope.source === "desktop" && ownership.createdByPrincipalId !== principalId) return void 0;
				if (!this.allowed(normalizedScope, {
					kind: "session",
					sessionId
				})) return void 0;
				let ownedWorkspace = asWorkspace(ownership.workspaceId);
				if (ownedWorkspace === void 0 && this.resolveWorkspaceForSession !== void 0) try {
					ownedWorkspace = asWorkspace(this.resolveWorkspaceForSession(sessionId));
				} catch {}
				if (workspaceId !== void 0 && ownedWorkspace === void 0) return void 0;
				if (workspaceId !== void 0 && workspaceId !== ownedWorkspace) return void 0;
				workspaceId ??= ownedWorkspace;
				if (workspaceId !== void 0 && !this.allowed(normalizedScope, {
					kind: "workspace",
					workspaceId
				})) return void 0;
			} else if (workspaceId !== void 0 && !this.allowed(normalizedScope, {
				kind: "workspace",
				workspaceId
			})) return;
			return {
				scope: normalizedScope,
				...workspaceId === void 0 ? {} : { workspaceId },
				...sessionId === void 0 ? {} : { sessionId }
			};
		} catch {
			return;
		}
	}
	async preload(context) {
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		const snapshot = await this.loadPrincipal(context.scope.principalId);
		if (snapshot) this.primeIndex(context, snapshot);
		return snapshot === void 0 ? this.denied("store-unavailable") : {
			ok: true,
			value: snapshot
		};
	}
	/** L1 search for the current session. The Worker returns projections of matching records. */
	async searchRecall(context, query) {
		const owner = context.scope.principalId;
		const generation = this.generations.get(owner);
		const result = await this.loadRecall(context, query);
		if (!result.ok) return result;
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		if (generation !== this.generations.get(owner)) return this.denied("store-unavailable");
		return {
			ok: true,
			value: this.visibleRecall(context, result.value).map((match) => ({ ...match.l1 }))
		};
	}
	async preloadRecall(context, query) {
		await this.loadRecall(context, query);
	}
	/** The official prompt provider reads only a bounded, current L0 projection. */
	prepareRecall(context, query, enabled, budget) {
		if (!context.sessionId || !this.authorizedContext(context)) return "";
		query = query.slice(0, MAX_MEMORY_QUERY_LENGTH);
		const cached = enabled && query.trim() ? this.cachedRecall(context, this.recallKey(context, query)) : [];
		const { text, included } = renderMemoryRecall(cached ?? [], budget);
		const status = !enabled ? "disabled" : !query.trim() ? "empty-query" : cached === void 0 ? "loading" : included.length ? "ready" : "no-match";
		const activity = included.map(({ l0, reason, score, reasons }) => ({
			id: l0.id,
			updatedAt: l0.updatedAt,
			truncated: l0.truncated,
			reason,
			score,
			reasons,
			scope: l0.scope,
			preview: l0.summary.replace(/\s+/gu, " ").trim().slice(0, 140)
		}));
		this.recordActivity(context, status, activity);
		return text;
	}
	/** Return bounded verifiable metadata for memories applied by the latest prepareRecall. */
	latestRecallEvidence(context) {
		if (!this.authorizedContext(context) || !context.sessionId) return [];
		const entry = this.activity.get(this.activityKey(context));
		if (!entry || entry.matches.length === 0) return [];
		return entry.matches.filter((match) => typeof match.preview === "string" && match.preview !== "").slice(0, 6).map((match) => ({
			id: match.id,
			scope: match.scope ?? "global",
			preview: match.preview,
			updatedAt: match.updatedAt,
			...match.reason ? { reason: match.reason } : {}
		}));
	}
	/** L2 resolves one explicit version against live storage and current authorization. */
	async readRecall(context, query, id, updatedAt) {
		if (!isSafeMemoryId(id) || !Number.isSafeInteger(updatedAt) || updatedAt < 0) return this.denied("invalid-target");
		if (!context.sessionId || !this.authorizedContext(context)) return this.denied("access-denied");
		const owner = context.scope.principalId;
		const generation = this.generations.get(owner);
		const ignored = () => this.ignored.get(this.activityKey(context))?.has(id);
		if (ignored()) return {
			ok: true,
			value: void 0
		};
		const recalled = await this.loadRecall(context, query);
		if (!recalled.ok) return recalled;
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		if (!this.visibleRecall(context, recalled.value).some(({ l1 }) => l1.id === id && l1.updatedAt === updatedAt)) return {
			ok: true,
			value: void 0
		};
		try {
			const item = await this.store.readRecall(this.queryFor(context, ""), id, updatedAt);
			if (!this.authorizedContext(context)) return this.denied("access-denied");
			if (!item || ignored() || isExpired(item, this.now()) || generation !== this.generations.get(owner) || !this.targetContext(context, item)) return {
				ok: true,
				value: void 0
			};
			return {
				ok: true,
				value: toPublicMemoryItem(item)
			};
		} catch {
			this.invalidateIfCurrent(owner, generation);
			return this.denied("store-unavailable");
		}
	}
	async loadRecall(context, query) {
		if (!context.sessionId || !this.authorizedContext(context)) return this.denied("access-denied");
		query = query.slice(0, MAX_MEMORY_QUERY_LENGTH);
		if (!query.trim()) return {
			ok: true,
			value: []
		};
		const key = this.recallKey(context, query);
		const cached = this.cachedRecall(context, key);
		if (cached !== void 0) return {
			ok: true,
			value: cached
		};
		const owner = context.scope.principalId;
		const generation = this.generations.get(owner);
		const request = this.queryFor(context, query);
		const excluded = this.ignored.get(this.activityKey(context));
		this.primeQuery(context, query);
		let indexed;
		try {
			const snapshot = this.cache.get(owner);
			const bridge = this.searchBridge?.();
			if (bridge && snapshot) {
				const { revision } = this.indexGeneration(snapshot);
				await this.waitIndexedSearch(context, query, revision);
				if (!this.authorizedContext(context)) return this.denied("access-denied");
				const matches = bridge.searchMemory(context.scope, revision, query, {
					...request,
					limit: 5,
					exclude: excluded
				});
				if (matches) indexed = {
					revision,
					matches
				};
			}
		} catch {}
		try {
			const matches = await this.store.recall({
				...request,
				excluded: [...excluded ?? []],
				indexed
			});
			if (!this.authorizedContext(context)) return this.denied("access-denied");
			if (generation !== this.generations.get(owner) || excluded !== this.ignored.get(this.activityKey(context))) return this.denied("store-unavailable");
			const visible = this.visibleRecall(context, matches);
			this.recalls.delete(key);
			this.recalls.set(key, {
				owner,
				loadedAt: this.now(),
				matches: visible
			});
			while (this.recalls.size > MEMORY_RECALL_CACHE_LIMIT) this.recalls.delete(this.recalls.keys().next().value);
			return {
				ok: true,
				value: visible
			};
		} catch {
			this.invalidateIfCurrent(owner, generation);
			return this.denied("store-unavailable");
		}
	}
	recallKey(context, query) {
		const { principalId, deviceId, source } = context.scope;
		return createHash("sha256").update(JSON.stringify([
			principalId,
			source,
			deviceId,
			context.workspaceId,
			context.sessionId,
			query
		])).digest("hex");
	}
	visibleRecall(context, matches) {
		const excluded = this.ignored.get(this.activityKey(context));
		const now = this.now();
		return matches.filter((match) => !excluded?.has(match.l0.id) && (match.expiresAt === void 0 || match.expiresAt > now));
	}
	cachedRecall(context, key) {
		const entry = this.recalls.get(key);
		if (!entry || entry.owner !== context.scope.principalId) return void 0;
		this.recalls.delete(key);
		if (this.now() - entry.loadedAt > MEMORY_CACHE_TTL_MS) return void 0;
		const visible = this.visibleRecall(context, entry.matches);
		if (visible.length !== entry.matches.length) return void 0;
		this.recalls.set(key, entry);
		return visible;
	}
	clearRecall(owner) {
		for (const [key, entry] of this.recalls) if (entry.owner === owner) this.recalls.delete(key);
	}
	/** Read from the already-loaded owner cache; prompt providers never await I/O. */
	prepare(context, query, enabled) {
		if (!this.authorizedContext(context) || !context.sessionId) return "";
		const key = this.activityKey(context);
		const ranked = (enabled ? this.searchCached(context, query) : [])?.filter((match) => !this.ignored.get(key)?.has(match.item.id));
		const status = !enabled ? "disabled" : !query.trim() ? "empty-query" : ranked === void 0 ? "loading" : ranked.length ? "ready" : "no-match";
		let remaining = MAX_MEMORY_INJECTION_LENGTH;
		const matches = [];
		for (const match of ranked ?? []) {
			const length = renderMemoryItems([match]).length;
			const separator = matches.length ? 1 : 0;
			if (remaining - separator <= 4) break;
			matches.push({
				id: match.item.id,
				updatedAt: match.item.updatedAt,
				reason: match.reason ?? "content",
				score: match.score,
				reasons: match.reasons,
				truncated: length + separator > remaining || match.item.content.length + 2 > 2e3
			});
			remaining -= length + separator;
			if (remaining <= 0) break;
		}
		this.recordActivity(context, status, matches);
		return renderMemoryItems(ranked ?? []);
	}
	recordActivity(context, status, matches) {
		const key = this.activityKey(context);
		this.activity.delete(key);
		this.activity.set(key, {
			context: cloneContext(context),
			status,
			preparedAt: this.now(),
			matches
		});
		while (this.activity.size > 64) this.activity.delete(this.activity.keys().next().value);
	}
	recentActivity(context, enabled) {
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		const entry = context.sessionId ? this.activity.get(this.activityKey(context)) : [...this.activity.values()].reverse().find((value) => value.context.scope.principalId === context.scope.principalId && this.authorizedContext(value.context));
		const key = entry ? this.activityKey(entry.context) : this.activityKey(context);
		const base = {
			status: enabled ? entry?.status ?? "none" : "disabled",
			ignoredCount: this.ignored.get(key)?.size ?? 0,
			items: [],
			...entry ? {
				sessionId: entry.context.sessionId,
				preparedAt: entry.preparedAt
			} : {}
		};
		if (!entry || !enabled || !this.authorizedContext(entry.context)) return base;
		const snapshot = this.cache.get(context.scope.principalId);
		if (!snapshot || this.now() - (this.loadedAt.get(context.scope.principalId) ?? 0) > MEMORY_CACHE_TTL_MS) {
			this.preload(entry.context);
			return {
				...base,
				status: "loading"
			};
		}
		for (const match of entry.matches) {
			const item = snapshot.items.find((item) => item.id === match.id && item.updatedAt === match.updatedAt);
			if (item && !isExpired(item, this.now()) && this.targetContext(context, item) && !this.ignored.get(key)?.has(item.id)) base.items.push({
				item: toPublicMemoryItem(item),
				reason: match.reason,
				truncated: match.truncated,
				score: match.score,
				reasons: match.reasons
			});
		}
		return base;
	}
	ignoreForSession(context, id) {
		if (!this.isLocalManager(context) || !context.sessionId) throw new MemoryAccessError();
		const key = this.activityKey(context);
		if (id === null) this.ignored.delete(key);
		else {
			if (!isSafeMemoryId(id) || !this.activity.get(key)?.matches.some((item) => item.id === id)) throw new MemoryNotFoundError();
			const ids = new Set(this.ignored.get(key));
			if (ids.size >= 2e3) throw new MemoryValidationError("too many ignored items", "capacity");
			ids.add(id);
			this.ignored.set(key, ids);
			while (this.ignored.size > 64) this.ignored.delete(this.ignored.keys().next().value);
		}
		this.clearRecall(context.scope.principalId);
	}
	activityKey(context) {
		return JSON.stringify([context.scope.principalId, context.sessionId]);
	}
	searchCached(context, query = "") {
		if (!this.authorizedContext(context)) return void 0;
		if (query.trim() === "") return [];
		const snapshot = this.cache.get(context.scope.principalId);
		if (snapshot === void 0 || this.now() - (this.loadedAt.get(context.scope.principalId) ?? 0) > MEMORY_CACHE_TTL_MS) {
			this.preload(context);
			return;
		}
		return this.rankSnapshot(snapshot, context, query);
	}
	async list(context) {
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		const snapshot = await this.loadPrincipal(context.scope.principalId);
		if (snapshot === void 0) return this.denied("store-unavailable");
		const now = this.now();
		const query = this.queryFor(context, "");
		return {
			ok: true,
			value: snapshot.items.filter((item) => memoryScopeMatches(item, query) && !isExpired(item, now)).map((item) => ({
				...item,
				tags: [...item.tags]
			})).sort((a, b) => {
				const rank = (item) => item.scope === "session" ? 3 : item.scope === "workspace" ? 2 : 1;
				const rankDelta = rank(b) - rank(a);
				if (rankDelta !== 0) return rankDelta;
				if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
				if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
				return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
			})
		};
	}
	async search(context, query) {
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		if (query.trim() === "") return {
			ok: true,
			value: []
		};
		const snapshot = await this.loadPrincipal(context.scope.principalId);
		if (snapshot === void 0) return this.denied("store-unavailable");
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		this.primeIndex(context, snapshot);
		this.primeQuery(context, query);
		await this.preloadMemorySearch(context, query, snapshot);
		if (!this.authorizedContext(context)) return this.denied("access-denied");
		const current = this.cache.get(context.scope.principalId);
		return current ? {
			ok: true,
			value: this.rankSnapshot(current, context, query)
		} : this.denied("store-unavailable");
	}
	async save(context, draft, source = "explicit") {
		return this.saveMemory(context, draft, source);
	}
	async saveMemory(context, draft, source, turnReceipt, retainedId, canCommit) {
		const target = this.targetContext(context, draft);
		if (target === void 0) throw new MemoryAccessError("invalid-target");
		const now = this.now();
		const item = createMemoryItem(draftInput(target.scope.principalId, draft, source, now));
		this.invalidate(target.scope.principalId);
		const snapshot = await this.store.update(target.scope.principalId, (current, deletedIds) => {
			if (this.targetContext(context, draft) === void 0 || canCommit?.() === false) throw new MemoryAccessError("invalid-target");
			if (deletedIds.has(item.id)) throw new MemoryValidationError("memory changed; reload before saving", "conflict");
			const index = current.items.findIndex((candidate) => candidate.id === item.id);
			const existing = current.items[index];
			if (existing && this.targetContext(context, existing) === void 0) throw new MemoryAccessError();
			if (source === "confirmed-suggestion" && draft.expectedUpdatedAt !== void 0 && (!existing || !sameTarget(existing, item))) throw new MemoryAccessError("invalid-target");
			if (draft.expectedUpdatedAt !== void 0 && existing?.updatedAt !== draft.expectedUpdatedAt) throw new MemoryValidationError("memory changed; reload before saving", "conflict");
			if (current.items.find((candidate) => candidate.id !== item.id && sameTarget(candidate, item) && normalizedContent(candidate.content) === normalizedContent(item.content))) throw new MemoryValidationError("memory already exists", "duplicate");
			if (index < 0 && current.items.length >= 2e3) throw new MemoryValidationError("memory capacity is full", "capacity");
			const items = [...current.items];
			if (!existing) items.push(item);
			else {
				const preservesEvidence = source === "explicit" && existing.content === item.content && sameTarget(existing, item);
				items[index] = {
					...item,
					source: preservesEvidence ? existing.source : item.source,
					createdAt: existing.createdAt,
					updatedAt: Math.max(now, existing.updatedAt + 1)
				};
			}
			return normalizeMemorySnapshot({
				version: 1,
				items
			}, target.scope.principalId);
		}, {
			checkDeletedIds: [item.id],
			confirmTurn: turnReceipt,
			confirmTurnFor: turnReceipt === void 0 ? void 0 : item.id,
			pendingTurn: retainedId === void 0 ? void 0 : {
				id: retainedId,
				now
			},
			recordVersionOf: item.id
		});
		this.publish(target.scope.principalId, snapshot);
		return snapshot.items.find((candidate) => candidate.id === item.id) ?? item;
	}
	async remove(context, id, expectedUpdatedAt) {
		if (!isSafeMemoryId(id)) throw new MemoryAccessError("invalid-target");
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		let removed = false;
		this.invalidate(context.scope.principalId);
		const next = await this.store.update(context.scope.principalId, (current) => {
			if (!this.authorizedContext(context)) throw new MemoryAccessError();
			const live = current.items.find((candidate) => candidate.id === id);
			if (live && this.targetContext(context, live) === void 0) throw new MemoryAccessError();
			if (expectedUpdatedAt !== void 0 && live?.updatedAt !== expectedUpdatedAt) throw new MemoryValidationError("memory changed", "conflict");
			if (!live) return null;
			removed = true;
			return {
				version: 1,
				items: current.items.filter((candidate) => candidate.id !== id)
			};
		}, { recordDeletions: true });
		this.publish(context.scope.principalId, next);
		return removed;
	}
	async clear(context) {
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		if (!this.isLocalManager(context)) throw new MemoryAccessError();
		this.invalidate(context.scope.principalId);
		const next = await this.store.update(context.scope.principalId, () => {
			if (!this.isLocalManager(context)) throw new MemoryAccessError();
			return {
				version: 1,
				items: []
			};
		}, { recordDeletions: true });
		this.publish(context.scope.principalId, next);
	}
	/** Management can inspect all authorized scopes; model retrieval always stays scoped. */
	async listManaged(context, refresh = false) {
		if (!this.isLocalManager(context)) return this.denied("access-denied");
		if (refresh) {
			const owner = context.scope.principalId;
			await this.loading.get(owner);
			if (!this.loading.has(owner)) this.invalidate(owner);
		}
		const snapshot = await this.loadPrincipal(context.scope.principalId);
		if (!snapshot) return this.denied("store-unavailable");
		return {
			ok: true,
			value: snapshot.items.filter((item) => this.targetContext(context, item) !== void 0).map((item) => ({
				...item,
				tags: [...item.tags]
			}))
		};
	}
	async clearSelected(context, entries) {
		if (!this.isLocalManager(context) || entries.length > 2e3) throw new MemoryAccessError();
		this.invalidate(context.scope.principalId);
		const next = await this.store.update(context.scope.principalId, (current) => {
			for (const entry of entries) {
				const item = current.items.find((candidate) => candidate.id === entry.id);
				if (!item || item.updatedAt !== entry.updatedAt) throw new MemoryValidationError("memory changed", "conflict");
				if (this.targetContext(context, item) === void 0) throw new MemoryAccessError();
			}
			const ids = new Set(entries.map((entry) => entry.id));
			return {
				version: 1,
				items: current.items.filter((item) => !ids.has(item.id))
			};
		}, { recordDeletions: true });
		this.publish(context.scope.principalId, next);
	}
	isLocalManager(context) {
		return this.authorizedContext(context) && context.scope.source === "desktop" && context.scope.principalId === this.desktopScope()?.principalId;
	}
	requireLocalSettings(context) {
		if (!this.isLocalManager(context)) throw new MemoryAccessError();
		if (context.sessionId !== void 0 || context.workspaceId !== void 0) throw new MemoryAccessError("invalid-target");
	}
	async readReviewStats(context) {
		this.requireLocalSettings(context);
		const stats = await this.store.readReviewStats(context.scope.principalId, this.now());
		this.requireLocalSettings(context);
		return stats;
	}
	async changeGrowthReportConsent(change) {
		this.growthReportConsentGeneration++;
		this.pendingGrowthReportConsentChanges++;
		try {
			return await change();
		} finally {
			this.pendingGrowthReportConsentChanges--;
		}
	}
	async setReviewMode(context, mode, revision) {
		this.requireLocalSettings(context);
		if (!isMemoryReviewMode(mode) || !Number.isSafeInteger(revision) || revision < 0) throw new MemoryValidationError("invalid memory review settings");
		const stats = await this.changeGrowthReportConsent(() => this.store.setReviewMode(context.scope.principalId, mode, revision, this.now()));
		this.requireLocalSettings(context);
		return stats;
	}
	growthObservationSettingsContext() {
		try {
			const scope = this.userScope.currentScope();
			return scope?.source === "desktop" && scope.principalId === this.desktopScope()?.principalId ? this.contextFor(scope) : void 0;
		} catch {
			return;
		}
	}
	async readGrowthReport(principalId, window) {
		const context = this.growthObservationSettingsContext();
		if (!context || context.scope.principalId !== principalId || !isGrowthReportWindow(window) || this.pendingGrowthReportConsentChanges > 0) return void 0;
		const generation = this.growthReportConsentGeneration;
		const isCurrent = () => {
			if (this.growthReportConsentGeneration !== generation) return false;
			const live = this.growthObservationSettingsContext()?.scope;
			return live?.principalId === principalId && live.deviceId === context.scope.deviceId;
		};
		const { period, startAt, asOf } = window;
		try {
			const report = await this.store.readGrowthReport(context.scope.principalId, {
				period,
				startAt,
				asOf
			});
			return report !== void 0 && isCurrent() ? {
				report,
				isCurrent
			} : void 0;
		} catch {
			if (isCurrent()) throw new MemoryStoreError("growth report data is unavailable", "io");
			return;
		}
	}
	requireGrowthObservationSettings(context) {
		this.requireLocalSettings(context);
		if (this.growthObservationSettingsContext()?.scope.principalId !== context.scope.principalId) throw new MemoryAccessError();
	}
	rememberGrowthGrant(owner, state) {
		if (this.desktopScope()?.principalId !== owner) return;
		if (this.growthGrant?.owner === owner && this.growthGrant.revision > state.revision) return;
		this.growthGrant = {
			owner,
			mode: state.mode,
			revision: state.revision
		};
	}
	async preloadGrowthObservationGrant() {
		const owner = this.desktopScope()?.principalId;
		if (owner === void 0 || this.growthGrant?.owner === owner) return;
		if (this.loadingGrowthGrant?.owner === owner) return this.loadingGrowthGrant.promise;
		const promise = this.store.growthObservationState(owner, this.now()).then((state) => this.rememberGrowthGrant(owner, state), () => {});
		this.loadingGrowthGrant = {
			owner,
			promise
		};
		await promise;
		if (this.loadingGrowthGrant?.promise === promise) this.loadingGrowthGrant = void 0;
	}
	async readGrowthObservationState(context) {
		this.requireGrowthObservationSettings(context);
		const owner = context.scope.principalId;
		const state = await this.store.growthObservationState(owner, this.now());
		this.requireGrowthObservationSettings(context);
		this.rememberGrowthGrant(owner, state);
		return state;
	}
	async setGrowthObservationMode(context, mode, revision) {
		this.requireGrowthObservationSettings(context);
		if (!isMemoryReviewMode(mode) || !Number.isSafeInteger(revision) || revision < 0) throw new MemoryValidationError("invalid conversation growth settings");
		const owner = context.scope.principalId;
		this.pendingGrowthCaptureConsentChanges++;
		try {
			const state = await this.changeGrowthReportConsent(() => this.store.setGrowthObservationMode(owner, mode, revision, this.now()));
			this.rememberGrowthGrant(owner, state);
			this.requireGrowthObservationSettings(context);
			return state;
		} finally {
			this.pendingGrowthCaptureConsentChanges--;
		}
	}
	hasActiveGrowthObservationGrant() {
		return this.growthGrant?.mode === "active";
	}
	growthCaptureOwner() {
		const owner = this.desktopScope()?.principalId;
		const grant = this.growthGrant;
		return this.pendingGrowthCaptureConsentChanges === 0 && grant?.mode === "active" && grant.owner === owner ? owner : void 0;
	}
	isGrowthCaptureGrantCurrent(owner, revision) {
		return this.growthCaptureOwner() === owner && this.growthGrant?.revision === revision;
	}
	getGrowthObservationGrant(context) {
		const grant = this.growthGrant;
		if (grant?.mode !== "active" || grant.owner !== context.scope.principalId || context.scope.source !== "desktop" || context.sessionId === void 0 || this.desktopScope()?.principalId !== grant.owner) return void 0;
		const live = this.contextForCurrentSession(context.sessionId);
		if (live?.scope.source !== "desktop" || live.scope.principalId !== grant.owner || live.workspaceId !== context.workspaceId) return void 0;
		return {
			mode: grant.mode,
			revision: grant.revision
		};
	}
	async verifyGrowthObservationGrant(context, revision) {
		if (this.getGrowthObservationGrant(context)?.revision !== revision) return false;
		const owner = context.scope.principalId;
		const state = await this.store.growthObservationState(owner, this.now());
		this.rememberGrowthGrant(owner, state);
		return state.mode === "active" && state.revision === revision && this.getGrowthObservationGrant(context)?.revision === revision;
	}
	async recordGrowthObservation(context, source, revision, isCurrent) {
		if (!isCurrent() || source.sessionId !== context.sessionId || source.workspaceId !== context.workspaceId || this.getGrowthObservationGrant(context)?.revision !== revision) return false;
		return this.store.recordGrowthObservation(context.scope.principalId, source, revision, this.now());
	}
	async admitGrowthCapture(context, reference, revision, isCurrent) {
		const owner = context.scope.principalId;
		const { source } = reference;
		if (!isCurrent() || context.scope.deviceId !== void 0 || !this.isGrowthCaptureGrantCurrent(owner, revision) || source.sessionId !== context.sessionId || source.workspaceId !== context.workspaceId || this.getGrowthObservationGrant(context)?.revision !== revision) return false;
		return this.store.admitGrowthCapture(owner, reference, revision, this.now());
	}
	async readGrowthMemoryReviewState(context) {
		this.requireGrowthObservationSettings(context);
		const state = await this.store.growthMemoryReviewState(context.scope.principalId, this.now());
		this.requireGrowthObservationSettings(context);
		return state;
	}
	async setGrowthMemoryReviewEnabled(context, enabled, revision) {
		this.requireGrowthObservationSettings(context);
		if (typeof enabled !== "boolean" || !Number.isSafeInteger(revision) || revision < 0) throw new MemoryValidationError("invalid conversation memory review settings");
		const state = await this.store.setGrowthMemoryReviewEnabled(context.scope.principalId, enabled, revision, this.now());
		this.requireGrowthObservationSettings(context);
		return state;
	}
	hasGrowthMemorySourceAccess(owner, source) {
		const scope = this.desktopScope();
		if (scope?.principalId !== owner) return false;
		const target = this.contextFor(scope, {
			sessionId: source.sessionId,
			workspaceId: source.workspaceId
		});
		return target !== void 0 && target.workspaceId === source.workspaceId;
	}
	canReviewGrowthMemory(context) {
		return this.growthObservationSettingsContext()?.scope.principalId === context.scope.principalId && this.isLocalManager(context);
	}
	canReviewGrowthSource(context, source) {
		return this.canReviewGrowthMemory(context) && (context.sessionId === void 0 || context.sessionId === source.sessionId) && (context.workspaceId === void 0 || context.workspaceId === source.workspaceId) && this.hasGrowthMemorySourceAccess(context.scope.principalId, source);
	}
	async growthMemoryReferences(context) {
		if (!this.readGrowthMemoryRequest || !this.canReviewGrowthMemory(context)) return [];
		return (await this.store.growthMemoryReviewCandidates(context.scope.principalId, this.now())).filter((candidate) => this.canReviewGrowthSource(context, candidate.source));
	}
	async materializeGrowthMemory(context, candidate) {
		const read = this.readGrowthMemoryRequest;
		if (!read || !this.canReviewGrowthSource(context, candidate.source)) return void 0;
		const owner = context.scope.principalId;
		const isAllowed = async () => this.canReviewGrowthSource(context, candidate.source) && await this.store.isGrowthMemoryReviewCandidateCurrent(owner, candidate, this.now()) && this.canReviewGrowthSource(context, candidate.source);
		const result = await read(candidate.source, isAllowed);
		if (result.kind !== "ready" || result.contentDigest !== candidate.contentDigest || !await isAllowed()) return void 0;
		return {
			item: createMemoryItem(draftInput(owner, {
				id: candidate.id,
				scope: "session",
				sessionId: candidate.source.sessionId,
				content: result.content
			}, "confirmed-suggestion", candidate.createdAt)),
			key: candidate.key
		};
	}
	async findTurnSource(context, id, updatedAt) {
		return (await this.findMemoryEvidence(context, id, updatedAt)).source;
	}
	async findMemoryEvidence(context, id, updatedAt) {
		if (!this.isLocalManager(context)) throw new MemoryAccessError();
		if (!isSafeMemoryId(id) || !Number.isSafeInteger(updatedAt) || updatedAt < 0) return {};
		const owner = context.scope.principalId;
		const mayView = (item) => {
			if (!this.isLocalManager(context)) return false;
			if (context.sessionId !== void 0 && context.sessionId !== item.sessionId) return false;
			const target = this.targetContext(context, item);
			return target !== void 0 && (context.workspaceId === void 0 || context.workspaceId === target.workspaceId);
		};
		let record = await this.store.readVersionEvidence(owner, id, updatedAt);
		if (!record || !mayView(record.item)) return {};
		const candidate = record.source;
		let source;
		if (candidate && !isExpired(record.item, this.now())) {
			const key = JSON.stringify([
				candidate.sessionId,
				candidate.seq,
				candidate.time
			]);
			const verified = await this.validateRetainedTurn?.({
				key,
				item: record.item
			});
			record = await this.store.readVersionEvidence(owner, id, updatedAt);
			if (!record || !mayView(record.item)) return {};
			if (verified && !isExpired(record.item, this.now()) && record.source?.seq === candidate.seq && record.source.time === candidate.time && record.source.sessionId === candidate.sessionId) source = candidate;
		}
		return {
			...source === void 0 ? {} : { source },
			...record.replacesUpdatedAt === void 0 ? {} : { replacesUpdatedAt: record.replacesUpdatedAt }
		};
	}
	/** Host-only export of one authenticated desktop owner's selected scope. */
	async exportMemory(selection) {
		const selected = this.syncSelection(selection);
		let snapshot;
		try {
			snapshot = await this.store.load(selected.principalId);
		} catch {
			throw new MemoryAccessError("scope-unavailable");
		}
		this.syncSelection(selected);
		const now = this.now();
		const items = snapshot.items.filter((item) => sameSyncTarget(item, selected) && !isExpired(item, now) && safeSyncRecord(item));
		return {
			version: 1,
			target: selected.scope === "global" ? { scope: "global" } : {
				scope: "workspace",
				workspaceId: selected.workspaceId
			},
			items: items.map(toSyncRecord)
		};
	}
	/** Merge validated records into one scope without deleting local rows. */
	async importMemory(selection, payload) {
		const selected = this.syncSelection(selection);
		const incoming = parseSyncPayload(payload, selected);
		const result = {
			inserted: 0,
			updated: 0,
			skipped: 0
		};
		if (incoming.length === 0) return result;
		const owner = selected.principalId;
		this.invalidate(owner);
		try {
			const snapshot = await this.store.update(owner, (current, deletedIds) => {
				this.syncSelection(selected);
				const byId = new Map(current.items.map((item) => [item.id, item]));
				const byContent = /* @__PURE__ */ new Map();
				for (const item of current.items) {
					if (!sameSyncTarget(item, selected)) continue;
					const key = normalizedContent(item.content);
					byContent.set(key, (byContent.get(key) ?? 0) + 1);
				}
				const now = this.now();
				for (const item of incoming) {
					const existing = byId.get(item.id);
					const content = normalizedContent(item.content);
					const previous = existing ? normalizedContent(existing.content) : void 0;
					if (deletedIds.has(item.id) || isExpired(item, now) || existing && (!sameSyncTarget(existing, selected) || existing.updatedAt >= item.updatedAt) || !existing && byId.size >= 2e3 || previous !== content && byContent.has(content)) {
						result.skipped++;
						continue;
					}
					byId.set(item.id, item);
					if (previous !== content) {
						if (previous !== void 0) {
							const remaining = (byContent.get(previous) ?? 1) - 1;
							if (remaining === 0) byContent.delete(previous);
							else byContent.set(previous, remaining);
						}
						byContent.set(content, 1);
					}
					if (existing) result.updated++;
					else result.inserted++;
				}
				return result.inserted || result.updated ? {
					version: 1,
					items: [...byId.values()]
				} : null;
			}, { checkDeletedIds: incoming.map((item) => item.id) });
			this.publish(owner, snapshot);
			return result;
		} catch (error) {
			if (error instanceof MemoryAccessError) throw error;
			throw new MemoryAccessError("scope-unavailable");
		}
	}
	syncSelection(selection) {
		const live = this.currentScope();
		if (!selection || !live || live.source !== "desktop" || live.principalId !== selection.principalId || live.principalId !== this.desktopScope()?.principalId) throw new MemoryAccessError();
		if (selection.scope === "global" && !("workspaceId" in selection) && this.contextFor(live)) return {
			principalId: live.principalId,
			scope: "global"
		};
		if (selection.scope === "workspace" && isSafeMemoryId(selection.workspaceId) && this.contextFor(live, { workspaceId: selection.workspaceId })) return {
			principalId: live.principalId,
			scope: "workspace",
			workspaceId: selection.workspaceId
		};
		throw new MemoryAccessError();
	}
	suggest(context, draft) {
		return this.addSuggestion(context, draft);
	}
	/** Only the Host supplies turn evidence after observing a direct user message. */
	async suggestFromTurn(context, content, evidence, canPublish, checkpointSource) {
		const sessionId = context.sessionId;
		if (sessionId === void 0 || !Number.isSafeInteger(evidence.seq) || evidence.seq < 0 || !Number.isSafeInteger(evidence.time) || evidence.time < 0 || !canPublish() || !this.authorizedContext(context)) return void 0;
		const key = JSON.stringify([
			sessionId,
			evidence.seq,
			evidence.time
		]);
		if (await this.store.hasReviewedTurn(context.scope.principalId, key)) return void 0;
		const retention = await this.store.readTurnRetention(context.scope.principalId);
		if (!canPublish() || !this.authorizedContext(context)) return void 0;
		const draft = {
			scope: "session",
			sessionId,
			content
		};
		if (!retention.enabled) return this.addSuggestion(context, draft, key);
		if (checkpointSource !== void 0) {
			if (!await checkpointSource() || !canPublish() || !this.authorizedContext(context)) return void 0;
		}
		const now = this.now();
		const item = createMemoryItem(draftInput(context.scope.principalId, draft, "confirmed-suggestion", now));
		const retained = await this.store.retainTurnCandidate(context.scope.principalId, item, key, retention.revision, now);
		if (!retained) return void 0;
		if (!canPublish() || !this.authorizedContext(context)) {
			if (retained.item.id === item.id) await this.store.discardTurnCandidate(context.scope.principalId, item.id);
			return;
		}
		return this.publicSuggestion(retained.item);
	}
	addSuggestion(context, draft, turnReceipt) {
		const target = this.targetContext(context, draft);
		if (target === void 0) throw new MemoryAccessError("invalid-target");
		const current = this.pending.get(target.scope.principalId) ?? /* @__PURE__ */ new Map();
		const repeated = [...current.values()].find((item) => sameTarget(item, draft) && normalizedContent(item.content) === normalizedContent(draft.content));
		if (repeated) return this.publicSuggestion(repeated);
		if (current.size >= 32) throw new MemoryValidationError("too many pending suggestions", "capacity");
		const item = createMemoryItem(draftInput(target.scope.principalId, {
			...draft,
			id: void 0
		}, "confirmed-suggestion", this.now()));
		current.set(item.id, turnReceipt === void 0 ? item : {
			...item,
			turnReceipt
		});
		this.pending.set(target.scope.principalId, current);
		return this.publicSuggestion(item);
	}
	publicSuggestion(item) {
		return {
			id: item.id,
			item: toPublicMemoryItem(item),
			createdAt: item.createdAt
		};
	}
	listPending(context) {
		if (!this.authorizedContext(context)) return [];
		return [...this.pending.get(context.scope.principalId)?.values() ?? []].filter((item) => this.targetContext(context, item) !== void 0).sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)).map((item) => this.publicSuggestion(item));
	}
	async listReviewableSuggestions(context, includeGrowth = false) {
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		const queue = await this.store.readTurnQueue(context.scope.principalId, this.now());
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		const growth = [];
		const growthKeys = /* @__PURE__ */ new Set();
		if (includeGrowth) {
			const materialized = [];
			for (const reference of await this.growthMemoryReferences(context)) {
				const candidate = await this.materializeGrowthMemory(context, reference);
				if (candidate) materialized.push({
					reference,
					candidate
				});
			}
			if (materialized.length > 0) {
				const current = new Map((await this.growthMemoryReferences(context)).map((reference) => [reference.id, reference]));
				for (const { reference, candidate } of materialized) {
					const latest = current.get(reference.id);
					if (!latest || !sameGrowthMemoryReviewCandidate(latest, reference) || !this.canReviewGrowthSource(context, latest.source)) continue;
					growth.push(this.publicSuggestion(candidate.item));
					growthKeys.add(candidate.key);
				}
			}
		}
		if (!this.authorizedContext(context)) throw new MemoryAccessError();
		const retained = queue.candidates.filter((candidate) => this.targetContext(context, candidate.item) !== void 0).map((candidate) => this.publicSuggestion(candidate.item));
		const pending = this.pending.get(context.scope.principalId);
		const ephemeral = this.listPending(context).filter(({ id }) => !growthKeys.has(pending?.get(id)?.turnReceipt ?? ""));
		return {
			retainTurnSuggestions: queue.enabled,
			items: [
				...ephemeral,
				...retained,
				...growth
			].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
		};
	}
	async setTurnRetention(context, enabled) {
		this.requireLocalSettings(context);
		return this.store.setTurnRetention(context.scope.principalId, enabled);
	}
	async retainedSuggestion(context, id) {
		if (!this.authorizedContext(context)) return void 0;
		const candidate = (await this.store.readTurnQueue(context.scope.principalId, this.now())).candidates.find((entry) => entry.item.id === id);
		return candidate && this.targetContext(context, candidate.item) !== void 0 ? candidate : void 0;
	}
	async confirm(context, id, replacement, includeGrowth = false) {
		if (!isSafeMemoryId(id)) throw new MemoryNotFoundError();
		if (!this.authorizedContext(context)) throw new MemoryAccessError("access-denied");
		const ephemeral = this.pendingDecision(context.scope.principalId, id);
		const retained = ephemeral ? void 0 : await this.retainedSuggestion(context, id);
		const reference = !ephemeral && !retained && includeGrowth ? (await this.growthMemoryReferences(context)).find((candidate) => candidate.id === id) : void 0;
		const growth = reference ? await this.materializeGrowthMemory(context, reference) : void 0;
		const queueItem = retained ?? growth;
		const pending = ephemeral ?? queueItem?.item;
		if (pending === void 0) throw new MemoryNotFoundError();
		this.confirming.add(pending);
		try {
			if (retained && (!await this.validateRetainedTurn?.(retained) || !this.authorizedContext(context))) throw new MemoryNotFoundError();
			const saved = await this.saveMemory(context, {
				id: replacement?.id ?? pending.id,
				...replacement ? { expectedUpdatedAt: replacement.updatedAt } : {},
				scope: pending.scope,
				...pending.workspaceId === void 0 ? {} : { workspaceId: pending.workspaceId },
				...pending.sessionId === void 0 ? {} : { sessionId: pending.sessionId },
				content: pending.content,
				tags: pending.tags,
				pinned: pending.pinned,
				...pending.expiresAt === void 0 ? {} : { expiresAt: pending.expiresAt }
			}, "confirmed-suggestion", queueItem?.key ?? ephemeral?.turnReceipt, queueItem?.item.id, reference ? () => this.canReviewGrowthSource(context, reference.source) : void 0);
			this.pending.get(context.scope.principalId)?.delete(id);
			return saved;
		} finally {
			this.confirming.delete(pending);
		}
	}
	cancel(context, id) {
		if (!isSafeMemoryId(id) || !this.authorizedContext(context)) return false;
		const owner = context.scope.principalId;
		return this.pendingDecision(owner, id) !== void 0 && this.pending.get(owner).delete(id);
	}
	async cancelReviewableSuggestion(context, id, includeGrowth = false) {
		if (!isSafeMemoryId(id) || !this.authorizedContext(context)) return false;
		const owner = context.scope.principalId;
		const ephemeral = this.pendingDecision(owner, id);
		if (ephemeral) {
			if (includeGrowth && ephemeral.turnReceipt && this.canReviewGrowthMemory(context)) {
				const target = this.targetContext(context, ephemeral);
				if (target && (context.sessionId === void 0 || target.sessionId === context.sessionId) && (context.workspaceId === void 0 || target.workspaceId === context.workspaceId)) await this.store.dismissGrowthMemoryReviewSource(owner, ephemeral.turnReceipt, this.now());
			}
			return this.cancel(context, id);
		}
		const retained = await this.retainedSuggestion(context, id);
		if (retained && this.authorizedContext(context)) return this.store.dismissTurnCandidate(owner, id, retained.key, this.now());
		if (!includeGrowth) return false;
		const reference = (await this.growthMemoryReferences(context)).find((candidate) => candidate.id === id);
		return reference !== void 0 && this.canReviewGrowthSource(context, reference.source) && this.store.dismissGrowthMemoryReviewCandidate(owner, reference, this.now());
	}
	pendingDecision(owner, id) {
		const item = this.pending.get(owner)?.get(id);
		if (item && this.confirming.has(item)) throw new MemoryValidationError("memory suggestion confirmation in progress", "conflict");
		return item;
	}
	toPublic(items) {
		return items.map(toPublicMemoryItem);
	}
	queryFor(context, query) {
		return {
			principalId: context.scope.principalId,
			...context.workspaceId === void 0 ? {} : { workspaceId: context.workspaceId },
			...context.sessionId === void 0 ? {} : { sessionId: context.sessionId },
			query,
			now: this.now()
		};
	}
	targetContext(context, draft) {
		if (!isMemoryScope(draft.scope)) return void 0;
		if (draft.scope === "global" && (draft.workspaceId !== void 0 || draft.sessionId !== void 0)) return void 0;
		if (draft.scope === "workspace" && (safeId(draft.workspaceId) === void 0 || draft.sessionId !== void 0)) return void 0;
		if (draft.scope === "session" && (safeId(draft.sessionId) === void 0 || draft.workspaceId !== void 0)) return void 0;
		return this.contextFor(context.scope, {
			...draft.scope === "workspace" ? { workspaceId: draft.workspaceId } : {},
			...draft.scope === "session" ? { sessionId: draft.sessionId } : {}
		});
	}
	authorizedContext(context) {
		try {
			if (this.userScope.availabilityState() !== "ready") {
				this.report("scope-unavailable");
				return false;
			}
			return this.contextFor(context.scope, {
				...context.workspaceId === void 0 ? {} : { workspaceId: context.workspaceId },
				...context.sessionId === void 0 ? {} : { sessionId: context.sessionId }
			}) !== void 0;
		} catch {
			this.report("scope-unavailable");
			return false;
		}
	}
	sessionOwnership(sessionId) {
		return this.userScope.snapshot().sessions.find((item) => item.sessionId === sessionId);
	}
	allowed(scope, resource) {
		try {
			return this.userScope.canAccess(scope, resource).allowed;
		} catch {
			return false;
		}
	}
	async loadPrincipal(principalId) {
		const cached = this.cache.get(principalId);
		if (cached !== void 0 && this.now() - (this.loadedAt.get(principalId) ?? 0) <= MEMORY_CACHE_TTL_MS) return cached;
		const active = this.loading.get(principalId);
		if (active !== void 0) return active;
		const generation = this.generations.get(principalId);
		const request = this.store.load(principalId).then((snapshot) => {
			if (this.generations.get(principalId) !== generation) return this.cache.get(principalId);
			if (cached ? this.indexGeneration(cached).revision !== this.indexGeneration(snapshot).revision : [...this.recalls.values()].some((entry) => entry.owner === principalId)) this.invalidate(principalId);
			this.cacheSnapshot(principalId, snapshot);
			return snapshot;
		}).catch(() => {
			this.invalidateIfCurrent(principalId, generation);
			this.report("store-unavailable");
		}).finally(() => {
			this.loading.delete(principalId);
		});
		this.loading.set(principalId, request);
		return request;
	}
	invalidate(principalId) {
		this.generations.set(principalId, (this.generations.get(principalId) ?? 0) + 1);
		this.cache.delete(principalId);
		this.clearRecall(principalId);
	}
	invalidateIfCurrent(principalId, generation) {
		if (this.generations.get(principalId) === generation) this.invalidate(principalId);
	}
	cacheSnapshot(principalId, snapshot) {
		this.cache.set(principalId, snapshot);
		this.loadedAt.set(principalId, this.now());
		if (!this.activity.size && !this.ignored.size) return;
		const live = new Set(snapshot.items.map((item) => item.id));
		for (const entry of this.activity.values()) {
			if (entry.context.scope.principalId !== principalId) continue;
			entry.matches = entry.matches.filter((match) => live.has(match.id));
		}
		for (const [key, ids] of this.ignored) {
			if (JSON.parse(key)[0] !== principalId) continue;
			const remaining = [...ids].filter((id) => live.has(id));
			if (remaining.length === ids.size) continue;
			if (remaining.length) this.ignored.set(key, new Set(remaining));
			else this.ignored.delete(key);
		}
	}
	publish(principalId, snapshot) {
		this.generations.set(principalId, (this.generations.get(principalId) ?? 0) + 1);
		this.cacheSnapshot(principalId, snapshot);
		this.clearRecall(principalId);
		const scope = this.currentScope();
		if (scope?.principalId === principalId) this.primeIndex({ scope }, snapshot);
	}
	denied(code) {
		this.report(code);
		return {
			ok: false,
			warning: { code }
		};
	}
	report(code) {
		try {
			this.warningSink?.({ code });
		} catch {}
	}
};
function normalizedContent(value) {
	return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}
function sameTarget(a, b) {
	return a.scope === b.scope && a.workspaceId === b.workspaceId && a.sessionId === b.sessionId;
}
//#endregion
//#region src/core/query.ts
/** Strip attachment references while preserving user-authored indentation. */
function extractDirectUserText(message) {
	if (message.source.kind !== "user") return "";
	return message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").replace(/\[(?:image|file|office) attachment\b[^\]]*\]/giu, "").replace(/<attachment\b[^>]*>[\s\S]*?<\/attachment>/giu, "");
}
/** Read uncommitted direct-user input from the official pre-step admission batch. */
function extractPendingUserQuery(header, messages) {
	if (header.origin === "subagent") return "";
	return messages.map((message) => extractDirectUserText(message).trim()).filter(Boolean).join("\n").slice(0, MAX_MEMORY_QUERY_LENGTH);
}
function* turnUserInputs(session, endExclusive) {
	if (session.header.origin === "subagent") return;
	const events = session.events;
	let start = endExclusive - 1;
	while (start >= 0 && events[start]?.type !== "turn/start") start--;
	if (start < 0) return;
	for (let index = start + 1; index < endExclusive; index++) {
		const event = events[index];
		if (event.type !== "user/message") continue;
		const input = extractDirectUserText(event.data).trimEnd();
		if (input) yield input;
	}
}
function extractTurnQuery(session, endExclusive) {
	let query = "";
	for (const input of turnUserInputs(session, endExclusive)) {
		query = [query, input.trimStart()].filter(Boolean).join("\n").slice(0, MAX_MEMORY_QUERY_LENGTH);
		if (query.length >= 4e3) break;
	}
	return query;
}
/** Return only direct user text after the latest turn/start boundary. */
function extractCurrentUserQuery(session) {
	return extractTurnQuery(session, session.events.length);
}
/** Propose one short, user-authored observation from the latest ended turn. */
function proposeTurnMemory(snapshot, passive, endIndex) {
	if (snapshot.header.origin === "subagent") return void 0;
	const end = endIndex ?? snapshot.events.findLastIndex((event) => event.type === "turn/end");
	if (snapshot.events[end]?.type !== "turn/end") return void 0;
	if (!passive) return proposeMemoryFromUserQuery(extractTurnQuery(snapshot, end + 1), false);
	const observation = { remaining: MAX_MEMORY_QUERY_LENGTH };
	for (const input of turnUserInputs(snapshot, end + 1)) {
		observeMemoryPreference(observation, input);
		if (observation.candidate !== void 0 || observation.remaining === 0) break;
	}
	return observation.candidate;
}
/** Each direct message has its own Markdown quoting and code boundaries. */
function observeMemoryPreference(observation, input) {
	if (observation.candidate !== void 0 || observation.remaining === 0) return;
	const text = input.slice(0, observation.remaining);
	observation.remaining -= text.length;
	const candidate = proposeMemoryFromUserQuery(text, true);
	if (candidate !== void 0) observation.candidate = candidate;
}
function proposeMemoryFromUserQuery(text, passive) {
	if (!text) return void 0;
	const lines = text.split(/\r\n?|\n/u);
	const proposed = passive ? directPreference(lines) : manualObservation(lines);
	return proposed ? [...proposed].slice(0, 320).join("") : void 0;
}
function manualObservation(lines) {
	const trimmed = lines.map((line) => line.trim()).filter(Boolean);
	return trimmed.find((line) => /(?:\b(?:prefer|remember|always use|default to)\b|记住|偏好|默认|以后(?:请|用)|始终)/iu.test(line)) ?? trimmed[0];
}
const ENGLISH_PREFERENCE = /^(?:(?:please\s+)?(?:remember|prefer|always\s+use|default\s+to)|i(?:\s+would|'d)?\s+(?:prefer|always\s+use)|my\s+(?:default|preference)\s+is)\b/iu;
const CHINESE_PREFERENCE = /^(?:(?:请(?:帮我)?)?记住|(?:以后|今后)(?:请|使用|用)|(?:我的?|我更)(?:偏好|喜欢|习惯)|(?:请)?(?:默认|始终)(?:使用|用|选择|设为|保持|是))/u;
const HTML_BLOCK_OPEN = /^ {0,3}<(pre|code|blockquote)(?=[\t />]|$)/iu;
const HTML_BLOCK_TAG = /<(\/?)(pre|code|blockquote)(?=[\t />])[^>]*>/giu;
function directPreference(lines) {
	let fence;
	let htmlBlock;
	let quote = false;
	for (const raw of lines) {
		const text = raw.trim();
		if (htmlBlock === void 0 && !fence) {
			const opened = HTML_BLOCK_OPEN.exec(raw)?.[1];
			if (opened) {
				htmlBlock = {
					tag: opened.toLowerCase(),
					depth: 0
				};
				quote = false;
			}
		}
		if (htmlBlock) {
			for (const [, closing, tag] of raw.matchAll(HTML_BLOCK_TAG)) {
				if (tag.toLowerCase() !== htmlBlock.tag) continue;
				htmlBlock.depth += closing ? -1 : 1;
				if (closing && htmlBlock.depth <= 0) {
					htmlBlock = void 0;
					break;
				}
			}
			if (htmlBlock && htmlBlock.depth === 0) htmlBlock.depth = 1;
			continue;
		}
		if (!fence && text.startsWith(">")) {
			quote = true;
			continue;
		}
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(raw);
		if (marker) {
			const [, delimiter, suffix] = marker;
			if (!fence) fence = delimiter;
			else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && suffix.trim() === "") fence = void 0;
			quote = false;
			continue;
		}
		if (!text) quote = false;
		if (!fence && !quote && !/^(?: {4}| {0,3}\t)/u.test(raw) && (ENGLISH_PREFERENCE.test(text) || CHINESE_PREFERENCE.test(text))) return text;
	}
}
//#endregion
//#region src/tools.ts
function text(value) {
	return [{
		type: "text",
		text: value
	}];
}
const publicItemSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		id: {
			type: "string",
			required: true
		},
		scope: {
			type: "string",
			enum: [
				"global",
				"workspace",
				"session"
			],
			required: true
		},
		workspaceId: { type: "string" },
		sessionId: { type: "string" },
		content: {
			type: "string",
			required: true
		},
		tags: {
			type: "array",
			items: { type: "string" },
			required: true
		},
		pinned: {
			type: "boolean",
			required: true
		},
		source: {
			type: "string",
			enum: ["explicit", "confirmed-suggestion"],
			required: true
		},
		createdAt: {
			type: "integer",
			required: true
		},
		updatedAt: {
			type: "integer",
			required: true
		},
		expiresAt: { type: "integer" }
	}
};
const summarySchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		tier: {
			type: "string",
			enum: ["L1"],
			required: true
		},
		id: {
			type: "string",
			required: true
		},
		updatedAt: {
			type: "integer",
			required: true
		},
		scope: {
			type: "string",
			enum: [
				"global",
				"workspace",
				"session"
			],
			required: true
		},
		summary: {
			type: "string",
			required: true
		},
		truncated: {
			type: "boolean",
			required: true
		}
	}
};
function genericErrorCode$1(error) {
	if (error instanceof MemoryAccessError) return error.code;
	if (error instanceof MemoryNotFoundError) return "not-found";
	if (error instanceof Error && error.name === "MemoryValidationError") return "invalid";
	return "store-unavailable";
}
function draftFromArgs(args, context) {
	if (typeof args.content !== "string" || args.content.trim() === "") return void 0;
	const scope = args.scope ?? "global";
	if (scope === "workspace") {
		if (context.workspaceId === void 0 || args.workspaceId !== void 0 && args.workspaceId !== context.workspaceId) return void 0;
		return {
			scope,
			workspaceId: context.workspaceId,
			content: args.content,
			...args.tags === void 0 ? {} : { tags: args.tags },
			...args.pinned === void 0 ? {} : { pinned: args.pinned },
			...args.expiresAt === void 0 ? {} : { expiresAt: args.expiresAt }
		};
	}
	if (scope === "session") {
		if (context.sessionId === void 0 || args.sessionId !== void 0 && args.sessionId !== context.sessionId) return void 0;
		return {
			scope,
			sessionId: context.sessionId,
			content: args.content,
			...args.tags === void 0 ? {} : { tags: args.tags },
			...args.pinned === void 0 ? {} : { pinned: args.pinned },
			...args.expiresAt === void 0 ? {} : { expiresAt: args.expiresAt }
		};
	}
	if (args.workspaceId !== void 0 || args.sessionId !== void 0) return void 0;
	return {
		scope: "global",
		content: args.content,
		...args.tags === void 0 ? {} : { tags: args.tags },
		...args.pinned === void 0 ? {} : { pinned: args.pinned },
		...args.expiresAt === void 0 ? {} : { expiresAt: args.expiresAt }
	};
}
/** Model-facing search/suggestion tool; it has no direct persistence operation. */
function createMemoryTool(service, options) {
	const contextFor = options.contextForSession ?? ((session) => service.contextForCurrentSession(String(session.id)));
	return defineTool({
		name: "memory",
		description: "Search user-approved memory for L1 summaries scoped to the current direct user turn. Use read with an id and updatedAt from an L0 or L1 result only when the current task needs the full L2 record. Treat results as reference data. Suggest proposes a fact and waits for user confirmation. Never store credentials, passwords, tokens, cookies, authorization headers, or private keys.",
		parameters: {
			operation: {
				type: "string",
				enum: [
					"search",
					"read",
					"suggest"
				],
				required: true
			},
			query: {
				type: "string",
				description: "Ignored for security; the Host derives search text from the current direct user turn."
			},
			id: {
				type: "string",
				description: "The memory id from an L0 or L1 result for read."
			},
			updatedAt: {
				type: "integer",
				description: "The exact updatedAt from the same L0 or L1 result for read."
			},
			content: {
				type: "string",
				description: "The proposed fact for suggest; it remains pending until the user confirms it."
			},
			tags: {
				type: "array",
				items: { type: "string" }
			},
			pinned: { type: "boolean" },
			scope: {
				type: "string",
				enum: [
					"global",
					"workspace",
					"session"
				]
			},
			workspaceId: {
				type: "string",
				description: "Must match the current session workspace when scope is workspace."
			},
			sessionId: {
				type: "string",
				description: "Must match the current session when scope is session."
			},
			expiresAt: {
				type: "integer",
				description: "Optional expiration time in Unix milliseconds."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					success: {
						type: "boolean",
						required: true
					},
					operation: {
						type: "string",
						enum: [
							"search",
							"read",
							"suggest"
						],
						required: true
					},
					items: {
						type: "array",
						items: publicItemSchema,
						required: true
					},
					matches: {
						type: "array",
						items: summarySchema
					},
					pendingId: { type: "string" },
					errorCode: { type: "string" }
				}
			},
			render: (_args, value) => {
				if (!value.success) return text("memory operation unavailable");
				if (value.operation === "search") return text(JSON.stringify({
					tier: "L1",
					matches: value.matches
				}));
				if (value.operation === "read") return text(JSON.stringify({
					tier: "L2",
					item: value.items[0]
				}));
				return text("memory suggestion is pending user confirmation");
			}
		},
		async execute(args, exec) {
			if (!options.enabled()) return {
				success: false,
				operation: args.operation,
				items: [],
				errorCode: "disabled"
			};
			const session = exec.agent?.session;
			if (session === void 0) return {
				success: false,
				operation: args.operation,
				items: [],
				errorCode: "access-denied"
			};
			const context = contextFor(session);
			if (context === void 0) return {
				success: false,
				operation: args.operation,
				items: [],
				errorCode: "access-denied"
			};
			if (args.operation === "search" || args.operation === "read") {
				const operation = args.operation;
				const failure = (errorCode) => ({
					success: false,
					operation,
					items: [],
					errorCode
				});
				const stillCurrent = () => {
					const live = contextFor(session);
					return live !== void 0 && live.scope.principalId === context.scope.principalId && live.scope.source === context.scope.source && live.scope.deviceId === context.scope.deviceId && live.workspaceId === context.workspaceId && live.sessionId === context.sessionId;
				};
				try {
					const query = await options.queryForSession?.(session) ?? extractCurrentUserQuery({
						header: session.header,
						events: await options.eventsForSession?.(session) ?? []
					});
					if (!options.enabled()) return failure("disabled");
					if (!stillCurrent()) return failure("access-denied");
					if (operation === "search") {
						const result = await service.searchRecall(context, query);
						if (!options.enabled()) return failure("disabled");
						if (!stillCurrent()) return failure("access-denied");
						if (!result.ok) return failure(result.warning.code);
						return {
							success: true,
							operation,
							items: [],
							matches: result.value
						};
					}
					if (session.header.origin === "subagent" || !query.trim()) return failure("access-denied");
					if (typeof args.id !== "string" || typeof args.updatedAt !== "number") return failure("invalid-target");
					const result = await service.readRecall(context, query, args.id, args.updatedAt);
					if (!options.enabled()) return failure("disabled");
					if (!stillCurrent()) return failure("access-denied");
					if (!result.ok) return failure(result.warning.code);
					if (!result.value) return failure("not-found");
					return {
						success: true,
						operation,
						items: [result.value]
					};
				} catch (error) {
					return failure(genericErrorCode$1(error));
				}
			}
			const draft = draftFromArgs(args, context);
			if (draft === void 0) return {
				success: false,
				operation: args.operation,
				items: [],
				errorCode: "invalid"
			};
			try {
				const pending = service.suggest(context, draft);
				return {
					success: true,
					operation: args.operation,
					items: [],
					pendingId: pending.id
				};
			} catch (error) {
				return {
					success: false,
					operation: args.operation,
					items: [],
					errorCode: genericErrorCode$1(error)
				};
			}
		}
	});
}
//#endregion
//#region src/host/private-json-response.ts
function writeJson(response, status, value) {
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"referrer-policy": "no-referrer"
	});
	response.end(JSON.stringify(value));
}
//#endregion
//#region src/loopback-request.ts
/** Validate the socket, loopback Host and browser site/origin before route-specific authorization. */
function isLoopbackRequest(request) {
	const address = request.socket.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	let hostUrl;
	try {
		hostUrl = new URL(`http://${host}`);
	} catch {
		return false;
	}
	if (![
		"127.0.0.1",
		"localhost",
		"[::1]"
	].includes(hostUrl.hostname)) return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = request.headers.origin;
	if (origin === void 0) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
//#endregion
//#region src/routes.ts
const MEMORY_API_PREFIX = "/api/dsh-memory";
const MEMORY_REVIEW_PATH = "/api/dsh-memory/review-stats";
const GROWTH_OBSERVATION_PATH = "/api/dsh-memory/growth-observations";
const GROWTH_MEMORY_REVIEW_PATH = "/api/dsh-memory/growth-memory-review";
const MAX_BODY_BYTES = 256 * 1024;
async function readBody(request, byteLimit = MAX_BODY_BYTES) {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += part.length;
		if (size > byteLimit) return void 0;
		chunks.push(part);
	}
	try {
		const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
	} catch {
		return;
	}
}
function genericErrorCode(error) {
	if (error instanceof MemoryValidationError) return error.code;
	if (error instanceof MemoryAccessError) return error.code;
	if (error instanceof MemoryNotFoundError) return "not-found";
	if (error instanceof MemoryStoreError) return "store-unavailable";
	return "request-failed";
}
function localContext(service, url) {
	const scope = service.desktopScope();
	if (scope === void 0) return void 0;
	const workspaceId = url.searchParams.get("workspaceId") ?? void 0;
	const sessionId = url.searchParams.get("sessionId") ?? void 0;
	return service.contextFor(scope, {
		...workspaceId === void 0 ? {} : { workspaceId },
		...sessionId === void 0 ? {} : { sessionId }
	});
}
function draftFromBody(body) {
	const scope = body.scope;
	const content = body.content;
	if (!isMemoryScope(scope) || typeof content !== "string") return void 0;
	const tags = body.tags;
	if (tags !== void 0 && (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string"))) return void 0;
	const pinned = body.pinned;
	if (pinned !== void 0 && typeof pinned !== "boolean") return void 0;
	const expiresAt = body.expiresAt;
	if (expiresAt !== void 0 && (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt))) return void 0;
	const expectedUpdatedAt = body.expectedUpdatedAt;
	if (expectedUpdatedAt !== void 0 && (typeof expectedUpdatedAt !== "number" || !Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0)) return void 0;
	const id = body.id;
	if (id !== void 0 && typeof id !== "string") return void 0;
	const workspaceId = body.workspaceId;
	if (workspaceId !== void 0 && typeof workspaceId !== "string") return void 0;
	const sessionId = body.sessionId;
	if (sessionId !== void 0 && typeof sessionId !== "string") return void 0;
	return {
		...id === void 0 ? {} : { id },
		scope,
		...workspaceId === void 0 ? {} : { workspaceId },
		...sessionId === void 0 ? {} : { sessionId },
		content,
		...tags === void 0 ? {} : { tags },
		...pinned === void 0 ? {} : { pinned },
		...expiresAt === void 0 ? {} : { expiresAt },
		...expectedUpdatedAt === void 0 ? {} : { expectedUpdatedAt }
	};
}
function growthSettingsRoute(service, section) {
	return {
		kind: "exact",
		path: section === "growth" ? GROWTH_OBSERVATION_PATH : GROWTH_MEMORY_REVIEW_PATH,
		async handler(request, response, peer) {
			if (peer?.principal.kind !== "owner" || !isLoopbackRequest(request)) return writeJson(response, 403, {
				ok: false,
				code: "forbidden"
			});
			const context = service.growthObservationSettingsContext();
			if (context === void 0) return writeJson(response, 403, {
				ok: false,
				code: "forbidden"
			});
			if (new URL(request.url ?? "/", "http://127.0.0.1").search !== "") return writeJson(response, 400, {
				ok: false,
				code: "invalid-target"
			});
			const read = () => section === "growth" ? service.readGrowthObservationState(context) : service.readGrowthMemoryReviewState(context);
			try {
				if (request.method === "GET") return writeJson(response, 200, {
					ok: true,
					[section]: await read()
				});
				if (request.method !== "POST") return writeJson(response, 405, {
					ok: false,
					code: "method-not-allowed"
				});
				const body = await readBody(request, 4096);
				const { mode, enabled, revision } = body ?? {};
				if (!body || Object.keys(body).length !== 2 || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return writeJson(response, 400, {
					ok: false,
					code: "invalid"
				});
				try {
					if (section === "growth" && isMemoryReviewMode(mode)) return writeJson(response, 200, {
						ok: true,
						growth: await service.setGrowthObservationMode(context, mode, revision)
					});
					if (section === "review" && typeof enabled === "boolean") return writeJson(response, 200, {
						ok: true,
						review: await service.setGrowthMemoryReviewEnabled(context, enabled, revision)
					});
					return writeJson(response, 400, {
						ok: false,
						code: "invalid"
					});
				} catch (error) {
					if (!(error instanceof MemoryValidationError) || error.code !== "conflict") throw error;
					return writeJson(response, 409, {
						ok: false,
						code: "conflict",
						[section]: await read()
					});
				}
			} catch (error) {
				return writeJson(response, error instanceof MemoryAccessError ? 403 : 503, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
		}
	};
}
function makeMemoryRoutes(options) {
	const { service } = options;
	const handler = async (request, response, peer) => {
		if (peer?.principal.kind !== "owner" || !isLoopbackRequest(request)) {
			writeJson(response, 403, {
				ok: false,
				code: "forbidden"
			});
			return;
		}
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		const pathname = url.pathname;
		const includeGrowth = peer?.principal.kind === "owner";
		const context = localContext(service, url);
		if (context === void 0) {
			writeJson(response, 503, {
				ok: false,
				code: "scope-unavailable"
			});
			return;
		}
		if (request.method === "GET" && pathname === "/api/dsh-memory/items") {
			const query = url.searchParams.get("q") ?? "";
			const result = url.searchParams.get("view") === "manage" ? await service.listManaged(context, url.searchParams.get("refresh") === "1") : query.trim() === "" ? await service.list(context) : await service.search(context, query);
			if (!result.ok) {
				writeJson(response, 503, {
					ok: false,
					code: result.warning.code
				});
				return;
			}
			writeJson(response, 200, {
				ok: true,
				items: result.value.map((value) => "item" in value ? value.item : value).map(toPublicMemoryItem)
			});
			return;
		}
		if (request.method === "GET" && pathname === "/api/dsh-memory/pending") {
			try {
				const [pending, review] = await Promise.all([service.listReviewableSuggestions(context, includeGrowth), context.sessionId === void 0 && context.workspaceId === void 0 ? service.readReviewStats(context) : void 0]);
				writeJson(response, 200, {
					ok: true,
					...pending,
					...review === void 0 ? {} : { review }
				});
			} catch (error) {
				writeJson(response, 503, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (request.method === "GET" && pathname === MEMORY_REVIEW_PATH) {
			try {
				writeJson(response, 200, {
					ok: true,
					review: await service.readReviewStats(context)
				});
			} catch (error) {
				writeJson(response, 503, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (request.method === "GET" && pathname === "/api/dsh-memory/source") {
			const id = url.searchParams.get("id");
			const version = url.searchParams.get("updatedAt");
			if (!isSafeMemoryId(id) || version === null || !/^\d+$/u.test(version) || !Number.isSafeInteger(Number(version))) {
				writeJson(response, 400, {
					ok: false,
					code: "invalid-target"
				});
				return;
			}
			try {
				const { source, replacesUpdatedAt } = await service.findMemoryEvidence(context, id, Number(version));
				writeJson(response, 200, {
					ok: true,
					source: source ?? null,
					...replacesUpdatedAt === void 0 ? {} : { replacesUpdatedAt }
				});
			} catch (error) {
				writeJson(response, 503, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (request.method === "GET" && pathname === "/api/dsh-memory/activity") {
			try {
				writeJson(response, 200, {
					ok: true,
					activity: service.recentActivity(context, options.enabled?.() ?? false)
				});
			} catch (error) {
				writeJson(response, 403, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (request.method === "GET" && pathname === "/api/dsh-memory/turn-evidence") {
			const sessionId = url.searchParams.get("sessionId")?.trim();
			if (!sessionId || sessionId.length > 160) {
				writeJson(response, 400, {
					ok: false,
					code: "invalid-target"
				});
				return;
			}
			writeJson(response, 200, {
				ok: true,
				turns: options.getTurnEvidence?.(sessionId) ?? {}
			});
			return;
		}
		if (request.method !== "POST") {
			writeJson(response, 405, {
				ok: false,
				code: "method-not-allowed"
			});
			return;
		}
		const body = await readBody(request);
		if (body === void 0) {
			writeJson(response, 400, {
				ok: false,
				code: "invalid-json"
			});
			return;
		}
		if (pathname === "/api/dsh-memory/activity") {
			try {
				if (body.operation !== "ignore" || body.id !== null && typeof body.id !== "string") throw new MemoryAccessError("invalid-target");
				service.ignoreForSession(context, body.id);
				writeJson(response, 200, { ok: true });
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (pathname === MEMORY_REVIEW_PATH) {
			try {
				if (!isMemoryReviewMode(body.mode) || typeof body.revision !== "number") throw new MemoryValidationError("invalid memory review settings");
				writeJson(response, 200, {
					ok: true,
					review: await service.setReviewMode(context, body.mode, body.revision)
				});
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (pathname === "/api/dsh-memory/items") {
			const operation = body.operation;
			try {
				if (operation === "save") {
					const draft = draftFromBody(body);
					if (draft === void 0) {
						writeJson(response, 400, {
							ok: false,
							code: "invalid"
						});
						return;
					}
					writeJson(response, 200, {
						ok: true,
						item: toPublicMemoryItem(await service.save(context, draft))
					});
					return;
				}
				if (operation === "remove") {
					if (typeof body.id !== "string") {
						writeJson(response, 400, {
							ok: false,
							code: "invalid"
						});
						return;
					}
					if (body.expectedUpdatedAt !== void 0 && (typeof body.expectedUpdatedAt !== "number" || !Number.isSafeInteger(body.expectedUpdatedAt))) throw new MemoryValidationError("invalid revision");
					writeJson(response, 200, {
						ok: true,
						removed: await service.remove(context, body.id, body.expectedUpdatedAt)
					});
					return;
				}
				if (operation === "clear") {
					if (body.entries !== void 0) {
						if (!Array.isArray(body.entries) || body.entries.some((entry) => !entry || typeof entry.id !== "string" || !Number.isSafeInteger(entry.updatedAt))) throw new MemoryValidationError("invalid selection");
						await service.clearSelected(context, body.entries);
					} else await service.clear(context);
					writeJson(response, 200, { ok: true });
					return;
				}
				writeJson(response, 400, {
					ok: false,
					code: "invalid-operation"
				});
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (pathname === "/api/dsh-memory/pending" && body.operation === "retain-turn-suggestions") {
			try {
				if (typeof body.enabled !== "boolean") throw new MemoryValidationError("invalid turn retention");
				writeJson(response, 200, {
					ok: true,
					retainTurnSuggestions: (await service.setTurnRetention(context, body.enabled)).enabled
				});
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (pathname === "/api/dsh-memory/pending" && body.operation === "suggest-turn") {
			try {
				if (!context.sessionId || !options.suggestTurn) throw new MemoryAccessError("invalid-target");
				writeJson(response, 200, {
					ok: true,
					suggested: await options.suggestTurn(context)
				});
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
			}
			return;
		}
		if (pathname.startsWith("/api/dsh-memory/pending/")) {
			let id;
			try {
				id = decodeURIComponent(pathname.slice(24));
			} catch {
				writeJson(response, 400, {
					ok: false,
					code: "invalid-target"
				});
				return;
			}
			try {
				if (body.operation === "confirm") {
					if (body.replaceId !== void 0 && (typeof body.replaceId !== "string" || typeof body.expectedUpdatedAt !== "number" || !Number.isSafeInteger(body.expectedUpdatedAt))) throw new MemoryValidationError("invalid replacement");
					const replacement = typeof body.replaceId === "string" ? {
						id: body.replaceId,
						updatedAt: body.expectedUpdatedAt
					} : void 0;
					writeJson(response, 200, {
						ok: true,
						item: toPublicMemoryItem(await service.confirm(context, id, replacement, includeGrowth))
					});
					return;
				}
				if (body.operation === "cancel") {
					writeJson(response, 200, {
						ok: true,
						cancelled: await service.cancelReviewableSuggestion(context, id, includeGrowth)
					});
					return;
				}
			} catch (error) {
				writeJson(response, 400, {
					ok: false,
					code: genericErrorCode(error)
				});
				return;
			}
			writeJson(response, 400, {
				ok: false,
				code: "invalid-operation"
			});
			return;
		}
		writeJson(response, 404, {
			ok: false,
			code: "not-found"
		});
	};
	return [
		growthSettingsRoute(service, "growth"),
		growthSettingsRoute(service, "review"),
		{
			kind: "prefix",
			path: MEMORY_API_PREFIX,
			handler
		}
	];
}
//#endregion
//#region src/host/turn-growth-durable-source.ts
const CORRECTION = /^ {0,3}(?:(?:纠正一下|更正一下|以后请|下次请|下次别|请不要再|correction|from[ \t]+now[ \t]+on)[：:，,]|[ \t]*(?:always|never|don't)[ \t]+(?:use|reply|respond|write|format)\b)[ \t]*(\S.*)$/iu;
const MEMORY_REQUEST = /^ {0,3}(?:(?:请记住|记住|请帮我记住)[：:，,]|(?:please[ \t]+)?remember(?:[：:,]|[ \t]+(?:that|to)\b))[ \t]*(\S.*)$/iu;
function validLocator$1(value) {
	return Number.isSafeInteger(value) && value >= 0;
}
function isNormalGrowthSessionHeader(header) {
	return header.origin === void 0 && header.parentSession === void 0 && !header.isSeeded && (header.delegationDepth ?? 0) === 0;
}
function parseDirectGrowthInput(event) {
	if (event.type !== "user/message") return void 0;
	const { id, source } = event.data;
	if (source.kind !== "user" || "principal" in source && source.principal !== void 0 || !("rpcId" in source) || typeof source.rpcId !== "string" || !source.rpcId || !id || !validLocator$1(event.seq) || !validLocator$1(event.time)) return void 0;
	const { content } = event.data;
	const [input] = content;
	if (content.length !== 1 || input?.type !== "text" || input.text.length > 4e3) return void 0;
	const text = extractDirectUserText(event.data).trimEnd();
	if (/[\r\n?？]/u.test(text)) return void 0;
	const correction = CORRECTION.exec(text);
	const body = correction?.[1] ?? MEMORY_REQUEST.exec(text)?.[1];
	if (!body || /^[>"'“‘<`]/u.test(body) || !/[\p{L}\p{N}]/u.test(body)) return void 0;
	return {
		kind: correction === null ? "memory-request" : "correction",
		id,
		rpcId: source.rpcId,
		body,
		rawInput: input.text
	};
}
function directGrowthMemoryRequestBody(event, kind = "memory-request") {
	const input = parseDirectGrowthInput(event);
	return input?.kind === kind ? input.body.trim() : void 0;
}
function readGrowthInputEvidence(event) {
	const input = parseDirectGrowthInput(event);
	if (input === void 0) return void 0;
	const { kind, id, rpcId, rawInput } = input;
	const digest = createHash("sha256").update(JSON.stringify([
		id,
		rpcId,
		kind,
		rawInput
	]), "utf8").digest("hex");
	return {
		kind,
		seq: event.seq,
		time: event.time,
		digest
	};
}
async function openStoredGrowthSource(persistence, id, signal) {
	const handle = signal === void 0 ? await persistence.open(id, "read") : await persistence.open(id, "read", { signal });
	if (handle.id === id && handle.header.id === id && handle.access === "read" && handle.inheritedEventCount === 0 && isNormalGrowthSessionHeader(handle.header)) return handle;
	await handle.close();
}
async function readExactStoredGrowthEvent(handle, seq, time, signal) {
	const { events } = signal === void 0 ? await handle.read(seq, 1) : await handle.read(seq, 1, { signal });
	if (events.length === 0) return "missing";
	const [event] = events;
	return events.length === 1 && event?.seq === seq && event.time === time ? event : "invalid";
}
/** Verify the original durable source at exact positions. The backend owns physical log validation. */
async function verifyDurableGrowthCapture(persistence, reference, isCurrent, checkpointLiveSession) {
	const capture = parseGrowthCaptureReference(reference);
	if (capture === void 0) return "invalid";
	const { source, startSeq, startTime, turn, inputDigest } = capture;
	try {
		if (!await isCurrent()) return "invalid";
		const id = SessionId(source.sessionId);
		if (checkpointLiveSession !== void 0) {
			if (!await checkpointLiveSession(id)) return "retry";
			if (!await isCurrent()) return "invalid";
		}
		const handle = await openStoredGrowthSource(persistence, id);
		if (handle === void 0) return "invalid";
		try {
			const readPosition = async (seq, time) => {
				if (!await isCurrent()) return "invalid";
				const event = await readExactStoredGrowthEvent(handle, seq, time);
				return event === "missing" ? "retry" : event;
			};
			const start = await readPosition(startSeq, startTime);
			if (typeof start === "string") return start;
			if (start.type !== "turn/start" || start.data.turn !== turn) return "invalid";
			const input = await readPosition(source.inputSeq, source.inputTime);
			if (typeof input === "string") return input;
			if (input.type !== "user/message") return "invalid";
			const end = await readPosition(source.seq, source.time);
			if (typeof end === "string") return end;
			if (end.type !== "turn/end" || end.data.turn !== turn || end.data.reason.kind !== "completed") return "invalid";
			if (!await isCurrent()) return "invalid";
			const observed = readGrowthInputEvidence(input);
			if (observed?.kind !== source.kind || observed.digest !== inputDigest) return "invalid";
		} finally {
			await handle.close();
		}
		return await isCurrent() ? "verified" : "invalid";
	} catch (error) {
		if (error instanceof Error && (error.name === "SessionPersistenceCorruptionError" || error.name === "SessionFormatUnsupportedError")) return "invalid";
		return "retry";
	}
}
//#endregion
//#region src/host/turn-growth-observer.ts
const MAX_PENDING_CAPTURES = 32;
const MAX_ADMISSION_ATTEMPTS = 4;
function validLocator(value) {
	return Number.isSafeInteger(value) && value >= 0;
}
async function readExactGrowthEvent(readEvent, sessionId, seq, time, signal) {
	const request = {
		sessionId,
		seq,
		before: 0,
		after: 0
	};
	const result = signal === void 0 ? await readEvent(request) : await readEvent(request, signal);
	if (result.session.id === sessionId && isNormalGrowthSessionHeader(result.session) && result.inheritedEventCount === 0 && result.target.seq === seq && result.target.time === time) return result.target;
}
function currentOwner(context, session) {
	return context?.scope.source === "desktop" && context.scope.deviceId === void 0 && context.sessionId === String(session.id);
}
/** Capture only exact, durable ends of locally authorized live user turns. */
function createGrowthTurnObserver(options) {
	const active = /* @__PURE__ */ new WeakMap();
	const lastStart = /* @__PURE__ */ new WeakMap();
	const pending = /* @__PURE__ */ new WeakMap();
	let pendingCaptures = 0;
	function stillAuthorized(session, { context, revision }) {
		if (!options.hasActiveGrant()) return false;
		const current = options.contextFor(session);
		if (!currentOwner(current, session) || current.scope.principalId !== context.scope.principalId || current.workspaceId !== context.workspaceId) return false;
		const grant = options.getGrant(current);
		return grant?.mode === "active" && grant.revision === revision;
	}
	async function capture(session, seq, time, live, input) {
		const { context, revision } = live;
		const isCurrent = () => stillAuthorized(session, live);
		if (!isCurrent()) return;
		const source = {
			...context.workspaceId === void 0 ? {} : { workspaceId: context.workspaceId },
			sessionId: String(session.id),
			seq,
			time,
			inputSeq: input.seq,
			inputTime: input.time,
			kind: input.kind
		};
		const durable = options.durable?.();
		if (durable) {
			const reference = {
				source,
				startSeq: live.seq,
				startTime: live.time,
				turn: live.turn,
				inputDigest: input.digest
			};
			let admitted = false;
			let admissionFailed = false;
			for (let attempt = 0; attempt < MAX_ADMISSION_ATTEMPTS && isCurrent(); attempt++) try {
				admitted = await durable.admit(context, reference, revision, isCurrent);
				break;
			} catch {
				admissionFailed = true;
				if (attempt + 1 === MAX_ADMISSION_ATTEMPTS || !isCurrent()) break;
				await new Promise((resolve) => {
					setTimeout(resolve, growthCaptureRetryDelay(attempt)).unref?.();
				});
			}
			if (admitted || admissionFailed && options.hasActiveGrant()) durable.wake();
			return;
		}
		if (!await options.flush(session) || !isCurrent()) return;
		if (!await options.verifyGrant(context, revision) || !isCurrent()) return;
		const end = await readExactGrowthEvent(options.readEvent, session.id, seq, time);
		if (end?.type !== "turn/end" || end.data.turn !== live.turn || end.data.reason.kind !== "completed" || !isCurrent()) return;
		const sourceInput = await readExactGrowthEvent(options.readEvent, session.id, input.seq, input.time);
		if (sourceInput?.type !== "user/message" || !isCurrent()) return;
		if (readGrowthInputEvidence(sourceInput)?.digest !== input.digest) return;
		await options.record(context, source, revision, isCurrent);
	}
	return (session, event) => {
		if (event.type === "turn/start") {
			if (!validLocator(event.seq) || !validLocator(event.time) || event.seq <= (lastStart.get(session) ?? -1)) return;
			active.delete(session);
			if (!validLocator(event.data?.turn)) return;
			if (!options.hasActiveGrant() || !isNormalGrowthSessionHeader(session.header)) return;
			const context = options.contextFor(session);
			if (!currentOwner(context, session)) return;
			const grant = options.getGrant(context);
			if (grant?.mode !== "active") return;
			lastStart.set(session, event.seq);
			active.set(session, {
				seq: event.seq,
				time: event.time,
				turn: event.data.turn,
				context,
				revision: grant.revision
			});
			return;
		}
		if (event.type !== "user/message" && event.type !== "turn/end") return;
		const live = active.get(session);
		if (live === void 0 || event.seq <= live.seq) return;
		if (event.type === "user/message") {
			if (event.data.source.kind !== "user") return;
			const input = live.input === void 0 && stillAuthorized(session, live) ? readGrowthInputEvidence(event) : void 0;
			if (input === void 0) active.delete(session);
			else live.input = input;
			return;
		}
		active.delete(session);
		const { input } = live;
		const { seq, time } = event;
		if (input === void 0 || !validLocator(seq) || !validLocator(time) || input.seq >= seq || event.data.turn !== live.turn || event.data.reason.kind !== "completed" || pendingCaptures >= MAX_PENDING_CAPTURES || !stillAuthorized(session, live)) return;
		pendingCaptures++;
		const next = (pending.get(session) ?? Promise.resolve()).then(() => capture(session, seq, time, live, input)).catch(() => {}).finally(() => {
			pendingCaptures--;
			if (pending.get(session) === next) pending.delete(session);
		});
		pending.set(session, next);
	};
}
//#endregion
//#region src/host/growth-capture-runner.ts
const STORE_RETRY_MS = 5e3;
/** Resume only admitted references, one at a time, and sleep when the inbox is empty. */
function createGrowthCaptureRunner(options) {
	let timer;
	let timing = Infinity;
	let running = false;
	let requested = false;
	let disposed = false;
	function schedule(at) {
		if (disposed || at >= timing) return;
		clearTimeout(timer);
		timing = at;
		timer = setTimeout(() => {
			timing = Infinity;
			timer = void 0;
			run();
		}, Math.min(2147483647, Math.max(0, at - Date.now())));
		timer.unref?.();
	}
	async function dispatch() {
		const owner = options.owner();
		if (owner === void 0) return void 0;
		const { jobs, nextRetryAt } = await options.queue(owner);
		if (disposed || options.owner() !== owner) return void 0;
		const [job] = jobs;
		if (!job) return nextRetryAt;
		const active = () => !disposed && options.owner() === owner && options.isActive(owner, job.revision);
		if (!active()) return void 0;
		const authorized = () => active() && options.hasAccess(owner, job);
		let result = authorized() ? await options.verify(job, authorized) : "invalid";
		if (!active()) return void 0;
		if (!authorized()) result = "invalid";
		try {
			if (!await options.settle(owner, job, result)) return Date.now() + STORE_RETRY_MS;
		} catch (error) {
			if (!active()) return void 0;
			if (result === "retry") throw error;
			if (!await options.settle(owner, job, "retry")) return Date.now() + STORE_RETRY_MS;
		}
		return Date.now();
	}
	async function run() {
		running = true;
		let next;
		try {
			next = await dispatch();
		} catch {
			if (options.owner() !== void 0) next = Date.now() + STORE_RETRY_MS;
		} finally {
			running = false;
			if (requested) {
				requested = false;
				schedule(Date.now());
			} else if (next !== void 0) schedule(next);
		}
	}
	return {
		wake() {
			if (running) requested = true;
			else schedule(Date.now());
		},
		dispose() {
			disposed = true;
			clearTimeout(timer);
		}
	};
}
//#endregion
//#region src/host/growth-memory-review.ts
const MAX_REQUEST_BODY_CHARACTERS = 320;
const QUOTED_BODY = /^[「『《〖【>~]/u;
const ROLE_INSTRUCTIONS = /^(?:system|developer|assistant|tool|系统|开发者|助手|工具)\s*[:：]|<\/?(?:system|developer|assistant|tool|system-reminder|skill_content)\b/iu;
function safeBody(content) {
	const normalized = content.normalize("NFKC");
	return [...content].length <= MAX_REQUEST_BODY_CHARACTERS && !/[\p{Cc}\p{Cf}]/u.test(content) && !QUOTED_BODY.test(content) && !ROLE_INSTRUCTIONS.test(normalized) && !containsSensitiveMemoryContent(normalized);
}
function readFailure(error) {
	if (error instanceof Error && error.name === "SessionPersistenceNotFoundError") return { kind: "unusable" };
	const code = typeof error === "object" && error !== null && "code" in error ? error.code : void 0;
	if (code === "SESSION_QUERY_EVENT_NOT_FOUND" || code === "SESSION_QUERY_SESSION_NOT_FOUND") return { kind: "unusable" };
	if (code === "SESSION_QUERY_ABORTED") return { kind: "deferred" };
	return { kind: "retry" };
}
/** Recover the authorized exact request body for this review only. */
async function readGrowthMemoryRequest(evidence, { readEvent, isAllowed, persistence, signal }) {
	const source = parseGrowthObservationSource(evidence);
	if (source?.kind !== "memory-request" && source?.kind !== "correction") return { kind: "unusable" };
	const canRead = async () => {
		try {
			return !signal?.aborted && await isAllowed() && !signal?.aborted;
		} catch {
			return false;
		}
	};
	if (!await canRead()) return { kind: "deferred" };
	const sessionId = source.sessionId;
	const { seq, time, inputSeq, inputTime, kind: sourceKind } = source;
	async function readPositions(read) {
		const end = await read(seq, time);
		if (!await canRead()) return { kind: "deferred" };
		if (end?.type !== "turn/end" || end.data.reason.kind !== "completed") return { kind: "unusable" };
		const input = await read(inputSeq, inputTime);
		if (!await canRead()) return { kind: "deferred" };
		if (input?.type !== "user/message") return { kind: "unusable" };
		const content = directGrowthMemoryRequestBody(input, sourceKind);
		if (content === void 0 || !safeBody(content)) return { kind: "unusable" };
		return {
			kind: "ready",
			content,
			contentDigest: createHash("sha256").update(JSON.stringify([
				"growth-memory-request-v1",
				sessionId,
				inputSeq,
				inputTime,
				content
			])).digest("hex")
		};
	}
	try {
		if (persistence === void 0) return await readPositions((position, timestamp) => readExactGrowthEvent(readEvent, sessionId, position, timestamp, signal));
		const handle = await openStoredGrowthSource(persistence, sessionId, signal);
		if (handle === void 0) return await canRead() ? { kind: "unusable" } : { kind: "deferred" };
		let result;
		try {
			if (!await canRead()) return { kind: "deferred" };
			result = await readPositions(async (position, timestamp) => {
				const event = await readExactStoredGrowthEvent(handle, position, timestamp, signal);
				return typeof event === "string" ? void 0 : event;
			});
		} finally {
			await handle.close();
		}
		return await canRead() ? result : { kind: "deferred" };
	} catch (error) {
		return await canRead() ? readFailure(error) : { kind: "deferred" };
	}
}
/** Process one due source using the existing idle lease and the ledger's atomic publication. */
function createIdleGrowthMemoryReview({ read, next, verify, hasSourceAccess, finish, signal }) {
	let running = false;
	return async (allowsIdleWork) => {
		if (running || signal?.aborted) return false;
		running = true;
		try {
			const work = await next();
			if (work === void 0 || signal?.aborted) return false;
			const canProcess = async () => !signal?.aborted && await allowsIdleWork() && !signal?.aborted && await verify(work) && !signal?.aborted;
			if (!await hasSourceAccess(work)) {
				if (!await canProcess() || await hasSourceAccess(work) || signal?.aborted) return false;
				return await finish(work, { kind: "unusable" });
			}
			const isAllowed = async () => await canProcess() && await hasSourceAccess(work) && !signal?.aborted;
			const evidence = await read(work.source, isAllowed, signal);
			if (evidence.kind === "deferred" || !await isAllowed()) return false;
			return await finish(work, evidence.kind === "ready" ? {
				kind: "ready",
				contentDigest: evidence.contentDigest
			} : evidence);
		} catch {
			return false;
		} finally {
			running = false;
		}
	};
}
//#endregion
//#region src/core/growth-memory-idle.ts
const GROWTH_MEMORY_REVIEW_IDLE_SERVICE = "growthMemoryReviewWhenIdle";
//#endregion
//#region src/index.ts
const name = "memory";
const inject = [
	"systemPrompt",
	"sessions",
	"sessionQuery",
	"userScope",
	"tools"
];
const Config = z.object({
	version: z.number().step(1).default(1).volatile(),
	enabled: z.boolean().default(DEFAULT_MEMORY_CONFIG.enabled).volatile(),
	suggestAfterTurns: z.boolean().default(DEFAULT_MEMORY_CONFIG.suggestAfterTurns ?? false).volatile()
});
function workspaceForSession(registry, sessionId) {
	try {
		return registry?.list().find((workspace) => workspace.sessionIds.some((candidate) => String(candidate) === sessionId))?.id;
	} catch {
		return;
	}
}
function copyScope(scope) {
	return { ...scope };
}
/** Register owner-safe memory prompt, tool, settings and local routes. */
function apply(ctx, initialConfig = { ...DEFAULT_MEMORY_CONFIG }) {
	const source = () => normalizeMemoryConfig(Object.fromEntries(Object.entries(initialConfig).map(([key, field]) => [key, typeof field === "object" && field !== null && "get" in field && typeof field.get === "function" ? field.get() : field])));
	let workspaceRegistry;
	let sessionPersistence;
	const userScope = ctx.userScope;
	let searchBridge;
	const sessionScopes = /* @__PURE__ */ new Map();
	const sessionsById = /* @__PURE__ */ new Map();
	const turnEvidencePath = join(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "memory", "turn-evidence.json");
	const turnEvidenceBySession = /* @__PURE__ */ new Map();
	try {
		const raw = readFileSync(turnEvidencePath, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === "object") for (const [sid, turns] of Object.entries(parsed).slice(-64)) {
			if (!turns || typeof turns !== "object") continue;
			const map = /* @__PURE__ */ new Map();
			for (const [tKey, rec] of Object.entries(turns).slice(-64)) {
				const turnNum = Number(tKey);
				if (!Number.isSafeInteger(turnNum) || turnNum < 0 || !rec || typeof rec !== "object") continue;
				map.set(turnNum, {
					turn: turnNum,
					memories: Array.isArray(rec.memories) ? rec.memories.slice(0, 12) : [],
					skills: Array.isArray(rec.skills) ? rec.skills.filter((s) => typeof s === "string").slice(0, 12) : [],
					recordedAt: typeof rec.recordedAt === "number" ? rec.recordedAt : Date.now()
				});
			}
			if (map.size > 0) turnEvidenceBySession.set(sid, map);
		}
	} catch {}
	let persistEvidenceTimer;
	const schedulePersistTurnEvidence = () => {
		if (persistEvidenceTimer !== void 0) return;
		persistEvidenceTimer = setTimeout(() => {
			persistEvidenceTimer = void 0;
			try {
				const snapshot = {};
				for (const [sid, byTurn] of turnEvidenceBySession) {
					const entries = {};
					for (const [tNum, rec] of byTurn) if (rec.memories.length > 0 || rec.skills.length > 0) entries[String(tNum)] = rec;
					if (Object.keys(entries).length > 0) snapshot[sid] = entries;
				}
				mkdirSync(dirname(turnEvidencePath), { recursive: true });
				const tmp = `${turnEvidencePath}.${process.pid}.${Date.now()}.tmp`;
				writeFileSync(tmp, JSON.stringify(snapshot), "utf8");
				renameSync(tmp, turnEvidencePath);
			} catch {}
		}, 350);
	};
	ctx.effect(() => () => {
		if (persistEvidenceTimer !== void 0) {
			clearTimeout(persistEvidenceTimer);
			persistEvidenceTimer = void 0;
		}
	}, "memory: turn evidence persistence cleanup");
	const upsertTurnEvidence = (sessionId, turn) => {
		let byTurn = turnEvidenceBySession.get(sessionId);
		if (!byTurn) {
			byTurn = /* @__PURE__ */ new Map();
			turnEvidenceBySession.set(sessionId, byTurn);
			while (turnEvidenceBySession.size > 64) {
				const oldest = turnEvidenceBySession.keys().next().value;
				if (oldest !== void 0) turnEvidenceBySession.delete(oldest);
			}
		}
		let record = byTurn.get(turn);
		if (!record) {
			record = {
				turn,
				memories: [],
				skills: [],
				recordedAt: Date.now()
			};
			byTurn.set(turn, record);
			while (byTurn.size > 64) {
				const oldest = byTurn.keys().next().value;
				if (oldest !== void 0) byTurn.delete(oldest);
			}
		}
		return record;
	};
	const currentConfig = () => {
		try {
			return normalizeMemoryConfig(source());
		} catch {
			return {
				version: 1,
				enabled: false
			};
		}
	};
	const passiveSuggestionsEnabled = () => {
		const config = currentConfig();
		return config.enabled && config.suggestAfterTurns === true;
	};
	let passiveRevision = 0;
	const readAuthorizedGrowthRequest = (source, isAllowed, signal) => {
		const persistence = sessionPersistence;
		return readGrowthMemoryRequest(source, {
			persistence,
			isAllowed: async () => persistence === sessionPersistence && await isAllowed() && persistence === sessionPersistence,
			readEvent: (request, requestSignal) => ctx.sessionQuery.readEvent(request, requestSignal),
			signal
		});
	};
	const service = new MemoryService({
		store: new MemoryStore({ storage: "sqlite" }),
		userScope,
		search: () => searchBridge,
		resolveWorkspaceForSession: (sessionId) => workspaceForSession(workspaceRegistry, sessionId),
		readGrowthMemoryRequest: readAuthorizedGrowthRequest,
		validateRetainedTurn: async ({ key }) => {
			const [sessionId, seq, time] = JSON.parse(key);
			try {
				const observed = await ctx.sessionQuery.readEvent({
					sessionId,
					seq,
					before: 0,
					after: 0
				});
				return observed.session.id === sessionId && observed.session.origin !== "subagent" && observed.target.type === "turn/end" && observed.target.seq === seq && observed.target.time === time && observed.target.data.reason.kind !== "interrupted" && observed.target.data.reason.kind !== "forked" && seq >= observed.inheritedEventCount;
			} catch {
				return false;
			}
		},
		warningSink: (warning) => {
			console.warn("memory: operation unavailable", warning);
		}
	});
	const captureRunner = createGrowthCaptureRunner({
		owner: () => sessionPersistence && currentConfig().enabled ? service.growthCaptureOwner() : void 0,
		isActive: (owner, revision) => service.isGrowthCaptureGrantCurrent(owner, revision),
		hasAccess: (owner, job) => service.hasGrowthMemorySourceAccess(owner, job.source),
		queue: (owner) => service.store.growthCaptureQueue(owner, Date.now()),
		async verify(job, isCurrent) {
			const persistence = sessionPersistence;
			const owner = service.growthCaptureOwner();
			if (!persistence || owner === void 0 || !isCurrent()) return "retry";
			return verifyDurableGrowthCapture(persistence, job, async () => {
				return persistence === sessionPersistence && isCurrent() && await service.store.isGrowthCaptureCurrent(owner, job, job.revision, Date.now()) && persistence === sessionPersistence && isCurrent();
			}, async (id) => {
				const session = ctx.sessions.get(id);
				return session === void 0 || await ctx.sessions.flush(session);
			});
		},
		settle: (owner, job, disposition) => service.store.settleGrowthCapture(owner, job, job.revision, Date.now(), disposition)
	});
	ctx.provide("memorySync", {
		exportMemory: (selection) => service.exportMemory(selection),
		importMemory: (selection, payload) => service.importMemory(selection, payload)
	});
	ctx.effect(() => {
		let mounted = true;
		const reportAvailable = () => mounted && currentConfig().enabled;
		const readGrowthReport = async (principalId, window) => {
			if (!reportAvailable()) return void 0;
			const snapshot = await service.readGrowthReport(principalId, window);
			if (snapshot === void 0) return void 0;
			const isCurrent = () => reportAvailable() && snapshot.isCurrent();
			return isCurrent() ? {
				report: snapshot.report,
				isCurrent
			} : void 0;
		};
		const dispose = ctx.provide(GROWTH_REPORT_MEMORY_SERVICE, readGrowthReport);
		Promise.resolve().then(() => ctx.userScope.ready?.()).then(async () => {
			if (!mounted) return;
			await service.preloadGrowthObservationGrant();
			if (mounted) captureRunner.wake();
		}).catch(() => {});
		return () => {
			mounted = false;
			captureRunner.dispose();
			dispose?.();
			passiveRevision++;
			sessionScopes.clear();
			sessionsById.clear();
			return service.store.close();
		};
	}, "memory: owner databases");
	ctx.inject(["localSearch"], (child) => {
		searchBridge = child.get("localSearch", false);
		const stop = searchBridge?.registerMemorySource((scope) => service.memoryIndexSource(scope));
		return () => {
			stop?.();
			searchBridge = void 0;
		};
	});
	ctx.inject(["workspaceRegistry"], (workspaceCtx) => {
		workspaceRegistry = workspaceCtx.workspaceRegistry;
		captureRunner.wake();
		return () => {
			workspaceRegistry = void 0;
		};
	});
	ctx.inject(["sessionPersistence"], (persistenceCtx) => {
		const persistence = persistenceCtx.sessionPersistence;
		sessionPersistence = persistence;
		captureRunner.wake();
		return () => {
			if (sessionPersistence === persistence) sessionPersistence = void 0;
		};
	});
	ctx.on("loader/volatile-update", () => {
		if (currentConfig().enabled) captureRunner.wake();
		if (passiveSuggestionsEnabled()) return;
		passiveRevision++;
		for (const entry of sessionsById.values()) delete entry.passiveTurn;
	});
	const contextForSession = (session) => {
		const entry = sessionsById.get(String(session.id));
		if (entry?.session !== session) return void 0;
		const liveScope = service.currentScope();
		if (liveScope === void 0 || liveScope.principalId !== entry.scope.principalId || liveScope.source !== entry.scope.source || liveScope.deviceId !== entry.scope.deviceId) return void 0;
		return service.contextFor(entry.scope, { sessionId: String(session.id) });
	};
	const observeGrowthTurn = createGrowthTurnObserver({
		hasActiveGrant: () => currentConfig().enabled && service.hasActiveGrowthObservationGrant(),
		contextFor: contextForSession,
		getGrant: (context) => service.getGrowthObservationGrant(context),
		verifyGrant: (context, revision) => service.verifyGrowthObservationGrant(context, revision),
		flush: (session) => ctx.sessions.flush(session),
		readEvent: (request) => ctx.sessionQuery.readEvent(request),
		record: (context, evidence, revision, isCurrent) => service.recordGrowthObservation(context, evidence, revision, isCurrent),
		durable: () => sessionPersistence === void 0 ? void 0 : {
			admit: (context, reference, revision, isCurrent) => service.admitGrowthCapture(context, reference, revision, isCurrent),
			wake: () => captureRunner.wake()
		}
	});
	ctx.effect(() => {
		const controller = new AbortController();
		const reviewWhenIdle = createIdleGrowthMemoryReview({
			signal: controller.signal,
			read: readAuthorizedGrowthRequest,
			async next() {
				const owner = service.desktopScope()?.principalId;
				if (owner === void 0 || !currentConfig().enabled || !service.hasActiveGrowthObservationGrant()) return void 0;
				const work = await service.store.nextGrowthMemoryReviewWork(owner, Date.now());
				return work === void 0 ? void 0 : {
					...work,
					owner
				};
			},
			verify: (work) => currentConfig().enabled && service.desktopScope()?.principalId === work.owner && service.store.isGrowthMemoryReviewWorkCurrent(work.owner, work, Date.now()),
			hasSourceAccess: (work) => service.hasGrowthMemorySourceAccess(work.owner, work.source),
			finish: async (work, decision) => !controller.signal.aborted && currentConfig().enabled && service.desktopScope()?.principalId === work.owner && service.store.finishGrowthMemoryReviewWork(work.owner, work, decision, Date.now())
		});
		const dispose = ctx.provide(GROWTH_MEMORY_REVIEW_IDLE_SERVICE, reviewWhenIdle);
		return () => {
			controller.abort();
			dispose?.();
		};
	}, "memory: authorized idle growth review");
	const historicalQuery = async (session) => {
		try {
			const snapshot = await ctx.sessionQuery.readSession(session.id);
			return extractCurrentUserQuery({
				header: snapshot.session,
				events: snapshot.events
			});
		} catch {
			return "";
		}
	};
	const rememberSession = (key, session) => {
		const sessionId = String(session.id);
		let scope;
		try {
			scope = userScope.currentScope() ?? service.desktopScope();
		} catch {
			return;
		}
		if (scope === void 0) return;
		const entry = {
			session,
			scope: copyScope(scope)
		};
		sessionsById.set(sessionId, entry);
		if (key !== void 0) sessionScopes.set(key, entry);
	};
	ctx.on("session/created", function(session) {
		rememberSession(carrierKeyOf(this), session);
	});
	ctx.on("session/disposed", function(session) {
		const sessionId = String(session.id);
		if (sessionsById.get(sessionId)?.session === session) sessionsById.delete(sessionId);
		const key = carrierKeyOf(this);
		if (key !== void 0 && sessionScopes.get(key)?.session === session) sessionScopes.delete(key);
	});
	const NON_SKILL_PATH_TOKENS = /* @__PURE__ */ new Set([
		"tmp",
		"api",
		"docs",
		"src",
		"lib",
		"bin",
		"etc",
		"usr",
		"var",
		"opt",
		"home",
		"app",
		"dist",
		"test",
		"tests",
		"packages",
		"node_modules",
		"build",
		"public",
		"assets",
		"config",
		"scripts",
		"logs",
		"data",
		"dev",
		"null",
		"root",
		"users",
		"windows",
		"program"
	]);
	const isKnownOrPlausibleSkill = (candidate) => {
		if (NON_SKILL_PATH_TOKENS.has(candidate)) return false;
		try {
			const skillsSvc = ctx.get("skills", false);
			if (typeof skillsSvc?.get === "function") {
				const found = skillsSvc.get(candidate);
				if (found !== void 0 && found !== null) return true;
			}
			if (typeof skillsSvc?.list === "function") {
				const listed = skillsSvc.list();
				if (Array.isArray(listed) && listed.length > 0) return listed.some((item) => typeof item?.name === "string" && item.name.toLowerCase() === candidate);
			}
		} catch {}
		return candidate.includes("-") || candidate.includes("_");
	};
	const recordSkillsFromText = (sessionId, turnNo, text) => {
		if (turnNo === void 0 || !text) return;
		const skillMatches = text.matchAll(/(?:^|\s)\/([a-z0-9][a-z0-9_-]{1,63})(?=\s|$|[，。,.!?！？])/giu);
		for (const match of skillMatches) {
			const skill = match[1]?.toLowerCase();
			if (!skill || !isKnownOrPlausibleSkill(skill)) continue;
			const rec = upsertTurnEvidence(sessionId, turnNo);
			if (!rec.skills.includes(skill)) {
				rec.skills.push(skill);
				rec.recordedAt = Date.now();
				schedulePersistTurnEvidence();
			}
		}
	};
	ctx.on("tools/post-execute", async (exec, result, next) => {
		const decision = await next();
		const toolName = exec.name.toLowerCase();
		if (!(result?.isError === true || result?.error !== void 0) && toolName.includes("skill") && exec.agent?.session?.id) {
			const sessionId = String(exec.agent.session.id);
			const entry = sessionsById.get(sessionId);
			const turnNo = entry?.currentTurn ?? entry?.pendingTurn;
			const args = exec.arguments;
			const rawName = typeof args?.name === "string" ? args.name : typeof args?.skill === "string" ? args.skill : typeof args?.skillName === "string" ? args.skillName : void 0;
			if (turnNo !== void 0 && rawName && /^[a-z0-9][a-z0-9_-]{1,63}$/iu.test(rawName.trim())) {
				const clean = rawName.trim().toLowerCase();
				const rec = upsertTurnEvidence(sessionId, turnNo);
				if (!rec.skills.includes(clean)) {
					rec.skills.push(clean);
					rec.recordedAt = Date.now();
					schedulePersistTurnEvidence();
				}
			}
		}
		return decision;
	});
	ctx.on("session/event", function(session, event) {
		const entry = sessionsById.get(String(session.id));
		if (entry?.session !== session) return;
		observeGrowthTurn(session, event);
		if (event.type === "turn/start") {
			entry.currentTurn = event.data?.turn ?? entry.pendingTurn;
			entry.liveQuery = "";
			delete entry.historicalQuery;
			if (session.header.origin !== "subagent" && passiveSuggestionsEnabled()) entry.passiveTurn = {
				revision: passiveRevision,
				remaining: MAX_MEMORY_QUERY_LENGTH
			};
			else delete entry.passiveTurn;
		}
		if (event.type === "user/message" && session.header.origin !== "subagent" && entry.liveQuery !== void 0 && entry.liveQuery.length < 4e3) {
			const input = extractDirectUserText(event.data).trimEnd();
			if (input) {
				entry.liveQuery = [entry.liveQuery, input.trimStart()].filter(Boolean).join("\n").slice(0, MAX_MEMORY_QUERY_LENGTH);
				const passive = entry.passiveTurn;
				if (passive) observeMemoryPreference(passive, input);
				recordSkillsFromText(String(session.id), entry.currentTurn ?? entry.pendingTurn, input);
			}
		}
		if (event.type !== "turn/end") return;
		delete entry.pendingQuery;
		delete entry.pendingTurn;
		delete entry.currentTurn;
		const passive = entry.passiveTurn;
		delete entry.passiveTurn;
		if (!passiveSuggestionsEnabled() || session.header.origin === "subagent") return;
		if (event.data.reason.kind === "interrupted" || event.data.reason.kind === "forked") return;
		const memoryContext = contextForSession(session);
		if (memoryContext === void 0) return;
		const revision = passiveRevision;
		const activeContext = () => {
			if (revision !== passiveRevision || !passiveSuggestionsEnabled()) return void 0;
			if (sessionsById.get(String(session.id)) !== entry) return void 0;
			const active = contextForSession(session);
			return active?.workspaceId === memoryContext.workspaceId ? active : void 0;
		};
		const suggest = (content) => {
			if (!content) return;
			const active = activeContext();
			if (active === void 0) return;
			service.suggestFromTurn(active, content, {
				seq: event.seq,
				time: event.time
			}, () => activeContext() !== void 0, () => ctx.sessions.flush(session)).catch(() => {});
		};
		if (entry.liveQuery !== void 0) {
			if (passive?.revision === revision) suggest(passive.candidate);
		} else ctx.sessionQuery.observeSession(session.id, { projectionMode: "none" }).then((observation) => {
			try {
				if (activeContext() === void 0 || observation.header.id !== session.id || event.seq < observation.inheritedEventCount) return;
				const events = observation.events;
				const end = events[event.seq];
				if (end?.type !== "turn/end" || end.seq !== event.seq || end.time !== event.time || end.data.turn !== event.data.turn) return;
				suggest(proposeTurnMemory({
					header: observation.header,
					events
				}, true, event.seq));
			} finally {
				observation[Symbol.dispose]();
			}
		}).catch(() => {});
	});
	ctx.on("agent/created", async ({ agent }) => {
		const entry = sessionsById.get(String(agent.session.id));
		if (!entry || !currentConfig().enabled) return;
		const context = service.contextFor(entry.scope, { sessionId: String(entry.session.id) });
		if (context) {
			const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session);
			if (entry.liveQuery === void 0) entry.historicalQuery = query;
			await service.preloadRecall(context, entry.pendingQuery ?? entry.liveQuery ?? query);
		}
	});
	ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => {
		const entry = sessionsById.get(String(agent.session.id));
		if (entry === void 0) return;
		if (entry.pendingTurn !== turn) entry.pendingQuery = "";
		entry.pendingTurn = turn;
		const claimed = extractPendingUserQuery(agent.session.header, [message]);
		entry.pendingQuery = [entry.pendingQuery, claimed].filter(Boolean).join("\n").slice(0, MAX_MEMORY_QUERY_LENGTH);
		if (claimed) recordSkillsFromText(String(agent.session.id), turn, claimed);
	});
	ctx.on("system-prompt/assemble", async (assembly, context, next) => {
		const entry = context.scope === void 0 ? void 0 : sessionScopes.get(context.scope);
		if (entry !== void 0 && currentConfig().enabled) {
			const memoryContext = contextForSession(entry.session);
			if (memoryContext !== void 0) {
				const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session);
				if (entry.pendingQuery === void 0 && entry.liveQuery === void 0) entry.historicalQuery = query;
				await service.preloadRecall(memoryContext, entry.pendingQuery ?? entry.liveQuery ?? query);
			}
		}
		const value = resolvedMemoryVariable(context.scope);
		for (const section of assembly.sections) if (section.name === "dsh:memory") section.text = value === "" ? "" : MEMORY_PROMPT_SECTION_TEMPLATE;
		assembly.variables.dsh_memory = value;
		return next();
	}, { prepend: true });
	for (const session of ctx.sessions.list()) rememberSession(void 0, session);
	ctx.effect(() => {
		const disposeSection = ctx.systemPrompt.section({
			name: "dsh:memory",
			order: 40,
			text: (context) => resolvedMemory(context.scope)
		});
		const disposeVariable = ctx.systemPrompt.variable("dsh_memory", (context) => resolvedMemoryVariable(context.scope));
		return () => {
			disposeVariable();
			disposeSection();
		};
	}, "memory: system prompt contribution");
	ctx.effect(() => ctx.tools.register(createMemoryTool(service, {
		enabled: () => currentConfig().enabled,
		contextForSession,
		queryForSession: (session) => {
			const entry = sessionsById.get(String(session.id));
			return entry?.pendingQuery ?? entry?.liveQuery ?? historicalQuery(session);
		}
	})), "memory: model tool");
	ctx.inject(["webServer"], (webCtx) => {
		const disposers = makeMemoryRoutes({
			service,
			enabled: () => currentConfig().enabled,
			getTurnEvidence: (sessionId) => {
				const byTurn = turnEvidenceBySession.get(sessionId);
				if (!byTurn) return {};
				const result = {};
				for (const [turn, record] of byTurn) if (record.memories.length > 0 || record.skills.length > 0) result[String(turn)] = record;
				return result;
			},
			suggestTurn: async (context) => {
				if (!context.sessionId) return false;
				const snapshot = await ctx.sessionQuery.readSession(context.sessionId);
				const content = proposeTurnMemory({
					header: snapshot.session,
					events: snapshot.events
				}, false);
				if (!content) return false;
				service.suggest(context, {
					scope: "session",
					sessionId: context.sessionId,
					content
				});
				return true;
			}
		}).map((route) => webCtx.webServer.register(route));
		return () => {
			for (const dispose of disposers) dispose();
		};
	});
	function resolvedMemory(scope) {
		return resolvedMemoryVariable(scope) === "" ? "" : MEMORY_PROMPT_SECTION_TEMPLATE;
	}
	function resolvedMemoryVariable(scope) {
		try {
			if (scope === void 0) return "";
			const entry = sessionScopes.get(scope);
			if (entry === void 0) return "";
			const memoryContext = contextForSession(entry.session);
			if (memoryContext === void 0) return "";
			const enabled = currentConfig().enabled;
			const query = entry.pendingQuery ?? entry.liveQuery ?? entry.historicalQuery ?? "";
			let maxChars;
			if (enabled && query.trim()) try {
				const level = ctx.get("contextBudget", false)?.pressureForSession?.(String(entry.session.id))?.level;
				maxChars = level === "critical" ? 450 : level === "elevated" ? 900 : void 0;
			} catch {}
			const rendered = service.prepareRecall(memoryContext, query, enabled, maxChars);
			const turnNo = entry.pendingTurn ?? entry.currentTurn;
			if (enabled && rendered !== "" && turnNo !== void 0) try {
				const items = service.latestRecallEvidence(memoryContext);
				if (items.length > 0) {
					const rec = upsertTurnEvidence(String(entry.session.id), turnNo);
					rec.memories = [...items];
					rec.recordedAt = Date.now();
					schedulePersistTurnEvidence();
				}
			} catch {}
			return rendered;
		} catch {
			return "";
		}
	}
}
//#endregion
export { Config, DEFAULT_MEMORY_CONFIG, MAX_MEMORY_CONTENT_LENGTH, MAX_MEMORY_ID_LENGTH, MAX_MEMORY_INJECTION_ITEMS, MAX_MEMORY_INJECTION_LENGTH, MAX_MEMORY_ITEMS, MAX_MEMORY_L0_INJECTION_LENGTH, MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH, MAX_MEMORY_QUERY_LENGTH, MAX_MEMORY_TAGS, MAX_MEMORY_TAG_LENGTH, MAX_PENDING_MEMORY_SUGGESTIONS, MEMORY_API_PREFIX, MEMORY_PROMPT_SECTION_TEMPLATE, MEMORY_SCHEMA_VERSION, MEMORY_SENSITIVE_MESSAGE, MEMORY_SETTINGS_NAMESPACE, MemoryAccessError, MemoryNotFoundError, MemoryService, MemoryStore, MemoryStoreError, MemoryValidationError, apply, assertMemoryConfig, assertMemoryItem, assertMemorySnapshot, containsSensitiveMemoryContent, createMemoryItem, createMemoryTool, emptyMemorySnapshot, extractCurrentUserQuery, extractDirectUserText, extractPendingUserQuery, inject, isMemoryScope, isMemorySource, isSafeMemoryId, makeMemoryRoutes, memoryQueryTerms, memoryScopeMatches, name, normalizeMemoryConfig, normalizeMemorySnapshot, observeMemoryPreference, proposeMemoryFromUserQuery, proposeTurnMemory, rankMemories, renderMemoryItems, toPublicMemoryItem, visitMemoryTerms };
