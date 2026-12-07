import type { DatabaseSync } from 'node:sqlite';
import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem } from '../core/schema.ts';
import { type RetainedTurnCandidate, type TurnRetention } from '../core/turn-queue.ts';
export declare function initializeTurnQueue(db: DatabaseSync): void;
export declare function openTurnQueue(db: DatabaseSync, principal: PrincipalId, confirmed: (digest: string) => boolean, onDismissed: (time: number) => void, growthReview: {
    occupiedCount(now: number): number;
    hasPendingOrigin(digest: string, now: number): boolean;
}): {
    policy: () => TurnRetention;
    wasDismissed: (digest: string) => boolean;
    setRetention(enabled: boolean): TurnRetention;
    snapshot(now: number): {
        enabled: boolean;
        revision: number;
        candidates: RetainedTurnCandidate[];
    };
    retain(item: MemoryItem, key: string, revision: number, now: number): RetainedTurnCandidate | undefined;
    dismiss(id: string, digest: string, now: number): boolean;
    discard(id: string): boolean;
    discardOrigin(digest: string): void;
    take(id: string, digest: string, now: number): boolean;
};
//# sourceMappingURL=turn-queue-sqlite.d.ts.map