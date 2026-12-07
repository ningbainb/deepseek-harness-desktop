import { type MemoryItem, type MemorySnapshot } from './schema.ts';
import type { MemoryTurnSource } from './turn-queue.ts';
export interface MemoryVersionReplacement {
    id: string;
    updatedAt: number;
    replacesUpdatedAt: number;
}
export interface MemoryVersionChange {
    id: string;
    before: number;
    after: number;
    replacesContent: boolean;
    keepsTurnSource: boolean;
}
export interface MemoryVersionEvidence {
    replacesUpdatedAt?: number;
    source?: MemoryTurnSource;
}
export interface StoredMemoryVersionEvidence extends MemoryVersionEvidence {
    item: MemoryItem;
}
export declare function describeMemoryVersionChange(id: string, current: MemorySnapshot, next: MemorySnapshot): MemoryVersionChange | undefined;
/** Legacy files can carry private links alongside the v1 snapshot without changing exports. */
export declare function readLegacyMemoryReplacements(value: unknown, snapshot: MemorySnapshot): MemoryVersionReplacement[];
export declare function updateLegacyMemoryReplacements(previous: readonly MemoryVersionReplacement[], next: MemorySnapshot, change?: MemoryVersionChange): MemoryVersionReplacement[];
//# sourceMappingURL=memory-versions.d.ts.map