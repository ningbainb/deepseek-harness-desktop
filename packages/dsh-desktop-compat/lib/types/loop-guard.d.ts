import type { Context } from '@deepseek-ai/cordis';
export interface LoopGuardStats {
    blockedReads: number;
    blockedRetries: number;
    blockedDelegations: number;
    compactedResults: number;
    removedBytes: number;
}
export interface LoopGuardService {
    stats(): LoopGuardStats;
    resetSession(sessionId: string): void;
}
export declare function installLoopGuard(ctx: Context): () => void;
