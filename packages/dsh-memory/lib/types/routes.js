import { writeJson } from "./host/private-json-response.js";
import { isLoopbackRequest } from "./loopback-request.js";
import { MemoryAccessError, MemoryNotFoundError, } from "./core/service.js";
import { MemoryValidationError, isMemoryScope, isSafeMemoryId, toPublicMemoryItem, } from "./core/schema.js";
import { MemoryStoreError } from "./store.js";
import { isMemoryReviewMode } from "./core/review-stats.js";
export const MEMORY_API_PREFIX = '/api/dsh-memory';
export const MEMORY_ITEMS_PATH = MEMORY_API_PREFIX + '/items';
export const MEMORY_PENDING_PATH = MEMORY_API_PREFIX + '/pending';
export const MEMORY_TURN_EVIDENCE_PATH = MEMORY_API_PREFIX + '/turn-evidence';
const MEMORY_REVIEW_PATH = MEMORY_API_PREFIX + '/review-stats';
const GROWTH_OBSERVATION_PATH = MEMORY_API_PREFIX + '/growth-observations';
const GROWTH_MEMORY_REVIEW_PATH = MEMORY_API_PREFIX + '/growth-memory-review';
const MAX_BODY_BYTES = 256 * 1024;
export { isLoopbackRequest as isTrustedMemoryRequest };
async function readBody(request, byteLimit = MAX_BODY_BYTES) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += part.length;
        if (size > byteLimit)
            return undefined;
        chunks.push(part);
    }
    try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return typeof value === 'object' && value !== null && !Array.isArray(value)
            ? value
            : undefined;
    }
    catch {
        return undefined;
    }
}
function genericErrorCode(error) {
    if (error instanceof MemoryValidationError)
        return error.code;
    if (error instanceof MemoryAccessError)
        return error.code;
    if (error instanceof MemoryNotFoundError)
        return 'not-found';
    if (error instanceof MemoryStoreError)
        return 'store-unavailable';
    return 'request-failed';
}
function localContext(service, url) {
    const scope = service.desktopScope();
    if (scope === undefined)
        return undefined;
    const workspaceId = url.searchParams.get('workspaceId') ?? undefined;
    const sessionId = url.searchParams.get('sessionId') ?? undefined;
    return service.contextFor(scope, {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(sessionId === undefined ? {} : { sessionId }),
    });
}
function draftFromBody(body) {
    const scope = body.scope;
    const content = body.content;
    if (!isMemoryScope(scope) || typeof content !== 'string')
        return undefined;
    const tags = body.tags;
    if (tags !== undefined && (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string')))
        return undefined;
    const pinned = body.pinned;
    if (pinned !== undefined && typeof pinned !== 'boolean')
        return undefined;
    const expiresAt = body.expiresAt;
    if (expiresAt !== undefined && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)))
        return undefined;
    const expectedUpdatedAt = body.expectedUpdatedAt;
    if (expectedUpdatedAt !== undefined && (typeof expectedUpdatedAt !== 'number' || !Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0))
        return undefined;
    const id = body.id;
    if (id !== undefined && typeof id !== 'string')
        return undefined;
    const workspaceId = body.workspaceId;
    if (workspaceId !== undefined && typeof workspaceId !== 'string')
        return undefined;
    const sessionId = body.sessionId;
    if (sessionId !== undefined && typeof sessionId !== 'string')
        return undefined;
    return {
        ...(id === undefined ? {} : { id }),
        scope,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(sessionId === undefined ? {} : { sessionId }),
        content,
        ...(tags === undefined ? {} : { tags }),
        ...(pinned === undefined ? {} : { pinned }),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
    };
}
function growthSettingsRoute(service, section) {
    const path = section === 'growth' ? GROWTH_OBSERVATION_PATH : GROWTH_MEMORY_REVIEW_PATH;
    return {
        kind: 'exact', path,
        async handler(request, response, peer) {
            if (peer?.principal.kind !== 'owner' || !isLoopbackRequest(request)) {
                return writeJson(response, 403, { ok: false, code: 'forbidden' });
            }
            const context = service.growthObservationSettingsContext();
            if (context === undefined)
                return writeJson(response, 403, { ok: false, code: 'forbidden' });
            if (new URL(request.url ?? '/', 'http://127.0.0.1').search !== '') {
                return writeJson(response, 400, { ok: false, code: 'invalid-target' });
            }
            const read = () => section === 'growth' ? service.readGrowthObservationState(context) : service.readGrowthMemoryReviewState(context);
            try {
                if (request.method === 'GET') {
                    return writeJson(response, 200, { ok: true, [section]: await read() });
                }
                if (request.method !== 'POST')
                    return writeJson(response, 405, { ok: false, code: 'method-not-allowed' });
                const body = await readBody(request, 4096);
                const { mode, enabled, revision } = body ?? {};
                if (!body || Object.keys(body).length !== 2 || typeof revision !== 'number'
                    || !Number.isSafeInteger(revision) || revision < 0) {
                    return writeJson(response, 400, { ok: false, code: 'invalid' });
                }
                try {
                    if (section === 'growth' && isMemoryReviewMode(mode)) {
                        return writeJson(response, 200, { ok: true, growth: await service.setGrowthObservationMode(context, mode, revision) });
                    }
                    if (section === 'review' && typeof enabled === 'boolean') {
                        return writeJson(response, 200, { ok: true, review: await service.setGrowthMemoryReviewEnabled(context, enabled, revision) });
                    }
                    return writeJson(response, 400, { ok: false, code: 'invalid' });
                }
                catch (error) {
                    if (!(error instanceof MemoryValidationError) || error.code !== 'conflict')
                        throw error;
                    return writeJson(response, 409, { ok: false, code: 'conflict', [section]: await read() });
                }
            }
            catch (error) {
                return writeJson(response, error instanceof MemoryAccessError ? 403 : 503, { ok: false, code: genericErrorCode(error) });
            }
        },
    };
}
export function makeMemoryRoutes(options) {
    const { service } = options;
    const handler = async (request, response, peer) => {
        if (peer?.principal.kind !== 'owner' || !isLoopbackRequest(request)) {
            writeJson(response, 403, { ok: false, code: 'forbidden' });
            return;
        }
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const pathname = url.pathname;
        const includeGrowth = peer?.principal.kind === 'owner';
        const context = localContext(service, url);
        if (context === undefined) {
            writeJson(response, 503, { ok: false, code: 'scope-unavailable' });
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_ITEMS_PATH) {
            const query = url.searchParams.get('q') ?? '';
            const result = url.searchParams.get('view') === 'manage'
                ? await service.listManaged(context, url.searchParams.get('refresh') === '1')
                : query.trim() === ''
                    ? await service.list(context)
                    : await service.search(context, query);
            if (!result.ok) {
                writeJson(response, 503, { ok: false, code: result.warning.code });
                return;
            }
            const items = result.value.map(value => 'item' in value ? value.item : value);
            writeJson(response, 200, { ok: true, items: items.map(toPublicMemoryItem) });
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_PENDING_PATH) {
            try {
                const [pending, review] = await Promise.all([
                    service.listReviewableSuggestions(context, includeGrowth),
                    context.sessionId === undefined && context.workspaceId === undefined ? service.readReviewStats(context) : undefined,
                ]);
                writeJson(response, 200, { ok: true, ...pending, ...(review === undefined ? {} : { review }) });
            }
            catch (error) {
                writeJson(response, 503, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_REVIEW_PATH) {
            try {
                writeJson(response, 200, { ok: true, review: await service.readReviewStats(context) });
            }
            catch (error) {
                writeJson(response, 503, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_API_PREFIX + '/source') {
            const id = url.searchParams.get('id');
            const version = url.searchParams.get('updatedAt');
            if (!isSafeMemoryId(id) || version === null || !/^\d+$/u.test(version) || !Number.isSafeInteger(Number(version))) {
                writeJson(response, 400, { ok: false, code: 'invalid-target' });
                return;
            }
            try {
                const { source, replacesUpdatedAt } = await service.findMemoryEvidence(context, id, Number(version));
                writeJson(response, 200, { ok: true, source: source ?? null,
                    ...(replacesUpdatedAt === undefined ? {} : { replacesUpdatedAt }) });
            }
            catch (error) {
                writeJson(response, 503, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_API_PREFIX + '/activity') {
            try {
                writeJson(response, 200, { ok: true, activity: service.recentActivity(context, options.enabled?.() ?? false) });
            }
            catch (error) {
                writeJson(response, 403, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (request.method === 'GET' && pathname === MEMORY_TURN_EVIDENCE_PATH) {
            const sessionId = url.searchParams.get('sessionId')?.trim();
            if (!sessionId || sessionId.length > 160) {
                writeJson(response, 400, { ok: false, code: 'invalid-target' });
                return;
            }
            writeJson(response, 200, { ok: true, turns: options.getTurnEvidence?.(sessionId) ?? {} });
            return;
        }
        if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, code: 'method-not-allowed' });
            return;
        }
        const body = await readBody(request);
        if (body === undefined) {
            writeJson(response, 400, { ok: false, code: 'invalid-json' });
            return;
        }
        if (pathname === MEMORY_API_PREFIX + '/activity') {
            try {
                if (body.operation !== 'ignore' || (body.id !== null && typeof body.id !== 'string'))
                    throw new MemoryAccessError('invalid-target');
                service.ignoreForSession(context, body.id);
                writeJson(response, 200, { ok: true });
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (pathname === MEMORY_REVIEW_PATH) {
            try {
                if (!isMemoryReviewMode(body.mode) || typeof body.revision !== 'number')
                    throw new MemoryValidationError('invalid memory review settings');
                const review = await service.setReviewMode(context, body.mode, body.revision);
                writeJson(response, 200, { ok: true, review });
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (pathname === MEMORY_ITEMS_PATH) {
            const operation = body.operation;
            try {
                if (operation === 'save') {
                    const draft = draftFromBody(body);
                    if (draft === undefined) {
                        writeJson(response, 400, { ok: false, code: 'invalid' });
                        return;
                    }
                    const item = await service.save(context, draft);
                    writeJson(response, 200, { ok: true, item: toPublicMemoryItem(item) });
                    return;
                }
                if (operation === 'remove') {
                    if (typeof body.id !== 'string') {
                        writeJson(response, 400, { ok: false, code: 'invalid' });
                        return;
                    }
                    if (body.expectedUpdatedAt !== undefined && (typeof body.expectedUpdatedAt !== 'number' || !Number.isSafeInteger(body.expectedUpdatedAt)))
                        throw new MemoryValidationError('invalid revision');
                    writeJson(response, 200, { ok: true, removed: await service.remove(context, body.id, body.expectedUpdatedAt) });
                    return;
                }
                if (operation === 'clear') {
                    if (body.entries !== undefined) {
                        if (!Array.isArray(body.entries) || body.entries.some(entry => !entry || typeof entry.id !== 'string' || !Number.isSafeInteger(entry.updatedAt)))
                            throw new MemoryValidationError('invalid selection');
                        await service.clearSelected(context, body.entries);
                    }
                    else
                        await service.clear(context);
                    writeJson(response, 200, { ok: true });
                    return;
                }
                writeJson(response, 400, { ok: false, code: 'invalid-operation' });
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (pathname === MEMORY_PENDING_PATH && body.operation === 'retain-turn-suggestions') {
            try {
                if (typeof body.enabled !== 'boolean')
                    throw new MemoryValidationError('invalid turn retention');
                const retention = await service.setTurnRetention(context, body.enabled);
                writeJson(response, 200, { ok: true, retainTurnSuggestions: retention.enabled });
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        if (pathname === MEMORY_PENDING_PATH && body.operation === 'suggest-turn') {
            try {
                if (!context.sessionId || !options.suggestTurn)
                    throw new MemoryAccessError('invalid-target');
                writeJson(response, 200, { ok: true, suggested: await options.suggestTurn(context) });
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
            }
            return;
        }
        const pendingPrefix = MEMORY_PENDING_PATH + '/';
        if (pathname.startsWith(pendingPrefix)) {
            let id;
            try {
                id = decodeURIComponent(pathname.slice(pendingPrefix.length));
            }
            catch {
                writeJson(response, 400, { ok: false, code: 'invalid-target' });
                return;
            }
            try {
                if (body.operation === 'confirm') {
                    if (body.replaceId !== undefined && (typeof body.replaceId !== 'string' || typeof body.expectedUpdatedAt !== 'number' || !Number.isSafeInteger(body.expectedUpdatedAt)))
                        throw new MemoryValidationError('invalid replacement');
                    const replacement = typeof body.replaceId === 'string' ? { id: body.replaceId, updatedAt: body.expectedUpdatedAt } : undefined;
                    const item = await service.confirm(context, id, replacement, includeGrowth);
                    writeJson(response, 200, { ok: true, item: toPublicMemoryItem(item) });
                    return;
                }
                if (body.operation === 'cancel') {
                    writeJson(response, 200, { ok: true, cancelled: await service.cancelReviewableSuggestion(context, id, includeGrowth) });
                    return;
                }
            }
            catch (error) {
                writeJson(response, 400, { ok: false, code: genericErrorCode(error) });
                return;
            }
            writeJson(response, 400, { ok: false, code: 'invalid-operation' });
            return;
        }
        writeJson(response, 404, { ok: false, code: 'not-found' });
    };
    return [growthSettingsRoute(service, 'growth'), growthSettingsRoute(service, 'review'), { kind: 'prefix', path: MEMORY_API_PREFIX, handler }];
}
