import type { GrowthObservationSource } from './growth-observations.ts';
export interface GrowthMemoryReviewState {
    enabled: boolean;
    revision: number;
    pending: number;
}
export interface GrowthMemoryReviewWork {
    source: GrowthObservationSource;
    growthRevision: number;
    reviewRevision: number;
}
export interface GrowthMemoryReviewCandidate {
    id: string;
    key: string;
    source: GrowthObservationSource;
    createdAt: number;
    contentDigest: string;
    reviewRevision: number;
}
export declare function sameGrowthMemoryReviewSource(left: GrowthObservationSource, right: GrowthObservationSource): boolean;
export declare function sameGrowthMemoryReviewCandidate(left: GrowthMemoryReviewCandidate, right: GrowthMemoryReviewCandidate): boolean;
export type GrowthMemoryReviewDecision = {
    kind: 'ready';
    contentDigest: string;
} | {
    kind: 'unusable';
} | {
    kind: 'retry';
};
export type GrowthMemoryReviewRead = {
    kind: 'ready';
    content: string;
    contentDigest: string;
} | {
    kind: 'unusable';
} | {
    kind: 'deferred';
} | {
    kind: 'retry';
};
export declare const DEFAULT_GROWTH_MEMORY_REVIEW_STATE: Readonly<GrowthMemoryReviewState>;
//# sourceMappingURL=growth-memory-review.d.ts.map