import type { DatabaseSync } from 'node:sqlite';
import { type GrowthCaptureQueue, type GrowthCaptureReference, type GrowthObservationSource, type GrowthObservationState } from '../core/growth-observations.ts';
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
    admitCapture(reference: GrowthCaptureReference, revision: number, now: number): boolean;
    listCaptures(now: number): GrowthCaptureQueue;
    isCaptureCurrent(reference: GrowthCaptureReference, revision: number, now: number): boolean;
    settleCapture(reference: GrowthCaptureReference, revision: number, now: number, disposition: "verified" | "invalid" | "retry"): boolean;
};
//# sourceMappingURL=growth-observations-sqlite.d.ts.map