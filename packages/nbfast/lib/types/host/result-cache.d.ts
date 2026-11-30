export interface StorageReference {
    readonly refId: string;
    readonly createdAt: number;
    readonly ttlMs: number;
    readonly producerTool: string;
    readonly totalItems: number;
    readonly totalBytes: number;
    readonly preview: string;
}
interface CacheOwner {
    sessionId: string;
    principalId?: string;
    producerTool: string;
    ttlMs: number;
    preview?: string;
}
interface CacheInput extends CacheOwner {
    items: readonly Record<string, unknown>[];
}
export type FindFileRow = {
    path: string;
    revision: string;
    matchingLines: number;
    firstLine: number;
};
interface FindQuery {
    rootDir: string;
    pattern: string;
    literal: boolean;
    caseSensitive: boolean;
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
    /** Consume lazy producers only while their complete JSON array can fit in the cache. */
    tryPutRows(params: CacheOwner & {
        items: Iterable<Record<string, unknown>>;
    }): StorageReference | undefined;
    tryPutFind(params: FindQuery & {
        sessionId: string;
        principalId?: string;
        ttlMs?: number;
        items: Iterable<FindFileRow>;
    }): StorageReference | undefined;
    /** Publish related references together so one cannot evict the other before either is returned. */
    tryPutPair(first: CacheInput, second: CacheInput): [StorageReference, StorageReference] | undefined;
    private createEntry;
    private retain;
    private store;
    /** Preserve exact content while keeping every row within the smallest supported page. */
    putText(params: CacheOwner & {
        text: string;
    }): StorageReference | undefined;
    private lookup;
    readFindFile(params: ReferenceScope & {
        rootDir: string;
        index: number;
    }): {
        readonly ok: false;
        readonly error: "reference-not-found";
        readonly file?: undefined;
        readonly query?: undefined;
    } | {
        readonly ok: false;
        readonly error: "find-reference-required";
        readonly file?: undefined;
        readonly query?: undefined;
    } | {
        readonly ok: false;
        readonly error: "workspace-mismatch";
        readonly file?: undefined;
        readonly query?: undefined;
    } | {
        readonly ok: false;
        readonly error: "invalid-row-index";
        readonly file?: undefined;
        readonly query?: undefined;
    } | {
        readonly ok: true;
        readonly file: {
            readonly path: string;
            readonly revision: string;
            readonly matchingLines: number;
            readonly firstLine: number;
        };
        readonly query: {
            readonly rootDir: string;
            readonly pattern: string;
            readonly literal: boolean;
            readonly caseSensitive: boolean;
        };
        error?: undefined;
    };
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
        fields?: unknown;
        equals?: unknown;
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