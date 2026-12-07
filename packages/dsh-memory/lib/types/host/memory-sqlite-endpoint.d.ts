import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem, type MemorySnapshot } from '../core/schema.ts';
export declare function openSqliteEndpoint({ path, principal }: {
    path: string;
    principal: PrincipalId;
}): {
    dispatch(operation: string, args: readonly unknown[]): number | boolean | import("../core/turn-queue.ts").RetainedTurnCandidate | import("../core/turn-queue.ts").TurnRetention | {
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