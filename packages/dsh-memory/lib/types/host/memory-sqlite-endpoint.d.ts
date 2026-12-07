import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem, type MemorySnapshot } from '../core/schema.ts';
import type { GrowthMemoryReviewCandidate, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts';
import type { MemoryGrowthReport } from '../core/growth-report.ts';
export declare function openSqliteEndpoint({ path, principal }: {
    path: string;
    principal: PrincipalId;
}): {
    dispatch(operation: string, args: readonly unknown[]): number | boolean | import("../core/turn-queue.ts").RetainedTurnCandidate | import("../core/turn-queue.ts").TurnRetention | import("../core/review-stats.ts").MemoryReviewStats | import("../core/growth-observations.ts").GrowthObservationState | GrowthMemoryReviewWork | MemoryGrowthReport | GrowthMemoryReviewCandidate[] | {
        item: MemoryItem;
        source: {
            sessionId: import("@ningbainb/dsh-user-scope").SessionId;
            seq: number;
            time: number;
        };
        value?: undefined;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: boolean;
        item?: undefined;
        source?: undefined;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: import("../core/recall.ts").MemoryRecallMatch[];
        item?: undefined;
        source?: undefined;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        value: MemoryItem | undefined;
        item?: undefined;
        source?: undefined;
        revision?: undefined;
        snapshot?: undefined;
        deletedDigests?: undefined;
    } | {
        revision: number;
        snapshot: MemorySnapshot;
        deletedDigests: string[];
        item?: undefined;
        source?: undefined;
        value?: undefined;
    } | undefined;
    close(): void;
};
//# sourceMappingURL=memory-sqlite-endpoint.d.ts.map