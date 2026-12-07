import { MAX_MEMORY_ITEMS, isSafeMemoryId } from "./schema.js";
export function describeMemoryVersionChange(id, current, next) {
    const previous = current.items.find(item => item.id === id);
    const updated = next.items.find(item => item.id === id);
    if (!previous || !updated || updated.updatedAt <= previous.updatedAt)
        return undefined;
    const replacesContent = previous.content !== updated.content;
    return {
        id,
        before: previous.updatedAt,
        after: updated.updatedAt,
        replacesContent,
        keepsTurnSource: !replacesContent && previous.scope === 'session' && updated.scope === 'session'
            && previous.sessionId === updated.sessionId && previous.workspaceId === updated.workspaceId
            && previous.source === 'confirmed-suggestion' && updated.source === 'confirmed-suggestion',
    };
}
/** Legacy files can carry private links alongside the v1 snapshot without changing exports. */
export function readLegacyMemoryReplacements(value, snapshot) {
    if (value === null || typeof value !== 'object')
        return [];
    const rows = value.versionReplacements;
    if (!Array.isArray(rows))
        return [];
    const live = new Map(snapshot.items.map(item => [item.id, item.updatedAt]));
    const links = new Map();
    for (const candidate of rows.slice(0, MAX_MEMORY_ITEMS)) {
        if (candidate === null || typeof candidate !== 'object')
            continue;
        const { id, updatedAt, replacesUpdatedAt } = candidate;
        if (isSafeMemoryId(id) && typeof updatedAt === 'number' && updatedAt === live.get(id)
            && typeof replacesUpdatedAt === 'number' && Number.isSafeInteger(replacesUpdatedAt)
            && replacesUpdatedAt >= 0 && replacesUpdatedAt < updatedAt) {
            links.set(id, { id, updatedAt, replacesUpdatedAt });
        }
    }
    return [...links.values()];
}
export function updateLegacyMemoryReplacements(previous, next, change) {
    const live = new Map(next.items.map(item => [item.id, item.updatedAt]));
    const links = previous.filter(link => live.get(link.id) === link.updatedAt);
    if (change) {
        const replacesUpdatedAt = change.replacesContent ? change.before
            : previous.find(link => link.id === change.id && link.updatedAt === change.before)?.replacesUpdatedAt;
        if (replacesUpdatedAt !== undefined)
            links.push({ id: change.id, updatedAt: change.after, replacesUpdatedAt });
    }
    return links;
}
