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
    ttlMs?: number;
    cache?: ResultCache;
}): Promise<{
    items: ReadBatchItemResult[];
    ref?: StorageReference;
    spilled: boolean;
    error?: string;
}>;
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
    sessionId?: string;
    principalId?: string;
    maxInlineBytes?: number;
    ttlMs?: number;
    cache?: ResultCache;
    signal?: AbortSignal;
}
export declare function searchWorkspace(rootDir: string, params: SearchWorkspaceParams, options?: SearchOptions): Promise<{
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
} | {
    items: {
        path: string;
        matchingLines: number;
        firstLine: number;
        revision: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "grep";
    view: "files";
    filesMatched: number;
    totalMatches: number;
} | {
    ok: boolean;
    error: string;
    items: never[];
} | {
    ok: boolean;
    error: "not-found" | "read-failed" | "revision-requires-single-file" | "unsupported-file-type" | undefined;
    items: never[];
    path?: undefined;
    currentRevision?: undefined;
} | {
    items: {
        path: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    complete: boolean;
    truncationReasons?: undefined;
    skippedCount?: undefined;
    skippedPaths?: undefined;
    ok: boolean;
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
    error?: undefined;
    path?: undefined;
    currentRevision?: undefined;
} | {
    items: {
        path: string;
    }[];
    nextOffset: number | null;
    spilled: boolean;
    complete: boolean;
    truncationReasons: string[];
    skippedCount: number;
    skippedPaths: {
        path: string;
        reason: string;
    }[];
    ok: boolean;
    mode: "glob";
    totalMatches: number;
    filesMatched: number;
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
    error: "not-found" | "read-failed" | "revision-requires-single-file" | "unsupported-file-type" | undefined;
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
    ref?: undefined;
    spilled?: undefined;
    nextOffset?: undefined;
} | {
    ok: boolean;
    path: string;
    headers: never[];
    totalRows: number;
    rows: never[];
    error?: undefined;
    ref?: undefined;
    spilled?: undefined;
    nextOffset?: undefined;
} | {
    ok: boolean;
    error: string;
    rows: never[];
    totalRows: number;
    path?: undefined;
    headers?: undefined;
    ref?: undefined;
    spilled?: undefined;
    nextOffset?: undefined;
} | {
    ok: boolean;
    path: string;
    headers: any[];
    totalRows: number;
    rows: Record<string, string>[];
    ref: StorageReference;
    spilled: boolean;
    error?: undefined;
    nextOffset?: undefined;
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