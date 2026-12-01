import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem, type MemoryPublicItem } from '../core/schema.ts';
export type MemorySyncTarget = {
    scope: 'global';
} | {
    scope: 'workspace';
    workspaceId: string;
};
export type MemorySyncSelection = MemorySyncTarget & {
    principalId: PrincipalId;
};
export type MemorySyncRecord = Omit<MemoryPublicItem, 'scope' | 'workspaceId' | 'sessionId'>;
export interface MemorySyncPayload {
    version: 1;
    target: MemorySyncTarget;
    items: MemorySyncRecord[];
}
export interface MemorySyncImportResult {
    inserted: number;
    updated: number;
    skipped: number;
}
export interface MemorySyncService {
    exportMemory(selection: MemorySyncSelection): Promise<MemorySyncPayload>;
    importMemory(selection: MemorySyncSelection, payload: unknown): Promise<MemorySyncImportResult>;
}
export declare function sameSyncTarget(item: {
    scope?: unknown;
    workspaceId?: unknown;
}, target: MemorySyncTarget): boolean;
export declare function toSyncRecord({ id, content, tags, pinned, source, createdAt, updatedAt, expiresAt }: MemoryItem): MemorySyncRecord;
export declare function safeSyncRecord(item: MemoryItem): boolean;
export declare function parseSyncPayload(payload: unknown, selection: MemorySyncSelection): MemoryItem[];
//# sourceMappingURL=memory-sync.d.ts.map