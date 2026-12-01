import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemorySnapshot } from '../core/schema.ts';
export declare function openSqliteEndpoint({ path, principal }: {
    path: string;
    principal: PrincipalId;
}): {
    dispatch(operation: string, args: readonly unknown[]): number | {
        value: import("../core/recall.ts").MemoryRecallMatch[];
        revision?: undefined;
        snapshot?: undefined;
    } | {
        value: import("../index.ts").MemoryItem | undefined;
        revision?: undefined;
        snapshot?: undefined;
    } | {
        revision: number;
        snapshot: MemorySnapshot;
        value?: undefined;
    } | undefined;
    close(): void;
};
//# sourceMappingURL=memory-sqlite-endpoint.d.ts.map