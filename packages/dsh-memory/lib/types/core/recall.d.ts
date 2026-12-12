import type { MemoryMatchReason } from './activity.ts';
import { type MemoryQuery, type RankedMemory } from './rank.ts';
import { type MemoryItem, type MemoryScope } from './schema.ts';
export declare const MAX_MEMORY_L0_SUMMARY_LENGTH = 96;
export declare const MAX_MEMORY_L1_SUMMARY_LENGTH = 320;
export declare const MAX_MEMORY_L0_INJECTION_LENGTH = 1600;
export interface MemoryRecallSummary<Tier extends 'L0' | 'L1' = 'L0' | 'L1'> {
    tier: Tier;
    id: string;
    updatedAt: number;
    scope: MemoryScope;
    summary: string;
    truncated: boolean;
}
export interface MemoryRecallMatch {
    l0: MemoryRecallSummary<'L0'>;
    l1: MemoryRecallSummary<'L1'>;
    expiresAt?: number;
    reason: NonNullable<RankedMemory['reason']>;
    reasons?: readonly MemoryMatchReason[];
    score?: number;
}
export interface MemorySearchMatch {
    id: string;
    updatedAt: number;
    reasons: readonly MemoryMatchReason[];
    score: number;
}
export interface MemoryRecallQuery extends MemoryQuery {
    excluded: readonly string[];
    indexed?: {
        revision: string;
        matches: readonly MemorySearchMatch[];
    };
}
export declare function matchesRecallScope(item: MemoryItem, query: MemoryQuery): boolean;
export declare function findRecallRecord(items: readonly MemoryItem[], query: MemoryQuery, id: string, updatedAt: number): MemoryItem | undefined;
export declare function rankIndexedMemories(items: readonly MemoryItem[], hits: readonly MemorySearchMatch[]): RankedMemory[];
export declare function summarizeRecall(items: readonly MemoryItem[], query: MemoryRecallQuery, indexed: boolean): MemoryRecallMatch[];
export declare function renderMemoryRecall(matches: readonly MemoryRecallMatch[], budget?: number): {
    text: string;
    included: MemoryRecallMatch[];
};
//# sourceMappingURL=recall.d.ts.map