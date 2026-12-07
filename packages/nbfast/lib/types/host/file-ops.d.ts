import type { ResultCache, StorageReference } from './result-cache.ts';
import { type WorkspaceWriteCheck } from './workspace-writes.ts';
export interface ReadRangeRequest {
    path: string;
    offset?: number;
    limit?: number;
    preserveLineEndings?: boolean;
    expectedRevision?: string;
}
export interface ReadBatchItemResult {
    path: string;
    revision?: string;
    currentRevision?: string;
    totalLines?: number;
    startLine?: number;
    endLine?: number;
    nextOffset?: number | null;
    truncated?: boolean;
    content?: string;
    error?: string;
}
export declare function readFilesBatch(rootDir: string, files: readonly ReadRangeRequest[], options?: {
    sessionId?: string;
    principalId?: string;
    maxInlineBytes?: number;
    maxFileBytes?: number;
    signal?: AbortSignal;
    ttlMs?: number;
    cache?: ResultCache;
}): Promise<{
    items: ReadBatchItemResult[];
    ref?: StorageReference;
    spilled: boolean;
    error?: string;
}>;
export declare const MAX_SCAN_FILE_BYTES: number;
export declare function rowsWithinBudget<T>(rows: readonly T[], budget: number): T[];
export interface SearchWorkspaceParams {
    mode: 'glob' | 'grep';
    expectedRevision?: string;
    view?: 'matches' | 'files';
    path?: string;
    include?: readonly string[];
    pattern?: string;
    literal?: boolean;
    caseSensitive?: boolean;
    includeHidden?: boolean;
    offset?: number;
    limit?: number;
    contextLines?: number;
}
type SearchContext = {
    path: string;
    revision: string;
    startLine: number;
    endLine: number;
    matchLines: number[];
    lines: string[];
    truncated: boolean;
};
export declare function collectSearchContext(path: string, revision: string, lines: readonly string[], matchLines: readonly number[], radius: number): SearchContext[];
interface SearchOptions {
    /** Unabridged JSON bytes for the requested page, excluding rows cached for later pages. */
    onPageSpill?: (requestedBytes: number) => void;
    matchPageOnly?: boolean;
    sessionId?: string;
    principalId?: string;
    maxInlineBytes?: number;
    ttlMs?: number;
    cache?: ResultCache;
    signal?: AbortSignal;
}
export type FindWorkspaceParams = Pick<SearchWorkspaceParams, 'path' | 'include' | 'includeHidden' | 'literal' | 'caseSensitive' | 'offset' | 'limit'> & {
    pattern: string;
};
export declare const MAX_FIND_PATTERN_LENGTH = 1000;
/** A unique line answers the query directly. Broader queries disclose files and retain only their page for follow-up. */
export declare function findWorkspace(rootDir: string, params: FindWorkspaceParams, options?: SearchOptions): Promise<{
    readonly ok: true;
    readonly hit: {
        path: string;
        line: number;
        revision: string;
    } & {
        text: string;
        column: number;
        endColumn: number;
        textStartColumn: number;
        truncated: boolean;
    };
} | {
    readonly complete: boolean;
    readonly truncationReasons?: undefined;
    readonly skippedCount?: undefined;
    readonly skippedPaths?: undefined;
    readonly ok: true;
    readonly files: [string, number, number][];
    readonly filesMatched: number;
    readonly totalMatches: number;
    readonly nextOffset: number | null;
} | {
    readonly complete: boolean;
    readonly truncationReasons: string[];
    readonly skippedCount: number;
    readonly skippedPaths: {
        path: string;
        reason: string;
    }[];
    readonly ok: true;
    readonly files: [string, number, number][];
    readonly filesMatched: number;
    readonly totalMatches: number;
    readonly nextOffset: number | null;
} | {
    readonly ok: false;
    readonly error: "pattern-required" | "invalid-regex" | undefined;
} | {
    readonly ok: false;
    readonly error: string;
} | {
    refId: string;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: true;
    files: [string, number, number][];
    filesMatched: number;
    totalMatches: number;
    nextOffset: number | null;
    error?: undefined;
} | {
    refId: string;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: true;
    files: [string, number, number][];
    filesMatched: number;
    totalMatches: number;
    nextOffset: number | null;
    error?: undefined;
}>;
export declare function searchWorkspace(rootDir: string, params: SearchWorkspaceParams, options?: SearchOptions): Promise<{
    ok: boolean;
    error: string;
    items: never[];
    path?: undefined;
    currentRevision?: undefined;
} | {
    ok: boolean;
    error: "not-found" | "unsupported-file-type" | "read-failed" | "revision-requires-single-file" | undefined;
    items: never[];
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
    ok: true;
    items: {
        path: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
    ok: true;
    items: {
        path: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
    items: {
        path: string;
    }[];
    ref: StorageReference;
    refOffset: number;
    spilled: boolean;
    ok: true;
    nextOffset: number | null;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
    items: {
        path: string;
    }[];
    ref: StorageReference;
    refOffset: number;
    spilled: boolean;
    ok: true;
    nextOffset: number | null;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    ok: boolean;
    error: "pattern-required" | "invalid-regex" | undefined;
    items: never[];
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
    ok: true;
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
    ok: true;
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    ref: StorageReference;
    refOffset: number;
    spilled: boolean;
    ok: true;
    nextOffset: number | null;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    ref: StorageReference;
    refOffset: number;
    spilled: boolean;
    ok: true;
    nextOffset: number | null;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    ok: boolean;
    path: string;
    error: string;
    items: never[];
    currentRevision?: undefined;
} | {
    ok: boolean;
    path: string;
    error: string;
    currentRevision: string;
    items: never[];
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    refOffset: number;
    ref: StorageReference;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view: "matches";
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef?: undefined;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    contextRef: StorageReference;
    context?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    spilled: boolean;
    context: SearchContext[];
    contextRef?: undefined;
    view?: undefined;
    items: {
        path: string;
        line: number;
        text: string;
        column?: number;
        endColumn?: number;
        textStartColumn?: number;
        truncated?: boolean;
    }[];
    nextOffset: number | null;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
}>;
/** Replace in one rename so readers see the previous file until publication. */
export declare function writeFileAtomicBytes(targetPath: string, content: string): Promise<void>;
export declare function buildCompactDiff(beforeText: string, afterText: string, path: string): string;
export interface EditReplacement {
    oldText: string;
    newText: string;
}
interface EditFileParams {
    path: string;
    expectedRevision: string;
    edits: readonly EditReplacement[];
    dryRun?: boolean;
}
export declare function editFilesBatch(rootDir: string, params: EditFileParams, checkWrite?: WorkspaceWriteCheck): Promise<{
    ok: boolean;
    error: string;
    currentRevision?: undefined;
    dryRun?: undefined;
    path?: undefined;
    previousRevision?: undefined;
    nextRevision?: undefined;
    appliedEdits?: undefined;
    diff?: undefined;
    revision?: undefined;
} | {
    ok: boolean;
    error: string;
    currentRevision: string;
    dryRun?: undefined;
    path?: undefined;
    previousRevision?: undefined;
    nextRevision?: undefined;
    appliedEdits?: undefined;
    diff?: undefined;
    revision?: undefined;
} | {
    ok: boolean;
    dryRun: boolean;
    path: string;
    previousRevision: string;
    nextRevision: string;
    appliedEdits: number;
    diff: string;
    error?: undefined;
    currentRevision?: undefined;
    revision?: undefined;
} | {
    ok: false;
    error: string;
    currentRevision?: string;
    dryRun?: undefined;
    path?: undefined;
    previousRevision?: undefined;
    nextRevision?: undefined;
    appliedEdits?: undefined;
    diff?: undefined;
    revision?: undefined;
} | {
    ok: boolean;
    dryRun: boolean;
    path: string;
    previousRevision: string;
    revision: string;
    appliedEdits: number;
    error?: undefined;
    currentRevision?: undefined;
    nextRevision?: undefined;
    diff?: undefined;
}>;
export declare function statFile(rootDir: string, relPath: string): Promise<{
    ok: boolean;
    error: string;
    exists?: undefined;
    path?: undefined;
    kind?: undefined;
    bytes?: undefined;
    mtimeMs?: undefined;
    binary?: undefined;
    lines?: undefined;
    revision?: undefined;
} | {
    ok: boolean;
    exists: boolean;
    path: string;
    kind: string;
    bytes: number;
    mtimeMs: number;
    error?: undefined;
    binary?: undefined;
    lines?: undefined;
    revision?: undefined;
} | {
    ok: boolean;
    exists: boolean;
    path: string;
    kind: string;
    bytes: number;
    mtimeMs: number;
    binary: boolean;
    lines: number | undefined;
    revision: string;
    error?: undefined;
} | {
    ok: boolean;
    exists: boolean;
    path: string;
    error?: undefined;
    kind?: undefined;
    bytes?: undefined;
    mtimeMs?: undefined;
    binary?: undefined;
    lines?: undefined;
    revision?: undefined;
}>;
export declare function diffPreview(rootDir: string, relPath: string, proposedContent: string): Promise<{
    ok: boolean;
    error: string;
    path?: undefined;
    currentRevision?: undefined;
    diff?: undefined;
} | {
    ok: boolean;
    path: string;
    currentRevision: string;
    diff: string;
    error?: undefined;
}>;
export declare function replaceAcrossFiles(rootDir: string, params: {
    oldText: string;
    newText: string;
    include?: readonly string[];
    path?: string;
    dryRun?: boolean;
}, checkWrite?: WorkspaceWriteCheck): Promise<{
    ok: boolean;
    error: string;
} | {
    ok: boolean;
    error: "not-found" | "unsupported-file-type" | "read-failed" | "revision-requires-single-file" | undefined;
} | {
    complete: boolean;
    path: string;
    dryRun: boolean;
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: false;
    error: string;
    currentRevision?: string;
} | {
    complete: boolean;
    path: string;
    dryRun: boolean;
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: false;
    error: string;
    currentRevision?: string;
} | {
    complete: boolean;
    path: string;
    dryRun: boolean;
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: false;
    error: string;
    code: string;
} | {
    complete: boolean;
    path: string;
    dryRun: boolean;
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: false;
    error: string;
    code: string;
} | {
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    dryRun: boolean;
    error?: undefined;
} | {
    filesChanged: number;
    totalReplacements: number;
    files: {
        path: string;
        replacements: number;
    }[];
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    dryRun: boolean;
    error?: undefined;
}>;
/** RFC-4180 CSV/TSV parser handling quoted commas and embedded newlines. */
export declare function parseDelimitedTable(text: string, delimiter: string): string[][];
export declare function readTableFile(rootDir: string, params: {
    path: string;
    delimiter?: ',' | '\t';
    offset?: number;
    limit?: number;
    columns?: readonly string[];
}, options?: {
    onPageSpill?: (requestedBytes: number) => void;
    sessionId?: string;
    principalId?: string;
    maxInlineBytes?: number;
    ttlMs?: number;
    cache?: ResultCache;
}): Promise<{
    ok: boolean;
    error: string;
    path?: undefined;
    headers?: undefined;
    totalRows?: undefined;
    rows?: undefined;
    nextOffset?: undefined;
    ref?: undefined;
    spilled?: undefined;
} | {
    ok: boolean;
    path: string;
    headers: never[];
    totalRows: number;
    rows: never[];
    error?: undefined;
    nextOffset?: undefined;
    ref?: undefined;
    spilled?: undefined;
} | {
    ok: boolean;
    error: string;
    rows: never[];
    totalRows: number;
    path?: undefined;
    headers?: undefined;
    nextOffset?: undefined;
    ref?: undefined;
    spilled?: undefined;
} | {
    ok: boolean;
    path: string;
    headers: any[];
    totalRows: number;
    rows: Record<string, string>[];
    nextOffset: number | null;
    ref: StorageReference;
    spilled: boolean;
    error?: undefined;
} | {
    ok: boolean;
    path: string;
    headers: any[];
    totalRows: number;
    rows: Record<string, string>[];
    nextOffset: number | null;
    spilled: boolean;
    error?: undefined;
    ref?: undefined;
}>;
export {};
//# sourceMappingURL=file-ops.d.ts.map