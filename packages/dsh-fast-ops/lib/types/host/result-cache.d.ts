export interface StorageReference {
    readonly refId: string;
    readonly createdAt: number;
    readonly ttlMs: number;
    readonly producerTool: string;
    readonly totalItems: number;
    readonly totalBytes: number;
    readonly preview: string;
}
interface CacheInput {
    sessionId: string;
    principalId?: string;
    producerTool: string;
    items: readonly Record<string, unknown>[];
    ttlMs: number;
    preview?: string;
}
interface ReferenceScope {
    sessionId: string;
    principalId?: string;
    refId: string;
}
type FieldResult = {
    ok: true;
    refId: string;
    encoding: 'text' | 'json';
    text: string;
    nextStart: number | null;
    complete: boolean;
    error?: never;
} | {
    ok: false;
    refId: string;
    error: string;
};
export interface PageResult {
    readonly ok: boolean;
    readonly refId: string;
    readonly items?: readonly Record<string, unknown>[];
    readonly totalFiltered?: number;
    readonly offset?: number;
    readonly nextOffset?: number | null;
    readonly complete?: boolean;
    readonly error?: string;
    readonly rowIndex?: number;
    readonly fieldNames?: readonly string[];
}
export declare class ResultCache {
    private readonly entries;
    private totalBytes;
    private earliestExpiry;
    private hits;
    private misses;
    private ttlEvictions;
    private capacityEvictions;
    private readonly getMaxRefs;
    private readonly now;
    constructor(options?: {
        getMaxRefs?: () => number;
        now?: () => number;
    });
    private isExpired;
    private deleteEntry;
    private prune;
    put(params: CacheInput): StorageReference;
    /** Spill producers must only advertise references that fit the cache. */
    tryPut(params: CacheInput): StorageReference | undefined;
    /** Publish related references together so one cannot evict the other before either is returned. */
    tryPutPair(first: CacheInput, second: CacheInput): [StorageReference, StorageReference] | undefined;
    private createEntry;
    private retain;
    private store;
    /** Preserve exact content while keeping every row within the smallest supported page. */
    putText(params: {
        sessionId: string;
        principalId?: string;
        producerTool: string;
        text: string;
        ttlMs: number;
        preview?: string;
    }): StorageReference | undefined;
    private lookup;
    readField(params: ReferenceScope & {
        rowIndex?: unknown;
        field?: unknown;
        start?: unknown;
        maxBytes?: unknown;
    }): FieldResult;
    page(params: ReferenceScope & {
        offset?: number;
        limit?: number;
        maxBytes?: number;
        fields?: readonly string[];
        equals?: Record<string, unknown>;
    }): PageResult;
    release(sessionId: string, refId: string, principalId?: string): boolean;
    clearSession(sessionId: string): number;
    reclaimAll(): number;
    stats(): {
        totalRefs: number;
        totalBytes: number;
        totalItems: number;
        hits: number;
        misses: number;
        hitRate: number | null;
        ttlEvictions: number;
        capacityEvictions: number;
    };
}
export {};
//# sourceMappingURL=result-cache.d.ts.map