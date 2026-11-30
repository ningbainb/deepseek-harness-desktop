import type { ResultCache } from './result-cache.ts';
export type FollowSearchParams = {
    refId: string;
    index: number;
    view?: 'lines' | 'matches';
    line?: number;
    before?: number;
    after?: number;
    pattern?: string;
    offset?: number;
    limit?: number;
};
interface FollowOptions {
    sessionId: string;
    principalId?: string;
    cache: ResultCache;
    ttlMs?: number;
    maxInlineBytes?: number;
    signal?: AbortSignal;
}
export declare function followSearch(rootDir: string, params: FollowSearchParams, options: FollowOptions): Promise<{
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
    readonly content: string;
    readonly path: string;
    readonly revision: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly ok: true;
} | {
    readonly ok: false;
    readonly error: string;
    path?: undefined;
    readonly line?: undefined;
    revision?: undefined;
    items?: undefined;
    nextOffset?: undefined;
    totalLines?: undefined;
} | {
    readonly ok: false;
    readonly path: string;
    readonly error: string | undefined;
    readonly line?: undefined;
    revision?: undefined;
    items?: undefined;
    nextOffset?: undefined;
    totalLines?: undefined;
} | {
    readonly ok: false;
    readonly error: "row-exceeds-max-bytes";
    readonly path: string;
    readonly line: number;
    revision?: undefined;
    items?: undefined;
    nextOffset?: undefined;
    totalLines?: undefined;
} | {
    readonly ok: true;
    readonly path: string;
    readonly revision: string;
    readonly items: {
        textStartColumn?: number | undefined;
        truncated?: boolean | undefined;
        line: number;
        column: number | undefined;
        endColumn: number | undefined;
        text: string;
    }[];
    readonly nextOffset: number | null;
    error?: undefined;
    readonly line?: undefined;
    totalLines?: undefined;
} | {
    readonly currentRevision?: string | undefined;
    readonly ok: false;
    readonly path: string;
    readonly error: string;
    readonly line?: undefined;
    revision?: undefined;
    items?: undefined;
    nextOffset?: undefined;
    totalLines?: undefined;
} | {
    readonly ok: false;
    readonly path: string;
    readonly error: "line-out-of-range";
    readonly totalLines: number;
    readonly line?: undefined;
    revision?: undefined;
    items?: undefined;
    nextOffset?: undefined;
} | {
    readonly refId: string;
    readonly rowIndex: 0;
    readonly field: "content";
    readonly path: string;
    readonly revision: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly ok: true;
    error?: undefined;
    readonly line?: undefined;
    items?: undefined;
    nextOffset?: undefined;
    totalLines?: undefined;
}>;
export {};
//# sourceMappingURL=search-follow.d.ts.map