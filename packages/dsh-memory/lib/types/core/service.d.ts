import type { AccessResource, AccessScope, PrincipalId, SessionId, UserScopeService, WorkspaceId } from '@ningbainb/dsh-user-scope';
import { type MemoryItem, type MemoryPublicItem, type MemoryScope, type MemorySnapshot, type MemorySource } from './schema.ts';
import { type RankedMemory } from './rank.ts';
import { type MemoryRecallSummary, type MemorySearchMatch } from './recall.ts';
import { MemoryStore } from '../store.ts';
import type { MemoryVersionEvidence } from './memory-versions.ts';
import { memoryIndexGeneration } from '../memory-index-generation.ts';
import { type MemorySyncImportResult, type MemorySyncPayload, type MemorySyncSelection } from './memory-sync.ts';
import type { MemoryActivity } from './activity.ts';
import type { MemoryTurnSource, RetainedTurnCandidate, TurnRetention } from './turn-queue.ts';
import { type MemoryReviewMode, type MemoryReviewStats } from './review-stats.ts';
import type { GrowthCaptureReference, GrowthObservationGrant, GrowthObservationSource, GrowthObservationState } from './growth-observations.ts';
import { type GrowthMemoryReviewRead, type GrowthMemoryReviewState } from './growth-memory-review.ts';
import { type GrowthReportSnapshot, type GrowthReportWindow, type MemoryGrowthReport } from './growth-report.ts';
export interface MemoryDraft {
    id?: string;
    scope: MemoryScope;
    workspaceId?: string;
    sessionId?: string;
    content: string;
    tags?: readonly string[];
    pinned?: boolean;
    expiresAt?: number;
    expectedUpdatedAt?: number;
}
export interface MemoryRequestContext {
    scope: AccessScope;
    workspaceId?: WorkspaceId;
    sessionId?: SessionId;
}
export type MemoryWarningCode = 'scope-unavailable' | 'access-denied' | 'store-unavailable' | 'invalid-target';
export interface MemoryWarning {
    readonly code: MemoryWarningCode;
}
export type MemoryReadResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    warning: MemoryWarning;
};
export declare class MemoryAccessError extends Error {
    readonly code: 'scope-unavailable' | 'access-denied' | 'invalid-target';
    constructor(code?: 'scope-unavailable' | 'access-denied' | 'invalid-target');
}
export declare class MemoryNotFoundError extends Error {
    constructor();
}
interface SessionOwnershipLike {
    sessionId: string;
    workspaceId?: string;
    createdByPrincipalId: string;
}
interface MemoryUserScopeLike {
    availabilityState(): string;
    localPrincipal(): {
        id: PrincipalId;
    };
    currentScope(): AccessScope | undefined;
    snapshot(): {
        sessions: readonly SessionOwnershipLike[];
    };
    canAccess(scope: AccessScope, resource: AccessResource): {
        allowed: boolean;
    };
}
export interface MemoryServiceOptions {
    userScope: Pick<UserScopeService, 'availabilityState' | 'localPrincipal' | 'currentScope' | 'snapshot' | 'canAccess'> | MemoryUserScopeLike;
    store?: MemoryStore;
    now?: () => number;
    resolveWorkspaceForSession?: (sessionId: string) => string | undefined;
    warningSink?: (warning: MemoryWarning) => void;
    search?: () => MemorySearchBridge | undefined;
    validateRetainedTurn?: (candidate: RetainedTurnCandidate) => Promise<boolean>;
    readGrowthMemoryRequest?: (source: GrowthObservationSource, isAllowed: () => boolean | Promise<boolean>) => Promise<GrowthMemoryReviewRead>;
}
type SearchGeneration = ReturnType<typeof memoryIndexGeneration>;
interface SearchFilter {
    workspaceId?: string;
    sessionId?: string;
    now: number;
    limit: number;
    exclude?: ReadonlySet<string>;
}
export interface MemorySearchBridge {
    registerMemorySource(source: (scope: AccessScope) => Promise<SearchGeneration>): () => void;
    syncMemory(scope: AccessScope, revision: string, docs: SearchGeneration['docs']): Promise<void>;
    warmMemoryQuery(scope: AccessScope, query: string): Promise<void>;
    preloadMemorySearch?(scope: AccessScope, revision: string, query: string, filter: SearchFilter): Promise<void>;
    searchMemory(scope: AccessScope, revision: string, query: string, filter: SearchFilter): MemorySearchMatch[] | undefined;
}
export interface PendingMemorySuggestion {
    readonly id: string;
    readonly item: MemoryPublicItem;
    readonly createdAt: number;
}
/**
 * Host-side memory service. It deliberately keeps a synchronous cache for
 * prompt assembly and a separate async path for settings/tools. A failed load
 * never replaces a principal's cache with another principal's data.
 */
export declare class MemoryService {
    readonly store: MemoryStore;
    private readonly now;
    private readonly userScope;
    private readonly resolveWorkspaceForSession?;
    private readonly warningSink?;
    private readonly searchBridge?;
    private readonly validateRetainedTurn?;
    private readonly readGrowthMemoryRequest?;
    private readonly indexGenerations;
    private readonly cache;
    private readonly loading;
    private readonly loadedAt;
    private readonly generations;
    private readonly recalls;
    private readonly pending;
    private readonly confirming;
    private readonly activity;
    private readonly ignored;
    private growthReportConsentGeneration;
    private pendingGrowthReportConsentChanges;
    private pendingGrowthCaptureConsentChanges;
    private growthGrant?;
    private loadingGrowthGrant?;
    constructor(options: MemoryServiceOptions);
    private indexGeneration;
    memoryIndexSource(scope: AccessScope): Promise<SearchGeneration>;
    private primeIndex;
    primeQuery(context: MemoryRequestContext, query: string): void;
    preloadMemorySearch(context: MemoryRequestContext, query: string, snapshot?: MemorySnapshot | undefined): Promise<void>;
    private waitIndexedSearch;
    private rankSnapshot;
    desktopScope(): AccessScope | undefined;
    currentScope(): AccessScope | undefined;
    localContext(): MemoryRequestContext | undefined;
    contextForCurrentSession(sessionId: string): MemoryRequestContext | undefined;
    contextFor(scope: AccessScope, target?: {
        workspaceId?: string;
        sessionId?: string;
    }): MemoryRequestContext | undefined;
    preload(context: MemoryRequestContext): Promise<MemoryReadResult<MemorySnapshot>>;
    /** L1 search for the current session. The Worker returns projections of matching records. */
    searchRecall(context: MemoryRequestContext, query: string): Promise<MemoryReadResult<MemoryRecallSummary<'L1'>[]>>;
    preloadRecall(context: MemoryRequestContext, query: string): Promise<void>;
    /** The official prompt provider reads only a bounded, current L0 projection. */
    prepareRecall(context: MemoryRequestContext, query: string, enabled: boolean, budget?: number): string;
    /** Return bounded verifiable metadata for memories applied by the latest prepareRecall. */
    latestRecallEvidence(context: MemoryRequestContext): ReadonlyArray<{
        id: string;
        scope: string;
        preview: string;
        updatedAt: number;
        reason?: string;
    }>;
    /** L2 resolves one explicit version against live storage and current authorization. */
    readRecall(context: MemoryRequestContext, query: string, id: string, updatedAt: number): Promise<MemoryReadResult<MemoryPublicItem | undefined>>;
    private loadRecall;
    private recallKey;
    private visibleRecall;
    private cachedRecall;
    private clearRecall;
    /** Read from the already-loaded owner cache; prompt providers never await I/O. */
    prepare(context: MemoryRequestContext, query: string, enabled: boolean): string;
    private recordActivity;
    recentActivity(context: MemoryRequestContext, enabled: boolean): MemoryActivity;
    ignoreForSession(context: MemoryRequestContext, id: string | null): void;
    private activityKey;
    searchCached(context: MemoryRequestContext, query?: string): RankedMemory[] | undefined;
    list(context: MemoryRequestContext): Promise<MemoryReadResult<MemoryItem[]>>;
    search(context: MemoryRequestContext, query: string): Promise<MemoryReadResult<RankedMemory[]>>;
    save(context: MemoryRequestContext, draft: MemoryDraft, source?: MemorySource): Promise<MemoryItem>;
    private saveMemory;
    remove(context: MemoryRequestContext, id: string, expectedUpdatedAt?: number): Promise<boolean>;
    clear(context: MemoryRequestContext): Promise<void>;
    /** Management can inspect all authorized scopes; model retrieval always stays scoped. */
    listManaged(context: MemoryRequestContext, refresh?: boolean): Promise<MemoryReadResult<MemoryItem[]>>;
    clearSelected(context: MemoryRequestContext, entries: {
        id: string;
        updatedAt: number;
    }[]): Promise<void>;
    private isLocalManager;
    private requireLocalSettings;
    readReviewStats(context: MemoryRequestContext): Promise<MemoryReviewStats>;
    private changeGrowthReportConsent;
    setReviewMode(context: MemoryRequestContext, mode: MemoryReviewMode, revision: number): Promise<MemoryReviewStats>;
    growthObservationSettingsContext(): MemoryRequestContext | undefined;
    readGrowthReport(principalId: string, window: GrowthReportWindow): Promise<GrowthReportSnapshot<MemoryGrowthReport> | undefined>;
    private requireGrowthObservationSettings;
    private rememberGrowthGrant;
    preloadGrowthObservationGrant(): Promise<void>;
    readGrowthObservationState(context: MemoryRequestContext): Promise<GrowthObservationState>;
    setGrowthObservationMode(context: MemoryRequestContext, mode: MemoryReviewMode, revision: number): Promise<GrowthObservationState>;
    hasActiveGrowthObservationGrant(): boolean;
    growthCaptureOwner(): PrincipalId | undefined;
    isGrowthCaptureGrantCurrent(owner: PrincipalId, revision: number): boolean;
    getGrowthObservationGrant(context: MemoryRequestContext): GrowthObservationGrant | undefined;
    verifyGrowthObservationGrant(context: MemoryRequestContext, revision: number): Promise<boolean>;
    recordGrowthObservation(context: MemoryRequestContext, source: GrowthObservationSource, revision: number, isCurrent: () => boolean): Promise<boolean>;
    admitGrowthCapture(context: MemoryRequestContext, reference: GrowthCaptureReference, revision: number, isCurrent: () => boolean): Promise<boolean>;
    readGrowthMemoryReviewState(context: MemoryRequestContext): Promise<GrowthMemoryReviewState>;
    setGrowthMemoryReviewEnabled(context: MemoryRequestContext, enabled: boolean, revision: number): Promise<GrowthMemoryReviewState>;
    hasGrowthMemorySourceAccess(owner: PrincipalId, source: GrowthObservationSource): boolean;
    private canReviewGrowthMemory;
    private canReviewGrowthSource;
    private growthMemoryReferences;
    private materializeGrowthMemory;
    findTurnSource(context: MemoryRequestContext, id: string, updatedAt: number): Promise<MemoryTurnSource | undefined>;
    findMemoryEvidence(context: MemoryRequestContext, id: string, updatedAt: number): Promise<MemoryVersionEvidence>;
    /** Host-only export of one authenticated desktop owner's selected scope. */
    exportMemory(selection: MemorySyncSelection): Promise<MemorySyncPayload>;
    /** Merge validated records into one scope without deleting local rows. */
    importMemory(selection: MemorySyncSelection, payload: unknown): Promise<MemorySyncImportResult>;
    private syncSelection;
    suggest(context: MemoryRequestContext, draft: MemoryDraft): PendingMemorySuggestion;
    /** Only the Host supplies turn evidence after observing a direct user message. */
    suggestFromTurn(context: MemoryRequestContext, content: string, evidence: {
        seq: number;
        time: number;
    }, canPublish: () => boolean, checkpointSource?: () => Promise<boolean>): Promise<PendingMemorySuggestion | undefined>;
    private addSuggestion;
    private publicSuggestion;
    listPending(context: MemoryRequestContext): PendingMemorySuggestion[];
    listReviewableSuggestions(context: MemoryRequestContext, includeGrowth?: boolean): Promise<{
        retainTurnSuggestions: boolean;
        items: PendingMemorySuggestion[];
    }>;
    setTurnRetention(context: MemoryRequestContext, enabled: boolean): Promise<TurnRetention>;
    private retainedSuggestion;
    confirm(context: MemoryRequestContext, id: string, replacement?: {
        id: string;
        updatedAt: number;
    }, includeGrowth?: boolean): Promise<MemoryItem>;
    cancel(context: MemoryRequestContext, id: string): boolean;
    cancelReviewableSuggestion(context: MemoryRequestContext, id: string, includeGrowth?: boolean): Promise<boolean>;
    private pendingDecision;
    toPublic(items: readonly MemoryItem[]): MemoryPublicItem[];
    private queryFor;
    private targetContext;
    private authorizedContext;
    private sessionOwnership;
    private allowed;
    private loadPrincipal;
    private invalidate;
    private invalidateIfCurrent;
    private cacheSnapshot;
    private publish;
    private denied;
    private report;
}
export {};
//# sourceMappingURL=service.d.ts.map