import { createHash } from 'node:crypto';
import { createMemoryItem, isMemoryScope, isSafeMemoryId, MAX_MEMORY_INJECTION_ITEMS, MAX_MEMORY_ITEMS, MAX_MEMORY_QUERY_LENGTH, MAX_PENDING_MEMORY_SUGGESTIONS, MemoryValidationError, normalizeMemorySnapshot, toPublicMemoryItem, } from "./schema.js";
import { memoryScopeMatches, rankMemories } from "./rank.js";
import { matchesRecallScope, rankIndexedMemories, renderMemoryRecall } from "./recall.js";
import { MemoryStore, MemoryStoreError } from "../store.js";
import { memoryIndexGeneration } from "../memory-index-generation.js";
import { parseSyncPayload, safeSyncRecord, sameSyncTarget, toSyncRecord } from "./memory-sync.js";
import { renderMemoryItems } from "./rank.js";
import { MAX_MEMORY_INJECTION_LENGTH } from "./schema.js";
import { isMemoryReviewMode } from "./review-stats.js";
import { sameGrowthMemoryReviewCandidate, } from "./growth-memory-review.js";
import { isGrowthReportWindow } from "./growth-report.js";
export class MemoryAccessError extends Error {
    code;
    constructor(code = 'access-denied') {
        super('memory access is unavailable');
        this.code = code;
        this.name = 'MemoryAccessError';
    }
}
export class MemoryNotFoundError extends Error {
    constructor() {
        super('memory item is unavailable');
        this.name = 'MemoryNotFoundError';
    }
}
const MEMORY_CACHE_TTL_MS = 10_000;
const MEMORY_RECALL_CACHE_LIMIT = 64;
function safeId(value) {
    return value !== undefined && isSafeMemoryId(value) ? value : undefined;
}
function asPrincipal(value) {
    return isSafeMemoryId(value) ? value : undefined;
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
    return item.expiresAt !== undefined && item.expiresAt <= now;
}
function draftInput(principalId, draft, source, now) {
    return {
        ...(draft.id === undefined ? {} : { id: draft.id }),
        principalId,
        scope: draft.scope,
        ...(draft.scope === 'workspace' ? { workspaceId: asWorkspace(draft.workspaceId) } : {}),
        ...(draft.scope === 'session' ? { sessionId: asSession(draft.sessionId) } : {}),
        content: draft.content,
        tags: draft.tags,
        pinned: draft.pinned,
        source,
        createdAt: now,
        updatedAt: now,
        ...(draft.expiresAt === undefined ? {} : { expiresAt: draft.expiresAt }),
    };
}
/**
 * Host-side memory service. It deliberately keeps a synchronous cache for
 * prompt assembly and a separate async path for settings/tools. A failed load
 * never replaces a principal's cache with another principal's data.
 */
export class MemoryService {
    store;
    now;
    userScope;
    resolveWorkspaceForSession;
    warningSink;
    searchBridge;
    validateRetainedTurn;
    readGrowthMemoryRequest;
    indexGenerations = new WeakMap();
    cache = new Map();
    loading = new Map();
    loadedAt = new Map();
    generations = new Map();
    recalls = new Map();
    pending = new Map();
    confirming = new WeakSet();
    // Process-local UI state contains identifiers/reasons, never query or prompt text.
    activity = new Map();
    ignored = new Map();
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
        if (cached)
            return cached;
        const generation = memoryIndexGeneration(snapshot);
        this.indexGenerations.set(snapshot, generation);
        return generation;
    }
    async memoryIndexSource(scope) {
        if (!this.authorizedContext({ scope }))
            throw new MemoryAccessError();
        const snapshot = await this.loadPrincipal(scope.principalId);
        if (!snapshot || !this.authorizedContext({ scope }))
            throw new MemoryAccessError();
        return this.indexGeneration(snapshot);
    }
    primeIndex(context, snapshot) {
        try {
            const bridge = this.searchBridge?.();
            if (!bridge || !this.authorizedContext(context))
                return;
            const generation = this.indexGeneration(snapshot);
            void bridge.syncMemory(context.scope, generation.revision, generation.docs).catch(() => { });
        }
        catch {
            // The validated memory JSON remains available when the derived index fails.
        }
    }
    primeQuery(context, query) {
        if (!query.trim() || !this.authorizedContext(context))
            return;
        try {
            void this.searchBridge?.()?.warmMemoryQuery(context.scope, query).catch(() => { });
        }
        catch {
            // Optional vectors never delay or prevent prompt construction.
        }
    }
    async preloadMemorySearch(context, query, snapshot = this.cache.get(context.scope.principalId)) {
        if (!snapshot || !query.trim() || !this.authorizedContext(context))
            return;
        await this.waitIndexedSearch(context, query, this.indexGeneration(snapshot).revision);
        // A cache can expire while a long database batch occupies the Worker.
        // Recheck here before the synchronous prompt variable reads it.
        if (this.authorizedContext(context))
            await this.loadPrincipal(context.scope.principalId);
    }
    async waitIndexedSearch(context, query, revision) {
        const bridge = this.searchBridge?.();
        if (!bridge?.preloadMemorySearch)
            return;
        const filter = {
            ...this.queryFor(context, query), limit: MAX_MEMORY_INJECTION_ITEMS, exclude: this.ignored.get(this.activityKey(context)),
        };
        let timer;
        try {
            const deadline = new Promise(resolve => { timer = setTimeout(resolve, 80); });
            await Promise.race([bridge.preloadMemorySearch(context.scope, revision, query, filter), deadline]);
        }
        catch {
            // The worker only contributes optional ranking. Authoritative recall has its own local path.
        }
        finally {
            clearTimeout(timer);
        }
    }
    rankSnapshot(snapshot, context, query) {
        const ignored = this.ignored.get(this.activityKey(context));
        const request = this.queryFor(context, query);
        try {
            const bridge = this.searchBridge?.();
            const hits = bridge?.searchMemory(context.scope, this.indexGeneration(snapshot).revision, query, {
                ...request, limit: MAX_MEMORY_INJECTION_ITEMS, exclude: ignored,
            });
            if (hits !== undefined) {
                const visible = snapshot.items.filter(item => !ignored?.has(item.id) && matchesRecallScope(item, request)
                    && this.targetContext(context, item));
                return rankIndexedMemories(visible, hits).map(match => ({ ...match, item: { ...match.item, tags: [...match.item.tags] } }));
            }
        }
        catch {
            // Independent owner checks on the authoritative-memory fallback still apply.
        }
        return rankMemories(snapshot.items.filter(item => !ignored?.has(item.id)), request);
    }
    desktopScope() {
        try {
            if (this.userScope.availabilityState() !== 'ready')
                return undefined;
            const principalId = asPrincipal(this.userScope.localPrincipal().id);
            return principalId === undefined ? undefined : { principalId, source: 'desktop' };
        }
        catch {
            return undefined;
        }
    }
    currentScope() {
        try {
            if (this.userScope.availabilityState() !== 'ready')
                return undefined;
            const scope = this.userScope.currentScope() ?? this.desktopScope();
            if (scope === undefined || asPrincipal(scope.principalId) === undefined)
                return undefined;
            return { ...scope, principalId: asPrincipal(scope.principalId) };
        }
        catch {
            return undefined;
        }
    }
    localContext() {
        const scope = this.desktopScope();
        return scope === undefined ? undefined : this.contextFor(scope);
    }
    contextForCurrentSession(sessionId) {
        const scope = this.currentScope();
        return scope === undefined ? undefined : this.contextFor(scope, { sessionId });
    }
    contextFor(scope, target = {}) {
        try {
            if (this.userScope.availabilityState() !== 'ready')
                return undefined;
            const principalId = asPrincipal(scope.principalId);
            if (principalId === undefined)
                return undefined;
            const normalizedScope = { ...scope, principalId };
            if (!this.allowed(normalizedScope, { kind: 'principal', principalId }))
                return undefined;
            const sessionId = asSession(target.sessionId);
            let workspaceId = asWorkspace(target.workspaceId);
            if (target.sessionId !== undefined && sessionId === undefined)
                return undefined;
            if (target.workspaceId !== undefined && workspaceId === undefined)
                return undefined;
            if (sessionId !== undefined) {
                const ownership = this.sessionOwnership(sessionId);
                if (ownership === undefined)
                    return undefined;
                if (normalizedScope.source === 'desktop' && ownership.createdByPrincipalId !== principalId)
                    return undefined;
                if (!this.allowed(normalizedScope, { kind: 'session', sessionId }))
                    return undefined;
                let ownedWorkspace = asWorkspace(ownership.workspaceId);
                if (ownedWorkspace === undefined && this.resolveWorkspaceForSession !== undefined) {
                    try {
                        ownedWorkspace = asWorkspace(this.resolveWorkspaceForSession(sessionId));
                    }
                    catch { /* use global/session memory only */ }
                }
                // An explicitly requested workspace must be proven to belong to the
                // session. Otherwise an unresolved registry must not become a way to
                // attach memory to an arbitrary workspace.
                if (workspaceId !== undefined && ownedWorkspace === undefined)
                    return undefined;
                if (workspaceId !== undefined && workspaceId !== ownedWorkspace)
                    return undefined;
                workspaceId ??= ownedWorkspace;
                if (workspaceId !== undefined && !this.allowed(normalizedScope, { kind: 'workspace', workspaceId }))
                    return undefined;
            }
            else if (workspaceId !== undefined && !this.allowed(normalizedScope, { kind: 'workspace', workspaceId })) {
                return undefined;
            }
            return {
                scope: normalizedScope,
                ...(workspaceId === undefined ? {} : { workspaceId }),
                ...(sessionId === undefined ? {} : { sessionId }),
            };
        }
        catch {
            return undefined;
        }
    }
    async preload(context) {
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        const snapshot = await this.loadPrincipal(context.scope.principalId);
        if (snapshot)
            this.primeIndex(context, snapshot);
        return snapshot === undefined
            ? this.denied('store-unavailable')
            : { ok: true, value: snapshot };
    }
    /** L1 search for the current session. The Worker returns projections of matching records. */
    async searchRecall(context, query) {
        const owner = context.scope.principalId;
        const generation = this.generations.get(owner);
        const result = await this.loadRecall(context, query);
        if (!result.ok)
            return result;
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        if (generation !== this.generations.get(owner))
            return this.denied('store-unavailable');
        return { ok: true, value: this.visibleRecall(context, result.value).map(match => ({ ...match.l1 })) };
    }
    async preloadRecall(context, query) {
        await this.loadRecall(context, query);
    }
    /** The official prompt provider reads only a bounded, current L0 projection. */
    prepareRecall(context, query, enabled, budget) {
        if (!context.sessionId || !this.authorizedContext(context))
            return '';
        query = query.slice(0, MAX_MEMORY_QUERY_LENGTH);
        const cached = enabled && query.trim() ? this.cachedRecall(context, this.recallKey(context, query)) : [];
        const { text, included } = renderMemoryRecall(cached ?? [], budget);
        const status = !enabled ? 'disabled' : !query.trim() ? 'empty-query'
            : cached === undefined ? 'loading' : included.length ? 'ready' : 'no-match';
        const activity = included.map(({ l0, reason, score, reasons }) => ({
            id: l0.id,
            updatedAt: l0.updatedAt,
            truncated: l0.truncated,
            reason,
            score,
            reasons,
            scope: l0.scope,
            preview: l0.summary.replace(/\s+/gu, ' ').trim().slice(0, 140),
        }));
        this.recordActivity(context, status, activity);
        return text;
    }
    /** Return bounded verifiable metadata for memories applied by the latest prepareRecall. */
    latestRecallEvidence(context) {
        if (!this.authorizedContext(context) || !context.sessionId)
            return [];
        const entry = this.activity.get(this.activityKey(context));
        if (!entry || entry.matches.length === 0)
            return [];
        return entry.matches
            .filter(match => typeof match.preview === 'string' && match.preview !== '')
            .slice(0, 6)
            .map(match => ({
            id: match.id,
            scope: match.scope ?? 'global',
            preview: match.preview,
            updatedAt: match.updatedAt,
            ...(match.reason ? { reason: match.reason } : {}),
        }));
    }
    /** L2 resolves one explicit version against live storage and current authorization. */
    async readRecall(context, query, id, updatedAt) {
        if (!isSafeMemoryId(id) || !Number.isSafeInteger(updatedAt) || updatedAt < 0)
            return this.denied('invalid-target');
        if (!context.sessionId || !this.authorizedContext(context))
            return this.denied('access-denied');
        const owner = context.scope.principalId;
        const generation = this.generations.get(owner);
        const ignored = () => this.ignored.get(this.activityKey(context))?.has(id);
        if (ignored())
            return { ok: true, value: undefined };
        const recalled = await this.loadRecall(context, query);
        if (!recalled.ok)
            return recalled;
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        if (!this.visibleRecall(context, recalled.value).some(({ l1 }) => l1.id === id && l1.updatedAt === updatedAt)) {
            return { ok: true, value: undefined };
        }
        try {
            const item = await this.store.readRecall(this.queryFor(context, ''), id, updatedAt);
            if (!this.authorizedContext(context))
                return this.denied('access-denied');
            if (!item || ignored() || isExpired(item, this.now()) || generation !== this.generations.get(owner)
                || !this.targetContext(context, item))
                return { ok: true, value: undefined };
            return { ok: true, value: toPublicMemoryItem(item) };
        }
        catch {
            this.invalidateIfCurrent(owner, generation);
            return this.denied('store-unavailable');
        }
    }
    async loadRecall(context, query) {
        if (!context.sessionId || !this.authorizedContext(context))
            return this.denied('access-denied');
        query = query.slice(0, MAX_MEMORY_QUERY_LENGTH);
        if (!query.trim())
            return { ok: true, value: [] };
        const key = this.recallKey(context, query);
        const cached = this.cachedRecall(context, key);
        if (cached !== undefined)
            return { ok: true, value: cached };
        const owner = context.scope.principalId;
        const generation = this.generations.get(owner);
        const request = this.queryFor(context, query);
        const excluded = this.ignored.get(this.activityKey(context));
        // The optional index receives the same user-approved corpus as before.
        // It can contribute ranking only for a verified current Worker revision.
        this.primeQuery(context, query);
        let indexed;
        try {
            const snapshot = this.cache.get(owner);
            const bridge = this.searchBridge?.();
            if (bridge && snapshot) {
                const { revision } = this.indexGeneration(snapshot);
                await this.waitIndexedSearch(context, query, revision);
                if (!this.authorizedContext(context))
                    return this.denied('access-denied');
                const matches = bridge.searchMemory(context.scope, revision, query, {
                    ...request, limit: MAX_MEMORY_INJECTION_ITEMS, exclude: excluded,
                });
                if (matches)
                    indexed = { revision, matches };
            }
        }
        catch { /* Lexical recall stays available if the optional index fails. */ }
        try {
            const matches = await this.store.recall({ ...request, excluded: [...(excluded ?? [])], indexed });
            if (!this.authorizedContext(context))
                return this.denied('access-denied');
            if (generation !== this.generations.get(owner) || excluded !== this.ignored.get(this.activityKey(context)))
                return this.denied('store-unavailable');
            const visible = this.visibleRecall(context, matches);
            this.recalls.delete(key);
            this.recalls.set(key, { owner, loadedAt: this.now(), matches: visible });
            while (this.recalls.size > MEMORY_RECALL_CACHE_LIMIT)
                this.recalls.delete(this.recalls.keys().next().value);
            return { ok: true, value: visible };
        }
        catch {
            this.invalidateIfCurrent(owner, generation);
            return this.denied('store-unavailable');
        }
    }
    recallKey(context, query) {
        const { principalId, deviceId, source } = context.scope;
        return createHash('sha256').update(JSON.stringify([principalId, source, deviceId, context.workspaceId, context.sessionId, query])).digest('hex');
    }
    visibleRecall(context, matches) {
        const excluded = this.ignored.get(this.activityKey(context));
        const now = this.now();
        return matches.filter(match => !excluded?.has(match.l0.id) && (match.expiresAt === undefined || match.expiresAt > now));
    }
    cachedRecall(context, key) {
        const entry = this.recalls.get(key);
        if (!entry || entry.owner !== context.scope.principalId)
            return undefined;
        this.recalls.delete(key);
        if (this.now() - entry.loadedAt > MEMORY_CACHE_TTL_MS)
            return undefined;
        const visible = this.visibleRecall(context, entry.matches);
        if (visible.length !== entry.matches.length)
            return undefined;
        this.recalls.set(key, entry);
        return visible;
    }
    clearRecall(owner) {
        for (const [key, entry] of this.recalls)
            if (entry.owner === owner)
                this.recalls.delete(key);
    }
    /** Read from the already-loaded owner cache; prompt providers never await I/O. */
    prepare(context, query, enabled) {
        if (!this.authorizedContext(context) || !context.sessionId)
            return '';
        const key = this.activityKey(context);
        const all = enabled ? this.searchCached(context, query) : [];
        const ranked = all?.filter(match => !this.ignored.get(key)?.has(match.item.id));
        const status = !enabled ? 'disabled' : !query.trim() ? 'empty-query' : ranked === undefined ? 'loading' : ranked.length ? 'ready' : 'no-match';
        let remaining = MAX_MEMORY_INJECTION_LENGTH;
        const matches = [];
        for (const match of ranked ?? []) {
            const length = renderMemoryItems([match]).length;
            const separator = matches.length ? 1 : 0;
            if (remaining - separator <= 4)
                break;
            matches.push({ id: match.item.id, updatedAt: match.item.updatedAt, reason: match.reason ?? 'content',
                score: match.score, reasons: match.reasons,
                truncated: length + separator > remaining || match.item.content.length + 2 > MAX_MEMORY_INJECTION_LENGTH });
            remaining -= length + separator;
            if (remaining <= 0)
                break;
        }
        this.recordActivity(context, status, matches);
        return renderMemoryItems(ranked ?? []);
    }
    recordActivity(context, status, matches) {
        const key = this.activityKey(context);
        this.activity.delete(key);
        this.activity.set(key, { context: cloneContext(context), status, preparedAt: this.now(), matches });
        while (this.activity.size > 64)
            this.activity.delete(this.activity.keys().next().value);
    }
    recentActivity(context, enabled) {
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        const entry = context.sessionId ? this.activity.get(this.activityKey(context)) : [...this.activity.values()].reverse().find(value => value.context.scope.principalId === context.scope.principalId && this.authorizedContext(value.context));
        const key = entry ? this.activityKey(entry.context) : this.activityKey(context);
        const base = { status: enabled ? entry?.status ?? 'none' : 'disabled', ignoredCount: this.ignored.get(key)?.size ?? 0, items: [], ...(entry ? { sessionId: entry.context.sessionId, preparedAt: entry.preparedAt } : {}) };
        if (!entry || !enabled || !this.authorizedContext(entry.context))
            return base;
        const snapshot = this.cache.get(context.scope.principalId);
        if (!snapshot || this.now() - (this.loadedAt.get(context.scope.principalId) ?? 0) > MEMORY_CACHE_TTL_MS) {
            void this.preload(entry.context);
            return { ...base, status: 'loading' };
        }
        for (const match of entry.matches) {
            const item = snapshot.items.find(item => item.id === match.id && item.updatedAt === match.updatedAt);
            if (item && !isExpired(item, this.now()) && this.targetContext(context, item) && !this.ignored.get(key)?.has(item.id)) {
                base.items.push({ item: toPublicMemoryItem(item), reason: match.reason, truncated: match.truncated, score: match.score, reasons: match.reasons });
            }
        }
        return base;
    }
    ignoreForSession(context, id) {
        if (!this.isLocalManager(context) || !context.sessionId)
            throw new MemoryAccessError();
        const key = this.activityKey(context);
        if (id === null)
            this.ignored.delete(key);
        else {
            if (!isSafeMemoryId(id) || !this.activity.get(key)?.matches.some(item => item.id === id))
                throw new MemoryNotFoundError();
            const ids = new Set(this.ignored.get(key));
            if (ids.size >= MAX_MEMORY_ITEMS)
                throw new MemoryValidationError('too many ignored items', 'capacity');
            ids.add(id);
            this.ignored.set(key, ids);
            while (this.ignored.size > 64)
                this.ignored.delete(this.ignored.keys().next().value);
        }
        this.clearRecall(context.scope.principalId);
    }
    activityKey(context) { return JSON.stringify([context.scope.principalId, context.sessionId]); }
    searchCached(context, query = '') {
        if (!this.authorizedContext(context))
            return undefined;
        if (query.trim() === '')
            return [];
        const snapshot = this.cache.get(context.scope.principalId);
        if (snapshot === undefined || this.now() - (this.loadedAt.get(context.scope.principalId) ?? 0) > MEMORY_CACHE_TTL_MS) {
            void this.preload(context);
            return undefined;
        }
        return this.rankSnapshot(snapshot, context, query);
    }
    async list(context) {
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        const snapshot = await this.loadPrincipal(context.scope.principalId);
        if (snapshot === undefined)
            return this.denied('store-unavailable');
        const now = this.now();
        const query = this.queryFor(context, '');
        const value = snapshot.items
            .filter(item => memoryScopeMatches(item, query) && !isExpired(item, now))
            .map(item => ({ ...item, tags: [...item.tags] }))
            .sort((a, b) => {
            const rank = (item) => item.scope === 'session' ? 3 : item.scope === 'workspace' ? 2 : 1;
            const rankDelta = rank(b) - rank(a);
            if (rankDelta !== 0)
                return rankDelta;
            if (a.pinned !== b.pinned)
                return a.pinned ? -1 : 1;
            if (a.updatedAt !== b.updatedAt)
                return b.updatedAt - a.updatedAt;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
        return {
            ok: true,
            value,
        };
    }
    async search(context, query) {
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        if (query.trim() === '')
            return { ok: true, value: [] };
        const snapshot = await this.loadPrincipal(context.scope.principalId);
        if (snapshot === undefined)
            return this.denied('store-unavailable');
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        this.primeIndex(context, snapshot);
        this.primeQuery(context, query);
        await this.preloadMemorySearch(context, query, snapshot);
        if (!this.authorizedContext(context))
            return this.denied('access-denied');
        const current = this.cache.get(context.scope.principalId);
        return current
            ? { ok: true, value: this.rankSnapshot(current, context, query) }
            : this.denied('store-unavailable');
    }
    async save(context, draft, source = 'explicit') {
        return this.saveMemory(context, draft, source);
    }
    async saveMemory(context, draft, source, turnReceipt, retainedId, canCommit) {
        const target = this.targetContext(context, draft);
        if (target === undefined)
            throw new MemoryAccessError('invalid-target');
        const now = this.now();
        const item = createMemoryItem(draftInput(target.scope.principalId, draft, source, now));
        this.invalidate(target.scope.principalId);
        const snapshot = await this.store.update(target.scope.principalId, (current, deletedIds) => {
            if (this.targetContext(context, draft) === undefined || canCommit?.() === false)
                throw new MemoryAccessError('invalid-target');
            if (deletedIds.has(item.id))
                throw new MemoryValidationError('memory changed; reload before saving', 'conflict');
            const index = current.items.findIndex(candidate => candidate.id === item.id);
            const existing = current.items[index];
            if (existing && this.targetContext(context, existing) === undefined)
                throw new MemoryAccessError();
            if (source === 'confirmed-suggestion' && draft.expectedUpdatedAt !== undefined && (!existing || !sameTarget(existing, item)))
                throw new MemoryAccessError('invalid-target');
            if (draft.expectedUpdatedAt !== undefined && existing?.updatedAt !== draft.expectedUpdatedAt)
                throw new MemoryValidationError('memory changed; reload before saving', 'conflict');
            const duplicate = current.items.find(candidate => candidate.id !== item.id && sameTarget(candidate, item) && normalizedContent(candidate.content) === normalizedContent(item.content));
            if (duplicate)
                throw new MemoryValidationError('memory already exists', 'duplicate');
            if (index < 0 && current.items.length >= MAX_MEMORY_ITEMS)
                throw new MemoryValidationError('memory capacity is full', 'capacity');
            const items = [...current.items];
            if (!existing)
                items.push(item);
            else {
                const preservesEvidence = source === 'explicit' && existing.content === item.content && sameTarget(existing, item);
                items[index] = { ...item, source: preservesEvidence ? existing.source : item.source,
                    createdAt: existing.createdAt, updatedAt: Math.max(now, existing.updatedAt + 1) };
            }
            return normalizeMemorySnapshot({ version: 1, items }, target.scope.principalId);
        }, {
            checkDeletedIds: [item.id],
            confirmTurn: turnReceipt,
            confirmTurnFor: turnReceipt === undefined ? undefined : item.id,
            pendingTurn: retainedId === undefined ? undefined : { id: retainedId, now },
            recordVersionOf: item.id,
        });
        this.publish(target.scope.principalId, snapshot);
        return snapshot.items.find(candidate => candidate.id === item.id) ?? item;
    }
    async remove(context, id, expectedUpdatedAt) {
        if (!isSafeMemoryId(id))
            throw new MemoryAccessError('invalid-target');
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        let removed = false;
        this.invalidate(context.scope.principalId);
        const next = await this.store.update(context.scope.principalId, current => {
            if (!this.authorizedContext(context))
                throw new MemoryAccessError();
            const live = current.items.find(candidate => candidate.id === id);
            if (live && this.targetContext(context, live) === undefined)
                throw new MemoryAccessError();
            if (expectedUpdatedAt !== undefined && live?.updatedAt !== expectedUpdatedAt)
                throw new MemoryValidationError('memory changed', 'conflict');
            if (!live)
                return null;
            removed = true;
            return { version: 1, items: current.items.filter(candidate => candidate.id !== id) };
        }, { recordDeletions: true });
        this.publish(context.scope.principalId, next);
        return removed;
    }
    async clear(context) {
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        if (!this.isLocalManager(context))
            throw new MemoryAccessError();
        this.invalidate(context.scope.principalId);
        const next = await this.store.update(context.scope.principalId, () => {
            if (!this.isLocalManager(context))
                throw new MemoryAccessError();
            return { version: 1, items: [] };
        }, { recordDeletions: true });
        this.publish(context.scope.principalId, next);
    }
    /** Management can inspect all authorized scopes; model retrieval always stays scoped. */
    async listManaged(context, refresh = false) {
        if (!this.isLocalManager(context))
            return this.denied('access-denied');
        if (refresh) {
            const owner = context.scope.principalId;
            await this.loading.get(owner);
            // Another reload may have started a fresh read while we waited.
            if (!this.loading.has(owner))
                this.invalidate(owner);
        }
        const snapshot = await this.loadPrincipal(context.scope.principalId);
        if (!snapshot)
            return this.denied('store-unavailable');
        return { ok: true, value: snapshot.items.filter(item => this.targetContext(context, item) !== undefined).map(item => ({ ...item, tags: [...item.tags] })) };
    }
    async clearSelected(context, entries) {
        if (!this.isLocalManager(context) || entries.length > MAX_MEMORY_ITEMS)
            throw new MemoryAccessError();
        this.invalidate(context.scope.principalId);
        const next = await this.store.update(context.scope.principalId, current => {
            for (const entry of entries) {
                const item = current.items.find(candidate => candidate.id === entry.id);
                if (!item || item.updatedAt !== entry.updatedAt)
                    throw new MemoryValidationError('memory changed', 'conflict');
                if (this.targetContext(context, item) === undefined)
                    throw new MemoryAccessError();
            }
            const ids = new Set(entries.map(entry => entry.id));
            return { version: 1, items: current.items.filter(item => !ids.has(item.id)) };
        }, { recordDeletions: true });
        this.publish(context.scope.principalId, next);
    }
    isLocalManager(context) {
        return this.authorizedContext(context) && context.scope.source === 'desktop' && context.scope.principalId === this.desktopScope()?.principalId;
    }
    requireLocalSettings(context) {
        if (!this.isLocalManager(context))
            throw new MemoryAccessError();
        if (context.sessionId !== undefined || context.workspaceId !== undefined)
            throw new MemoryAccessError('invalid-target');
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
        }
        finally {
            this.pendingGrowthReportConsentChanges--;
        }
    }
    async setReviewMode(context, mode, revision) {
        this.requireLocalSettings(context);
        if (!isMemoryReviewMode(mode) || !Number.isSafeInteger(revision) || revision < 0) {
            throw new MemoryValidationError('invalid memory review settings');
        }
        const stats = await this.changeGrowthReportConsent(() => this.store.setReviewMode(context.scope.principalId, mode, revision, this.now()));
        this.requireLocalSettings(context);
        return stats;
    }
    growthObservationSettingsContext() {
        try {
            const scope = this.userScope.currentScope();
            return scope?.source === 'desktop' && scope.principalId === this.desktopScope()?.principalId
                ? this.contextFor(scope) : undefined;
        }
        catch {
            return undefined;
        }
    }
    async readGrowthReport(principalId, window) {
        const context = this.growthObservationSettingsContext();
        if (!context || context.scope.principalId !== principalId || !isGrowthReportWindow(window)
            || this.pendingGrowthReportConsentChanges > 0)
            return undefined;
        const generation = this.growthReportConsentGeneration;
        const isCurrent = () => {
            if (this.growthReportConsentGeneration !== generation)
                return false;
            const live = this.growthObservationSettingsContext()?.scope;
            return live?.principalId === principalId && live.deviceId === context.scope.deviceId;
        };
        const { period, startAt, asOf } = window;
        try {
            const report = await this.store.readGrowthReport(context.scope.principalId, { period, startAt, asOf });
            return report !== undefined && isCurrent() ? { report, isCurrent } : undefined;
        }
        catch {
            if (isCurrent())
                throw new MemoryStoreError('growth report data is unavailable', 'io');
            return undefined;
        }
    }
    requireGrowthObservationSettings(context) {
        this.requireLocalSettings(context);
        if (this.growthObservationSettingsContext()?.scope.principalId !== context.scope.principalId)
            throw new MemoryAccessError();
    }
    rememberGrowthGrant(owner, state) {
        if (this.desktopScope()?.principalId !== owner)
            return;
        if (this.growthGrant?.owner === owner && this.growthGrant.revision > state.revision)
            return;
        this.growthGrant = { owner, mode: state.mode, revision: state.revision };
    }
    async preloadGrowthObservationGrant() {
        const owner = this.desktopScope()?.principalId;
        if (owner === undefined || this.growthGrant?.owner === owner)
            return;
        if (this.loadingGrowthGrant?.owner === owner)
            return this.loadingGrowthGrant.promise;
        const promise = this.store.growthObservationState(owner, this.now())
            .then(state => this.rememberGrowthGrant(owner, state), () => { });
        this.loadingGrowthGrant = { owner, promise };
        await promise;
        if (this.loadingGrowthGrant?.promise === promise)
            this.loadingGrowthGrant = undefined;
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
        if (!isMemoryReviewMode(mode) || !Number.isSafeInteger(revision) || revision < 0) {
            throw new MemoryValidationError('invalid conversation growth settings');
        }
        const owner = context.scope.principalId;
        this.pendingGrowthCaptureConsentChanges++;
        try {
            const state = await this.changeGrowthReportConsent(() => this.store.setGrowthObservationMode(owner, mode, revision, this.now()));
            this.rememberGrowthGrant(owner, state);
            this.requireGrowthObservationSettings(context);
            return state;
        }
        finally {
            this.pendingGrowthCaptureConsentChanges--;
        }
    }
    hasActiveGrowthObservationGrant() {
        return this.growthGrant?.mode === 'active';
    }
    growthCaptureOwner() {
        const owner = this.desktopScope()?.principalId;
        const grant = this.growthGrant;
        return this.pendingGrowthCaptureConsentChanges === 0 && grant?.mode === 'active' && grant.owner === owner ? owner : undefined;
    }
    isGrowthCaptureGrantCurrent(owner, revision) {
        return this.growthCaptureOwner() === owner && this.growthGrant?.revision === revision;
    }
    getGrowthObservationGrant(context) {
        const grant = this.growthGrant;
        if (grant?.mode !== 'active' || grant.owner !== context.scope.principalId || context.scope.source !== 'desktop'
            || context.sessionId === undefined || this.desktopScope()?.principalId !== grant.owner)
            return undefined;
        const live = this.contextForCurrentSession(context.sessionId);
        if (live?.scope.source !== 'desktop' || live.scope.principalId !== grant.owner || live.workspaceId !== context.workspaceId)
            return undefined;
        return { mode: grant.mode, revision: grant.revision };
    }
    async verifyGrowthObservationGrant(context, revision) {
        if (this.getGrowthObservationGrant(context)?.revision !== revision)
            return false;
        const owner = context.scope.principalId;
        const state = await this.store.growthObservationState(owner, this.now());
        this.rememberGrowthGrant(owner, state);
        return state.mode === 'active' && state.revision === revision && this.getGrowthObservationGrant(context)?.revision === revision;
    }
    async recordGrowthObservation(context, source, revision, isCurrent) {
        if (!isCurrent() || source.sessionId !== context.sessionId || source.workspaceId !== context.workspaceId
            || this.getGrowthObservationGrant(context)?.revision !== revision)
            return false;
        return this.store.recordGrowthObservation(context.scope.principalId, source, revision, this.now());
    }
    async admitGrowthCapture(context, reference, revision, isCurrent) {
        const owner = context.scope.principalId;
        const { source } = reference;
        if (!isCurrent() || context.scope.deviceId !== undefined || !this.isGrowthCaptureGrantCurrent(owner, revision)
            || source.sessionId !== context.sessionId || source.workspaceId !== context.workspaceId
            || this.getGrowthObservationGrant(context)?.revision !== revision)
            return false;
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
        if (typeof enabled !== 'boolean' || !Number.isSafeInteger(revision) || revision < 0) {
            throw new MemoryValidationError('invalid conversation memory review settings');
        }
        const state = await this.store.setGrowthMemoryReviewEnabled(context.scope.principalId, enabled, revision, this.now());
        this.requireGrowthObservationSettings(context);
        return state;
    }
    hasGrowthMemorySourceAccess(owner, source) {
        const scope = this.desktopScope();
        if (scope?.principalId !== owner)
            return false;
        const target = this.contextFor(scope, { sessionId: source.sessionId, workspaceId: source.workspaceId });
        return target !== undefined && target.workspaceId === source.workspaceId;
    }
    canReviewGrowthMemory(context) {
        return this.growthObservationSettingsContext()?.scope.principalId === context.scope.principalId && this.isLocalManager(context);
    }
    canReviewGrowthSource(context, source) {
        return this.canReviewGrowthMemory(context)
            && (context.sessionId === undefined || context.sessionId === source.sessionId)
            && (context.workspaceId === undefined || context.workspaceId === source.workspaceId)
            && this.hasGrowthMemorySourceAccess(context.scope.principalId, source);
    }
    async growthMemoryReferences(context) {
        if (!this.readGrowthMemoryRequest || !this.canReviewGrowthMemory(context))
            return [];
        const rows = await this.store.growthMemoryReviewCandidates(context.scope.principalId, this.now());
        return rows.filter(candidate => this.canReviewGrowthSource(context, candidate.source));
    }
    async materializeGrowthMemory(context, candidate) {
        const read = this.readGrowthMemoryRequest;
        if (!read || !this.canReviewGrowthSource(context, candidate.source))
            return undefined;
        const owner = context.scope.principalId;
        const isAllowed = async () => this.canReviewGrowthSource(context, candidate.source)
            && await this.store.isGrowthMemoryReviewCandidateCurrent(owner, candidate, this.now())
            && this.canReviewGrowthSource(context, candidate.source);
        const result = await read(candidate.source, isAllowed);
        if (result.kind !== 'ready' || result.contentDigest !== candidate.contentDigest || !await isAllowed())
            return undefined;
        const item = createMemoryItem(draftInput(owner, {
            id: candidate.id, scope: 'session', sessionId: candidate.source.sessionId, content: result.content,
        }, 'confirmed-suggestion', candidate.createdAt));
        return { item, key: candidate.key };
    }
    async findTurnSource(context, id, updatedAt) {
        return (await this.findMemoryEvidence(context, id, updatedAt)).source;
    }
    async findMemoryEvidence(context, id, updatedAt) {
        if (!this.isLocalManager(context))
            throw new MemoryAccessError();
        if (!isSafeMemoryId(id) || !Number.isSafeInteger(updatedAt) || updatedAt < 0)
            return {};
        const owner = context.scope.principalId;
        const mayView = (item) => {
            if (!this.isLocalManager(context))
                return false;
            if (context.sessionId !== undefined && context.sessionId !== item.sessionId)
                return false;
            const target = this.targetContext(context, item);
            return target !== undefined && (context.workspaceId === undefined || context.workspaceId === target.workspaceId);
        };
        let record = await this.store.readVersionEvidence(owner, id, updatedAt);
        if (!record || !mayView(record.item))
            return {};
        const candidate = record.source;
        let source;
        if (candidate && !isExpired(record.item, this.now())) {
            const key = JSON.stringify([candidate.sessionId, candidate.seq, candidate.time]);
            const verified = await this.validateRetainedTurn?.({ key, item: record.item });
            // A new revision or revoked scope must invalidate an in-flight source lookup.
            record = await this.store.readVersionEvidence(owner, id, updatedAt);
            if (!record || !mayView(record.item))
                return {};
            if (verified && !isExpired(record.item, this.now()) && record.source?.seq === candidate.seq
                && record.source.time === candidate.time && record.source.sessionId === candidate.sessionId)
                source = candidate;
        }
        return {
            ...(source === undefined ? {} : { source }),
            ...(record.replacesUpdatedAt === undefined ? {} : { replacesUpdatedAt: record.replacesUpdatedAt }),
        };
    }
    /** Host-only export of one authenticated desktop owner's selected scope. */
    async exportMemory(selection) {
        const selected = this.syncSelection(selection);
        let snapshot;
        try {
            snapshot = await this.store.load(selected.principalId);
        }
        catch {
            throw new MemoryAccessError('scope-unavailable');
        }
        this.syncSelection(selected);
        const now = this.now();
        const items = snapshot.items.filter(item => sameSyncTarget(item, selected) && !isExpired(item, now) && safeSyncRecord(item));
        return {
            version: 1,
            target: selected.scope === 'global' ? { scope: 'global' } : { scope: 'workspace', workspaceId: selected.workspaceId },
            items: items.map(toSyncRecord),
        };
    }
    /** Merge validated records into one scope without deleting local rows. */
    async importMemory(selection, payload) {
        const selected = this.syncSelection(selection);
        const incoming = parseSyncPayload(payload, selected);
        const result = { inserted: 0, updated: 0, skipped: 0 };
        if (incoming.length === 0)
            return result;
        const owner = selected.principalId;
        this.invalidate(owner);
        try {
            const snapshot = await this.store.update(owner, (current, deletedIds) => {
                this.syncSelection(selected);
                const byId = new Map(current.items.map(item => [item.id, item]));
                const byContent = new Map();
                for (const item of current.items) {
                    if (!sameSyncTarget(item, selected))
                        continue;
                    const key = normalizedContent(item.content);
                    byContent.set(key, (byContent.get(key) ?? 0) + 1);
                }
                const now = this.now();
                for (const item of incoming) {
                    const existing = byId.get(item.id);
                    const content = normalizedContent(item.content);
                    const previous = existing ? normalizedContent(existing.content) : undefined;
                    if (deletedIds.has(item.id) || isExpired(item, now) || (existing && (!sameSyncTarget(existing, selected) || existing.updatedAt >= item.updatedAt))
                        || (!existing && byId.size >= MAX_MEMORY_ITEMS) || (previous !== content && byContent.has(content))) {
                        result.skipped++;
                        continue;
                    }
                    byId.set(item.id, item);
                    if (previous !== content) {
                        if (previous !== undefined) {
                            const remaining = (byContent.get(previous) ?? 1) - 1;
                            if (remaining === 0)
                                byContent.delete(previous);
                            else
                                byContent.set(previous, remaining);
                        }
                        byContent.set(content, 1);
                    }
                    if (existing)
                        result.updated++;
                    else
                        result.inserted++;
                }
                return result.inserted || result.updated ? { version: 1, items: [...byId.values()] } : null;
            }, { checkDeletedIds: incoming.map(item => item.id) });
            this.publish(owner, snapshot);
            return result;
        }
        catch (error) {
            if (error instanceof MemoryAccessError)
                throw error;
            throw new MemoryAccessError('scope-unavailable');
        }
    }
    syncSelection(selection) {
        const live = this.currentScope();
        if (!selection || !live || live.source !== 'desktop' || live.principalId !== selection.principalId
            || live.principalId !== this.desktopScope()?.principalId)
            throw new MemoryAccessError();
        if (selection.scope === 'global' && !('workspaceId' in selection) && this.contextFor(live)) {
            return { principalId: live.principalId, scope: 'global' };
        }
        if (selection.scope === 'workspace' && isSafeMemoryId(selection.workspaceId)
            && this.contextFor(live, { workspaceId: selection.workspaceId })) {
            return { principalId: live.principalId, scope: 'workspace', workspaceId: selection.workspaceId };
        }
        throw new MemoryAccessError();
    }
    suggest(context, draft) {
        return this.addSuggestion(context, draft);
    }
    /** Only the Host supplies turn evidence after observing a direct user message. */
    async suggestFromTurn(context, content, evidence, canPublish, checkpointSource) {
        const sessionId = context.sessionId;
        if (sessionId === undefined || !Number.isSafeInteger(evidence.seq) || evidence.seq < 0
            || !Number.isSafeInteger(evidence.time) || evidence.time < 0
            || !canPublish() || !this.authorizedContext(context))
            return undefined;
        const key = JSON.stringify([sessionId, evidence.seq, evidence.time]);
        if (await this.store.hasReviewedTurn(context.scope.principalId, key))
            return undefined;
        const retention = await this.store.readTurnRetention(context.scope.principalId);
        if (!canPublish() || !this.authorizedContext(context))
            return undefined;
        const draft = { scope: 'session', sessionId, content };
        if (!retention.enabled)
            return this.addSuggestion(context, draft, key);
        if (checkpointSource !== undefined) {
            if (!await checkpointSource() || !canPublish() || !this.authorizedContext(context))
                return undefined;
        }
        const now = this.now();
        const item = createMemoryItem(draftInput(context.scope.principalId, draft, 'confirmed-suggestion', now));
        const retained = await this.store.retainTurnCandidate(context.scope.principalId, item, key, retention.revision, now);
        if (!retained)
            return undefined;
        if (!canPublish() || !this.authorizedContext(context)) {
            if (retained.item.id === item.id)
                await this.store.discardTurnCandidate(context.scope.principalId, item.id);
            return undefined;
        }
        return this.publicSuggestion(retained.item);
    }
    addSuggestion(context, draft, turnReceipt) {
        const target = this.targetContext(context, draft);
        if (target === undefined)
            throw new MemoryAccessError('invalid-target');
        const current = this.pending.get(target.scope.principalId) ?? new Map();
        const repeated = [...current.values()].find(item => sameTarget(item, draft) && normalizedContent(item.content) === normalizedContent(draft.content));
        if (repeated)
            return this.publicSuggestion(repeated);
        if (current.size >= MAX_PENDING_MEMORY_SUGGESTIONS)
            throw new MemoryValidationError('too many pending suggestions', 'capacity');
        const item = createMemoryItem(draftInput(target.scope.principalId, { ...draft, id: undefined }, 'confirmed-suggestion', this.now()));
        current.set(item.id, turnReceipt === undefined ? item : { ...item, turnReceipt });
        this.pending.set(target.scope.principalId, current);
        return this.publicSuggestion(item);
    }
    publicSuggestion(item) {
        return { id: item.id, item: toPublicMemoryItem(item), createdAt: item.createdAt };
    }
    listPending(context) {
        if (!this.authorizedContext(context))
            return [];
        return [...(this.pending.get(context.scope.principalId)?.values() ?? [])]
            .filter(item => this.targetContext(context, item) !== undefined)
            .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
            .map(item => this.publicSuggestion(item));
    }
    async listReviewableSuggestions(context, includeGrowth = false) {
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        const queue = await this.store.readTurnQueue(context.scope.principalId, this.now());
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        const growth = [];
        const growthKeys = new Set();
        if (includeGrowth) {
            const materialized = [];
            for (const reference of await this.growthMemoryReferences(context)) {
                const candidate = await this.materializeGrowthMemory(context, reference);
                if (candidate)
                    materialized.push({ reference, candidate });
            }
            if (materialized.length > 0) {
                // A later source read can outlive a dismissal, confirmation or grant change.
                const current = new Map((await this.growthMemoryReferences(context)).map(reference => [reference.id, reference]));
                for (const { reference, candidate } of materialized) {
                    const latest = current.get(reference.id);
                    if (!latest || !sameGrowthMemoryReviewCandidate(latest, reference) || !this.canReviewGrowthSource(context, latest.source))
                        continue;
                    growth.push(this.publicSuggestion(candidate.item));
                    growthKeys.add(candidate.key);
                }
            }
        }
        if (!this.authorizedContext(context))
            throw new MemoryAccessError();
        const retained = queue.candidates.filter(candidate => this.targetContext(context, candidate.item) !== undefined)
            .map(candidate => this.publicSuggestion(candidate.item));
        const pending = this.pending.get(context.scope.principalId);
        const ephemeral = this.listPending(context).filter(({ id }) => !growthKeys.has(pending?.get(id)?.turnReceipt ?? ''));
        return {
            retainTurnSuggestions: queue.enabled,
            items: [...ephemeral, ...retained, ...growth].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)),
        };
    }
    async setTurnRetention(context, enabled) {
        this.requireLocalSettings(context);
        return this.store.setTurnRetention(context.scope.principalId, enabled);
    }
    async retainedSuggestion(context, id) {
        if (!this.authorizedContext(context))
            return undefined;
        const queue = await this.store.readTurnQueue(context.scope.principalId, this.now());
        const candidate = queue.candidates.find(entry => entry.item.id === id);
        return candidate && this.targetContext(context, candidate.item) !== undefined ? candidate : undefined;
    }
    async confirm(context, id, replacement, includeGrowth = false) {
        if (!isSafeMemoryId(id))
            throw new MemoryNotFoundError();
        // Check the live owner/device/workspace scope before consulting the
        // process-local pending map. A suggestion id is not an authorization
        // token, and confirmation must not become an existence oracle after a
        // device revoke or scope transition.
        if (!this.authorizedContext(context))
            throw new MemoryAccessError('access-denied');
        const ephemeral = this.pendingDecision(context.scope.principalId, id);
        const retained = ephemeral ? undefined : await this.retainedSuggestion(context, id);
        const reference = !ephemeral && !retained && includeGrowth
            ? (await this.growthMemoryReferences(context)).find(candidate => candidate.id === id) : undefined;
        const growth = reference ? await this.materializeGrowthMemory(context, reference) : undefined;
        const queueItem = retained ?? growth;
        const pending = ephemeral ?? queueItem?.item;
        if (pending === undefined)
            throw new MemoryNotFoundError();
        this.confirming.add(pending);
        try {
            if (retained && (!await this.validateRetainedTurn?.(retained) || !this.authorizedContext(context)))
                throw new MemoryNotFoundError();
            const saved = await this.saveMemory(context, {
                id: replacement?.id ?? pending.id,
                ...(replacement ? { expectedUpdatedAt: replacement.updatedAt } : {}),
                scope: pending.scope,
                ...(pending.workspaceId === undefined ? {} : { workspaceId: pending.workspaceId }),
                ...(pending.sessionId === undefined ? {} : { sessionId: pending.sessionId }),
                content: pending.content,
                tags: pending.tags,
                pinned: pending.pinned,
                ...(pending.expiresAt === undefined ? {} : { expiresAt: pending.expiresAt }),
            }, 'confirmed-suggestion', queueItem?.key ?? ephemeral?.turnReceipt, queueItem?.item.id, reference ? () => this.canReviewGrowthSource(context, reference.source) : undefined);
            this.pending.get(context.scope.principalId)?.delete(id);
            return saved;
        }
        finally {
            this.confirming.delete(pending);
        }
    }
    cancel(context, id) {
        if (!isSafeMemoryId(id) || !this.authorizedContext(context))
            return false;
        const owner = context.scope.principalId;
        return this.pendingDecision(owner, id) !== undefined && this.pending.get(owner).delete(id);
    }
    async cancelReviewableSuggestion(context, id, includeGrowth = false) {
        if (!isSafeMemoryId(id) || !this.authorizedContext(context))
            return false;
        const owner = context.scope.principalId;
        const ephemeral = this.pendingDecision(owner, id);
        if (ephemeral) {
            if (includeGrowth && ephemeral.turnReceipt && this.canReviewGrowthMemory(context)) {
                const target = this.targetContext(context, ephemeral);
                if (target && (context.sessionId === undefined || target.sessionId === context.sessionId)
                    && (context.workspaceId === undefined || target.workspaceId === context.workspaceId)) {
                    await this.store.dismissGrowthMemoryReviewSource(owner, ephemeral.turnReceipt, this.now());
                }
            }
            return this.cancel(context, id);
        }
        const retained = await this.retainedSuggestion(context, id);
        if (retained && this.authorizedContext(context))
            return this.store.dismissTurnCandidate(owner, id, retained.key, this.now());
        if (!includeGrowth)
            return false;
        const reference = (await this.growthMemoryReferences(context)).find(candidate => candidate.id === id);
        return reference !== undefined && this.canReviewGrowthSource(context, reference.source)
            && this.store.dismissGrowthMemoryReviewCandidate(owner, reference, this.now());
    }
    pendingDecision(owner, id) {
        const item = this.pending.get(owner)?.get(id);
        if (item && this.confirming.has(item))
            throw new MemoryValidationError('memory suggestion confirmation in progress', 'conflict');
        return item;
    }
    toPublic(items) {
        return items.map(toPublicMemoryItem);
    }
    queryFor(context, query) {
        return {
            principalId: context.scope.principalId,
            ...(context.workspaceId === undefined ? {} : { workspaceId: context.workspaceId }),
            ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
            query,
            now: this.now(),
        };
    }
    targetContext(context, draft) {
        if (!isMemoryScope(draft.scope))
            return undefined;
        if (draft.scope === 'global' && (draft.workspaceId !== undefined || draft.sessionId !== undefined))
            return undefined;
        if (draft.scope === 'workspace' && (safeId(draft.workspaceId) === undefined || draft.sessionId !== undefined))
            return undefined;
        if (draft.scope === 'session' && (safeId(draft.sessionId) === undefined || draft.workspaceId !== undefined))
            return undefined;
        return this.contextFor(context.scope, {
            ...(draft.scope === 'workspace' ? { workspaceId: draft.workspaceId } : {}),
            ...(draft.scope === 'session' ? { sessionId: draft.sessionId } : {}),
        });
    }
    authorizedContext(context) {
        try {
            if (this.userScope.availabilityState() !== 'ready') {
                this.report('scope-unavailable');
                return false;
            }
            const resolved = this.contextFor(context.scope, {
                ...(context.workspaceId === undefined ? {} : { workspaceId: context.workspaceId }),
                ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
            });
            return resolved !== undefined;
        }
        catch {
            this.report('scope-unavailable');
            return false;
        }
    }
    sessionOwnership(sessionId) {
        return this.userScope.snapshot().sessions.find(item => item.sessionId === sessionId);
    }
    allowed(scope, resource) {
        try {
            return this.userScope.canAccess(scope, resource).allowed;
        }
        catch {
            return false;
        }
    }
    async loadPrincipal(principalId) {
        const cached = this.cache.get(principalId);
        if (cached !== undefined && this.now() - (this.loadedAt.get(principalId) ?? 0) <= MEMORY_CACHE_TTL_MS)
            return cached;
        const active = this.loading.get(principalId);
        if (active !== undefined)
            return active;
        const generation = this.generations.get(principalId);
        const request = this.store.load(principalId).then(snapshot => {
            if (this.generations.get(principalId) !== generation)
                return this.cache.get(principalId);
            // A newer disk snapshot supersedes both matching and empty recall results.
            // Recall can run before the first full snapshot has been loaded.
            const changed = cached
                ? this.indexGeneration(cached).revision !== this.indexGeneration(snapshot).revision
                : [...this.recalls.values()].some(entry => entry.owner === principalId);
            if (changed)
                this.invalidate(principalId);
            this.cacheSnapshot(principalId, snapshot);
            return snapshot;
        }).catch(() => {
            this.invalidateIfCurrent(principalId, generation);
            this.report('store-unavailable');
            return undefined;
        }).finally(() => { this.loading.delete(principalId); });
        this.loading.set(principalId, request);
        return request;
    }
    invalidate(principalId) {
        this.generations.set(principalId, (this.generations.get(principalId) ?? 0) + 1);
        this.cache.delete(principalId);
        this.clearRecall(principalId);
    }
    invalidateIfCurrent(principalId, generation) {
        if (this.generations.get(principalId) === generation)
            this.invalidate(principalId);
    }
    cacheSnapshot(principalId, snapshot) {
        this.cache.set(principalId, snapshot);
        this.loadedAt.set(principalId, this.now());
        if (!this.activity.size && !this.ignored.size)
            return;
        const live = new Set(snapshot.items.map(item => item.id));
        for (const entry of this.activity.values()) {
            if (entry.context.scope.principalId !== principalId)
                continue;
            entry.matches = entry.matches.filter(match => live.has(match.id));
        }
        // Ignore lists can outlive their activity entries. Replace changed sets
        // so pending recall reads also detect the new exclusions.
        for (const [key, ids] of this.ignored) {
            if (JSON.parse(key)[0] !== principalId)
                continue;
            const remaining = [...ids].filter(id => live.has(id));
            if (remaining.length === ids.size)
                continue;
            if (remaining.length)
                this.ignored.set(key, new Set(remaining));
            else
                this.ignored.delete(key);
        }
    }
    publish(principalId, snapshot) {
        this.generations.set(principalId, (this.generations.get(principalId) ?? 0) + 1);
        this.cacheSnapshot(principalId, snapshot);
        this.clearRecall(principalId);
        const scope = this.currentScope();
        if (scope?.principalId === principalId)
            this.primeIndex({ scope }, snapshot);
    }
    denied(code) {
        this.report(code);
        return { ok: false, warning: { code } };
    }
    report(code) {
        try {
            this.warningSink?.({ code });
        }
        catch { /* diagnostics never affect the request */ }
    }
}
function normalizedContent(value) { return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase(); }
function sameTarget(a, b) {
    return a.scope === b.scope && a.workspaceId === b.workspaceId && a.sessionId === b.sessionId;
}
