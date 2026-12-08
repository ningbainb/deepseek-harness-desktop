import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem, type MemorySnapshot } from '../core/schema.ts';
import type { StoredMemoryVersionEvidence } from '../core/memory-versions.ts';
import type { GrowthMemoryReviewCandidate, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts';
import type { MemoryGrowthReport } from '../core/growth-report.ts';
export declare function openSqliteEndpoint({ path, principal }: {
    path: string;
    principal: PrincipalId;
}): {
    dispatch(operation: string, args: readonly unknown[]): number | boolean | GrowthMemoryReviewWork | import("../core/turn-queue.ts").RetainedTurnCandidate | import("../core/growth-observations.ts").GrowthCaptureQueue | MemoryGrowthReport | import("../core/turn-queue.ts").TurnRetention | import("../core/growth-observations.ts").GrowthObservationState | import("../core/review-stats.ts").MemoryReviewStats | GrowthMemoryReviewCandidate[] | {
        value: StoredMemoryVersionEvidence;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: boolean;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: import("../core/recall.ts").MemoryRecallMatch[];
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: MemoryItem | undefined;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        revision: number;
        snapshot: MemorySnapshot;
        deletedDigests: string[];
        value?: undefined;
    } | undefined;
    close(): void;
};
//# sourceMappingURL=memory-sqlite-endpoint.d.ts.map