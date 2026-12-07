export type MemoryReviewMode = 'off' | 'active' | 'paused';
export interface MemoryReviewStats {
    mode: MemoryReviewMode;
    revision: number;
    confirmed: number;
    dismissed: number;
}
export declare const DEFAULT_MEMORY_REVIEW_STATS: Readonly<MemoryReviewStats>;
export declare function isMemoryReviewMode(value: unknown): value is MemoryReviewMode;
//# sourceMappingURL=review-stats.d.ts.map