import type { MemoryReviewMode } from './review-stats.ts';
export interface GrowthObservationGrant {
    mode: MemoryReviewMode;
    revision: number;
}
export interface GrowthObservationState extends GrowthObservationGrant {
    corrections: number;
    memoryRequests: number;
    lastObservedAt?: number;
}
export interface GrowthObservationSource {
    workspaceId?: string;
    sessionId: string;
    seq: number;
    time: number;
    inputSeq: number;
    inputTime: number;
    kind: 'correction' | 'memory-request';
}
export interface GrowthCaptureReference {
    source: GrowthObservationSource;
    startSeq: number;
    startTime: number;
    turn: number;
    inputDigest: string;
}
export interface GrowthCaptureJob extends GrowthCaptureReference {
    revision: number;
}
export interface GrowthCaptureQueue {
    jobs: GrowthCaptureJob[];
    nextRetryAt?: number;
}
export declare const DEFAULT_GROWTH_OBSERVATION_STATE: Readonly<GrowthObservationState>;
export declare function growthCaptureRetryDelay(attempt: number): number;
export declare function parseGrowthObservationSource(value: unknown): GrowthObservationSource | undefined;
export declare function parseGrowthCaptureReference(value: unknown): GrowthCaptureReference | undefined;
//# sourceMappingURL=growth-observations.d.ts.map