import { createHash } from 'node:crypto';
export function memoryIndexGeneration(snapshot) {
    const docs = snapshot.items.map(({ id, scope, workspaceId, sessionId, content, tags, updatedAt, expiresAt, pinned }) => ({ id, scope, workspaceId, sessionId, title: '', text: content, tags, updatedAt, expiresAt, pinned }));
    return { docs, revision: createHash('sha256').update(JSON.stringify(docs)).digest('hex') };
}
