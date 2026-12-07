import { type MemoryItem, type MemorySnapshot } from './core/schema.ts';
import { type MemoryRecallMatch, type MemoryRecallQuery } from './core/recall.ts';
import type { MemoryQuery } from './core/rank.ts';
import { type StoredMemoryVersionEvidence } from './core/memory-versions.ts';
import type { PrincipalId } from '@ningbainb/dsh-user-scope';
import { type MemoryTurnSource, type RetainedTurnCandidate, type TurnQueueState, type TurnRetention } from './core/turn-queue.ts';
import { type MemoryReviewMode, type MemoryReviewStats } from './core/review-stats.ts';
import { type GrowthCaptureQueue, type GrowthCaptureReference, type GrowthObservationSource, type GrowthObservationState } from './core/growth-observations.ts';
import { type GrowthMemoryReviewCandidate, type GrowthMemoryReviewDecision, type GrowthMemoryReviewState, type GrowthMemoryReviewWork } from './core/growth-memory-review.ts';
import type { GrowthReportWindow, MemoryGrowthReport } from './core/growth-report.ts';
export declare const MEMORY_DIR_MODE = 448;
export declare const MEMORY_FILE_MODE = 384;
export declare class MemoryStoreError extends Error {
    readonly code: 'corrupt' | 'unsupported-version' | 'io';
    readonly filename?: string | undefined;
    constructor(message: string, code: 'corrupt' | 'unsupported-version' | 'io', filename?: string | undefined);
}
export interface MemoryStoreOptions {
    rootDir?: string;
    lockWaitMs?: number;
    storage?: 'sqlite' | 'json';
}
interface MemoryUpdateOptions {
    checkDeletedIds?: readonly string[];
    recordDeletions?: boolean;
    confirmTurn?: string;
    confirmTurnFor?: string;
    pendingTurn?: {
        id: string;
        now: number;
    };
    recordVersionOf?: string;
}
/** One private database per principal with an independently readable legacy JSON source. */
export declare class MemoryStore {
    readonly rootDir: string;
    private readonly lockWaitMs;
    private readonly useSqlite;
    private readonly databases;
    constructor(options?: MemoryStoreOptions);
    filenameForPrincipal(principalId: PrincipalId): string;
    load(principalId: PrincipalId): Promise<MemorySnapshot>;
    recall(query: MemoryRecallQuery): Promise<MemoryRecallMatch[]>;
    readRecall(query: MemoryQuery, id: string, updatedAt: number): Promise<MemoryItem | undefined>;
    hasConfirmedTurn(principalId: PrincipalId, key: string): Promise<boolean>;
    hasReviewedTurn(principalId: PrincipalId, key: string): Promise<boolean>;
    private readTurnReceipt;
    readTurnRetention(principalId: PrincipalId): Promise<TurnRetention>;
    readTurnQueue(principalId: PrincipalId, now: number): Promise<TurnQueueState>;
    setTurnRetention(principalId: PrincipalId, enabled: boolean): Promise<TurnRetention>;
    retainTurnCandidate(principalId: PrincipalId, item: MemoryItem, key: string, revision: number, now: number): Promise<RetainedTurnCandidate | undefined>;
    discardTurnCandidate(principalId: PrincipalId, id: string): Promise<boolean>;
    dismissTurnCandidate(principalId: PrincipalId, id: string, key: string, now: number): Promise<boolean>;
    readTurnSource(principalId: PrincipalId, id: string, updatedAt: number): Promise<{
        item: MemoryItem;
        source: MemoryTurnSource;
    } | undefined>;
    readVersionEvidence(principalId: PrincipalId, id: string, updatedAt: number): Promise<StoredMemoryVersionEvidence | undefined>;
    readReviewStats(principalId: PrincipalId, now: number): Promise<MemoryReviewStats>;
    readGrowthReport(principalId: PrincipalId, window: GrowthReportWindow): Promise<MemoryGrowthReport | undefined>;
    setReviewMode(principalId: PrincipalId, mode: MemoryReviewMode, revision: number, now: number): Promise<MemoryReviewStats>;
    growthObservationState(principalId: PrincipalId, now: number): Promise<GrowthObservationState>;
    setGrowthObservationMode(principalId: PrincipalId, mode: MemoryReviewMode, revision: number, now: number): Promise<GrowthObservationState>;
    recordGrowthObservation(principalId: PrincipalId, source: GrowthObservationSource, revision: number, now: number): Promise<boolean>;
    admitGrowthCapture(principalId: PrincipalId, reference: GrowthCaptureReference, revision: number, now: number): Promise<boolean>;
    growthCaptureQueue(principalId: PrincipalId, now: number): Promise<GrowthCaptureQueue>;
    isGrowthCaptureCurrent(principalId: PrincipalId, reference: GrowthCaptureReference, revision: number, now: number): Promise<boolean>;
    settleGrowthCapture(principalId: PrincipalId, reference: GrowthCaptureReference, revision: number, now: number, disposition: 'verified' | 'invalid' | 'retry'): Promise<boolean>;
    growthMemoryReviewState(principalId: PrincipalId, now: number): Promise<GrowthMemoryReviewState>;
    setGrowthMemoryReviewEnabled(principalId: PrincipalId, enabled: boolean, revision: number, now: number): Promise<GrowthMemoryReviewState>;
    nextGrowthMemoryReviewWork(principalId: PrincipalId, now: number): Promise<GrowthMemoryReviewWork | undefined>;
    isGrowthMemoryReviewWorkCurrent(principalId: PrincipalId, work: GrowthMemoryReviewWork, now: number): Promise<boolean>;
    finishGrowthMemoryReviewWork(principalId: PrincipalId, work: GrowthMemoryReviewWork, decision: GrowthMemoryReviewDecision, now: number): Promise<boolean>;
    growthMemoryReviewCandidates(principalId: PrincipalId, now: number): Promise<GrowthMemoryReviewCandidate[]>;
    isGrowthMemoryReviewCandidateCurrent(principalId: PrincipalId, candidate: GrowthMemoryReviewCandidate, now: number): Promise<boolean>;
    dismissGrowthMemoryReviewCandidate(principalId: PrincipalId, candidate: GrowthMemoryReviewCandidate, now: number): Promise<boolean>;
    dismissGrowthMemoryReviewSource(principalId: PrincipalId, key: string, now: number): Promise<boolean>;
    private existingTurnQueueCall;
    private turnQueueCall;
    private readProjected;
    close(): Promise<void>;
    private sqliteFilename;
    private sqlite;
    private loadUnlocked;
    save(principalId: PrincipalId, snapshot: MemorySnapshot): Promise<MemorySnapshot>;
    /** Check deletion receipts under the same lock as the update. Returning null keeps the current revision. */
    update(principalId: PrincipalId, update: (current: MemorySnapshot, deletedIds: ReadonlySet<string>) => MemorySnapshot | null | Promise<MemorySnapshot | null>, { checkDeletedIds, recordDeletions, confirmTurn, confirmTurnFor, pendingTurn, recordVersionOf }?: MemoryUpdateOptions): Promise<MemorySnapshot>;
    private commit;
    private writeDatabase;
    private withLock;
    private ensureRoot;
    private ensureOwnerDirectory;
    private readRaw;
    /** Keep the first invalid snapshot for recovery without replacing the source file. */
    private backupCorruptFile;
    private writeJson;
}
export {};
//# sourceMappingURL=store.d.ts.map