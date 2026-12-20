import { type MemoryPublicItem, type MemoryScope } from '../core/schema.ts';
import type { MemoryTurnSource } from '../core/turn-queue.ts';
import { type MemoryReviewStats } from '../core/review-stats.ts';
export interface PendingMemoryItem {
    id: string;
    item: MemoryPublicItem;
    createdAt: number;
}
export interface MemoryCatalog {
    items: MemoryPublicItem[];
    pending: PendingMemoryItem[];
    retainTurnSuggestions?: boolean;
    reviewStats?: MemoryReviewStats;
}
export interface MemorySourceEvidence {
    source?: MemoryTurnSource;
    replacesUpdatedAt?: number;
}
export interface MemoryExpiryDraft {
    value: string;
    saved?: {
        value: string;
        timestamp: number;
    };
}
export declare function memoryExpiryDraft(timestamp?: number): MemoryExpiryDraft;
/** A null result denotes an invalid local time. An empty field has no expiry. */
export declare function memoryExpiryTimestamp({ value, saved }: MemoryExpiryDraft): number | undefined | null;
export declare function isMemoryItem(value: unknown): value is MemoryPublicItem;
export declare function memoryRequestErrorCode(reason: unknown): unknown;
export declare function readMemoryCatalog(signal: AbortSignal): Promise<MemoryCatalog>;
export declare function readSavedItems(signal: AbortSignal): Promise<MemoryPublicItem[]>;
export declare function readSuggestions(signal: AbortSignal): Promise<Omit<MemoryCatalog, 'items'>>;
export declare function readMemorySource(id: string, updatedAt: number, signal: AbortSignal): Promise<MemorySourceEvidence>;
export declare function postMemoryJson(path: string, body: unknown): Promise<Record<string, unknown>>;
export declare function filterMemoryItems(items: readonly MemoryPublicItem[], scope: MemoryScope | 'all', query: string): MemoryPublicItem[];
//# sourceMappingURL=settings-data.d.ts.map