import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import { assertMemoryItem, containsSensitiveMemoryContent, MAX_MEMORY_ITEMS, MemoryValidationError, type MemoryItem, type MemoryPublicItem } from './schema.ts'

export type MemorySyncTarget = { scope: 'global' } | { scope: 'workspace'; workspaceId: string }
export type MemorySyncSelection = MemorySyncTarget & { principalId: PrincipalId }
export type MemorySyncRecord = Omit<MemoryPublicItem, 'scope' | 'workspaceId' | 'sessionId'>
export interface MemorySyncPayload {
  version: 1
  target: MemorySyncTarget
  items: MemorySyncRecord[]
}
export interface MemorySyncImportResult { inserted: number; updated: number; skipped: number }

export interface MemorySyncService {
  exportMemory(selection: MemorySyncSelection): Promise<MemorySyncPayload>
  importMemory(selection: MemorySyncSelection, payload: unknown): Promise<MemorySyncImportResult>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function sameSyncTarget(item: { scope?: unknown; workspaceId?: unknown }, target: MemorySyncTarget): boolean {
  return item.scope === target.scope && item.workspaceId === ('workspaceId' in target ? target.workspaceId : undefined)
}

export function toSyncRecord({ id, content, tags, pinned, source, createdAt, updatedAt, expiresAt }: MemoryItem): MemorySyncRecord {
  return { id, content, tags: [...tags], pinned, source, createdAt, updatedAt, ...(expiresAt === undefined ? {} : { expiresAt }) }
}

export function safeSyncRecord(item: MemoryItem): boolean {
  return !containsSensitiveMemoryContent(item.content) && !containsSensitiveMemoryContent([item.id, ...item.tags].join(' '))
}

export function parseSyncPayload(payload: unknown, selection: MemorySyncSelection): MemoryItem[] {
  const invalid = () => new MemoryValidationError('memory sync payload is invalid')
  if (!record(payload) || Object.keys(payload).some(key => !['version', 'target', 'items'].includes(key)) || payload.version !== 1
    || !record(payload.target) || Object.keys(payload.target).some(key => !['scope', 'workspaceId'].includes(key))
    || !sameSyncTarget(payload.target, selection)
    || !Array.isArray(payload.items) || payload.items.length > MAX_MEMORY_ITEMS) throw invalid()
  const ids = new Set<string>()
  return payload.items.map(input => {
    if (!record(input) || Object.keys(input).some(key => !['id', 'content', 'tags', 'pinned', 'source', 'createdAt', 'updatedAt', 'expiresAt'].includes(key))) throw invalid()
    const item = { ...input, ...selection }
    assertMemoryItem(item, selection.principalId)
    if (!safeSyncRecord(item) || ids.has(item.id)) throw invalid()
    ids.add(item.id)
    return item
  })
}
