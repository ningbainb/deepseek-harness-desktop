import type { DatabaseSync } from 'node:sqlite';
import { type GrowthObservationSource, type GrowthObservationState } from '../core/growth-observations.ts';
import { type MemoryReviewMode } from '../core/review-stats.ts';
export declare const GROWTH_OBSERVATION_RETENTION_MS: number;
export declare function initializeGrowthObservations(db: DatabaseSync): void;
export declare function openGrowthObservations(db: DatabaseSync): {
    read: (now: number) => GrowthObservationState;
    readReport(startAt: number, asOf: number): {
        corrections: number;
        memoryRequests: number;
    } | undefined;
    setMode(mode: MemoryReviewMode, revision: number, now: number): GrowthObservationState;
    record(source: GrowthObservationSource, revision: number, now: number): boolean;
};
//# sourceMappingURL=growth-observations-sqlite.d.ts.map