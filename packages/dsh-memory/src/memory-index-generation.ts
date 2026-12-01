import { createHash } from 'node:crypto'
import type { MemorySnapshot } from './core/schema.ts'

export function memoryIndexGeneration(snapshot: MemorySnapshot) {
  const docs = snapshot.items.map(({ id, scope, workspaceId, sessionId, content, tags, updatedAt, expiresAt, pinned }) =>
    ({ id, scope, workspaceId, sessionId, title: '', text: content, tags, updatedAt, expiresAt, pinned }))
  return { docs, revision: createHash('sha256').update(JSON.stringify(docs)).digest('hex') }
}
