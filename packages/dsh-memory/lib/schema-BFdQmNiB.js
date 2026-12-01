//#region src/core/schema.ts
const MEMORY_SCHEMA_VERSION = 1;
const MEMORY_SETTINGS_NAMESPACE = "memory";
const MAX_MEMORY_CONTENT_LENGTH = 2e3;
const MAX_MEMORY_TAGS = 10;
const MAX_MEMORY_TAG_LENGTH = 64;
const MAX_MEMORY_ITEMS = 2e3;
const MAX_MEMORY_INJECTION_ITEMS = 5;
const MAX_MEMORY_INJECTION_LENGTH = 2e3;
const MAX_MEMORY_QUERY_LENGTH = 4e3;
const MAX_PENDING_MEMORY_SUGGESTIONS = 32;
const MAX_MEMORY_ID_LENGTH = 128;
const MEMORY_SENSITIVE_MESSAGE = "此内容看起来包含凭据，不建议保存为长期记忆。";
var MemoryValidationError = class extends Error {
	code;
	constructor(message, code = "invalid") {
		super(message);
		this.code = code;
		this.name = "MemoryValidationError";
	}
};
const SAFE_ID = /^(?!\.{1,2}$)[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
function isSafeMemoryId(value) {
	return typeof value === "string" && value.length <= 128 && SAFE_ID.test(value);
}
function isMemoryScope(value) {
	return value === "global" || value === "workspace" || value === "session";
}
function isMemorySource(value) {
	return value === "explicit" || value === "confirmed-suggestion";
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isOpaqueId(value) {
	return typeof value === "string" && SAFE_ID.test(value);
}
function isTime(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isContent(value) {
	return typeof value === "string" && value.length > 0 && value.length <= 2e3 && value.trim().length > 0 && !/[\u0000]/u.test(value);
}
function isTag(value) {
	return typeof value === "string" && value.length > 0 && value.length <= 64 && value.trim().length > 0 && !/[\u0000\s]/u.test(value);
}
const SENSITIVE_PATTERNS = [
	/-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----/iu,
	/\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|pwd|cookie|authorization)\b\s*[:=]\s*[^\s]{8,}/iu,
	/\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/iu,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u,
	/\b(?:sk|rk)-[A-Za-z0-9_-]{16,}\b/u
];
/** Detect obvious credentials without returning or logging the matched text. */
function containsSensitiveMemoryContent(content) {
	return SENSITIVE_PATTERNS.some((pattern) => pattern.test(content));
}
function parseItem(value, strict, expectedPrincipalId) {
	if (!isRecord(value)) {
		if (strict) throw new MemoryValidationError("memory item must be an object");
		return;
	}
	const id = value.id;
	const principalId = value.principalId;
	const scope = value.scope;
	const workspaceId = value.workspaceId;
	const sessionId = value.sessionId;
	const content = value.content;
	const tags = value.tags;
	const pinned = value.pinned;
	const source = value.source;
	const createdAt = value.createdAt;
	const updatedAt = value.updatedAt;
	const expiresAt = value.expiresAt;
	const invalid = () => {
		if (strict) throw new MemoryValidationError("memory item contains an invalid field");
	};
	if (!isSafeMemoryId(id) || !isOpaqueId(principalId) || !isMemoryScope(scope) || !isContent(content) || !Array.isArray(tags) || tags.length > 10 || !tags.every(isTag) || new Set(tags).size !== tags.length || typeof pinned !== "boolean" || !isMemorySource(source) || !isTime(createdAt) || !isTime(updatedAt) || expiresAt !== void 0 && !isTime(expiresAt)) return invalid();
	if (containsSensitiveMemoryContent(content)) {
		if (strict) throw new MemoryValidationError(MEMORY_SENSITIVE_MESSAGE, "sensitive");
		return;
	}
	if (expectedPrincipalId !== void 0 && principalId !== expectedPrincipalId) return invalid();
	if (scope === "global" && (workspaceId !== void 0 || sessionId !== void 0)) return invalid();
	if (scope === "workspace" && (!isOpaqueId(workspaceId) || sessionId !== void 0)) return invalid();
	if (scope === "session" && (!isOpaqueId(sessionId) || workspaceId !== void 0)) return invalid();
	return {
		id,
		principalId,
		scope,
		...scope === "workspace" ? { workspaceId } : {},
		...scope === "session" ? { sessionId } : {},
		content,
		tags: [...tags],
		pinned,
		source,
		createdAt,
		updatedAt,
		...expiresAt === void 0 ? {} : { expiresAt }
	};
}
function emptyMemorySnapshot() {
	return {
		version: 1,
		items: []
	};
}
/** Normalize a storage value by dropping malformed rows and bounding the list. */
function normalizeMemorySnapshot(value, expectedPrincipalId) {
	if (value === void 0) return emptyMemorySnapshot();
	if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.items)) throw new MemoryValidationError("unsupported or invalid memory snapshot");
	const items = [];
	for (const candidate of value.items) {
		const item = parseItem(candidate, false, expectedPrincipalId);
		if (item === void 0 || items.some((existing) => existing.id === item.id) || items.length >= 2e3) continue;
		items.push(item);
	}
	return {
		version: 1,
		items
	};
}
function assertMemoryItem(value, expectedPrincipalId) {
	if (parseItem(value, true, expectedPrincipalId) === void 0) throw new MemoryValidationError("memory item is invalid");
}
function assertMemorySnapshot(value, expectedPrincipalId) {
	if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.items) || value.items.length > 2e3) throw new MemoryValidationError("memory snapshot is invalid");
	const ids = /* @__PURE__ */ new Set();
	for (const candidate of value.items) {
		assertMemoryItem(candidate, expectedPrincipalId);
		if (ids.has(candidate.id)) throw new MemoryValidationError("memory item IDs must be unique");
		ids.add(candidate.id);
	}
}
function createMemoryItem(input) {
	const id = input.id ?? `memory-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
	const tags = [...new Set((input.tags ?? []).map((tag) => tag.trim()))];
	const item = {
		id,
		principalId: input.principalId,
		scope: input.scope,
		...input.scope === "workspace" ? { workspaceId: input.workspaceId } : {},
		...input.scope === "session" ? { sessionId: input.sessionId } : {},
		content: input.content,
		tags,
		pinned: input.pinned === true,
		source: input.source,
		createdAt: input.createdAt,
		updatedAt: input.updatedAt,
		...input.expiresAt === void 0 ? {} : { expiresAt: input.expiresAt }
	};
	assertMemoryItem(item, input.principalId);
	return item;
}
function toPublicMemoryItem(item) {
	return {
		id: item.id,
		scope: item.scope,
		...item.workspaceId === void 0 ? {} : { workspaceId: item.workspaceId },
		...item.sessionId === void 0 ? {} : { sessionId: item.sessionId },
		content: item.content,
		tags: [...item.tags],
		pinned: item.pinned,
		source: item.source,
		createdAt: item.createdAt,
		updatedAt: item.updatedAt,
		...item.expiresAt === void 0 ? {} : { expiresAt: item.expiresAt }
	};
}
//#endregion
export { toPublicMemoryItem as C, normalizeMemorySnapshot as S, createMemoryItem as _, MAX_MEMORY_ITEMS as a, isMemorySource as b, MAX_MEMORY_TAG_LENGTH as c, MEMORY_SENSITIVE_MESSAGE as d, MEMORY_SETTINGS_NAMESPACE as f, containsSensitiveMemoryContent as g, assertMemorySnapshot as h, MAX_MEMORY_INJECTION_LENGTH as i, MAX_PENDING_MEMORY_SUGGESTIONS as l, assertMemoryItem as m, MAX_MEMORY_ID_LENGTH as n, MAX_MEMORY_QUERY_LENGTH as o, MemoryValidationError as p, MAX_MEMORY_INJECTION_ITEMS as r, MAX_MEMORY_TAGS as s, MAX_MEMORY_CONTENT_LENGTH as t, MEMORY_SCHEMA_VERSION as u, emptyMemorySnapshot as v, isSafeMemoryId as x, isMemoryScope as y };
