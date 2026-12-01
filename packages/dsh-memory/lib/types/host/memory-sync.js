import { assertMemoryItem, containsSensitiveMemoryContent, MAX_MEMORY_ITEMS, MemoryValidationError } from "../core/schema.js";
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function sameSyncTarget(item, target) {
    return item.scope === target.scope && item.workspaceId === ('workspaceId' in target ? target.workspaceId : undefined);
}
export function toSyncRecord({ id, content, tags, pinned, source, createdAt, updatedAt, expiresAt }) {
    return { id, content, tags: [...tags], pinned, source, createdAt, updatedAt, ...(expiresAt === undefined ? {} : { expiresAt }) };
}
export function safeSyncRecord(item) {
    return !containsSensitiveMemoryContent(item.content) && !containsSensitiveMemoryContent([item.id, ...item.tags].join(' '));
}
export function parseSyncPayload(payload, selection) {
    const invalid = () => new MemoryValidationError('memory sync payload is invalid');
    if (!record(payload) || Object.keys(payload).some(key => !['version', 'target', 'items'].includes(key)) || payload.version !== 1
        || !record(payload.target) || Object.keys(payload.target).some(key => !['scope', 'workspaceId'].includes(key))
        || !sameSyncTarget(payload.target, selection)
        || !Array.isArray(payload.items) || payload.items.length > MAX_MEMORY_ITEMS)
        throw invalid();
    const ids = new Set();
    return payload.items.map(input => {
        if (!record(input) || Object.keys(input).some(key => !['id', 'content', 'tags', 'pinned', 'source', 'createdAt', 'updatedAt', 'expiresAt'].includes(key)))
            throw invalid();
        const item = { ...input, ...selection };
        assertMemoryItem(item, selection.principalId);
        if (!safeSyncRecord(item) || ids.has(item.id))
            throw invalid();
        ids.add(item.id);
        return item;
    });
}
