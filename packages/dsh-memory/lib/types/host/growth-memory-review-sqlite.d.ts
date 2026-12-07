import type { DatabaseSync } from 'node:sqlite';
import { type GrowthMemoryReviewCandidate, type GrowthMemoryReviewDecision, type GrowthMemoryReviewState, type GrowthMemoryReviewWork } from '../core/growth-memory-review.ts';
export declare function initializeGrowthMemoryReview(db: DatabaseSync): void;
export declare function openGrowthMemoryReview(db: DatabaseSync, onDismissed: (now: number) => void): {
    state: (now: number) => GrowthMemoryReviewState;
    occupiedCount: (now: number) => number;
    hasPendingOrigin: (digest: string, now: number) => boolean;
    setEnabled(enabled: boolean, revision: number, now: number): GrowthMemoryReviewState;
    next(now: number): GrowthMemoryReviewWork | undefined;
    isWorkCurrent: (work: GrowthMemoryReviewWork, now: number) => boolean;
    finish(work: GrowthMemoryReviewWork, decision: GrowthMemoryReviewDecision, now: number): boolean;
    candidates(now: number): GrowthMemoryReviewCandidate[];
    isCurrentCandidate: (candidate: GrowthMemoryReviewCandidate, now: number) => boolean;
    dismissCandidate(candidate: GrowthMemoryReviewCandidate, now: number): boolean;
    dismissSource(key: string, now: number): boolean;
    take(id: string, digest: string, now: number): boolean;
    discardOrigin: (digest: string) => void;
};
//# sourceMappingURL=growth-memory-review-sqlite.d.ts.map