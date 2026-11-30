import { realpath } from 'node:fs/promises';
import { selectCodeFiles } from "./code-files.js";
import { MAX_FIND_PATTERN_LENGTH, MAX_SCAN_FILE_BYTES, readFilesBatch, rowsWithinBudget, searchWorkspace } from "./file-ops.js";
function within(value, min, max) {
    return Number.isSafeInteger(value) && value >= min && value <= max;
}
export async function followSearch(rootDir, params, options) {
    const { cache, sessionId, principalId, signal } = options;
    signal?.throwIfAborted();
    let workspace;
    try {
        workspace = await realpath(rootDir);
    }
    catch {
        return { ok: false, error: 'workspace-unavailable' };
    }
    const found = cache.readFindFile({ rootDir: workspace, refId: params.refId, index: params.index, sessionId, principalId });
    if (!found.ok)
        return found;
    const { path, firstLine, revision } = found.file;
    const selection = await selectCodeFiles(workspace, { path }, 1, signal, { literalPath: true, requireFile: true });
    if (selection.error || selection.paths[0] !== path)
        return { ok: false, error: selection.error ?? 'not-found' };
    const maxInlineBytes = options.maxInlineBytes ?? 16384;
    const view = params.view ?? 'lines';
    if (view === 'matches') {
        if (params.line !== undefined || params.before !== undefined || params.after !== undefined) {
            return { ok: false, error: 'line-options-require-lines-view' };
        }
        const offset = params.offset ?? 0;
        const limit = params.limit ?? 5;
        if (!within(offset, 0, Number.MAX_SAFE_INTEGER) || !within(limit, 1, 20)) {
            return { ok: false, error: 'invalid-match-page' };
        }
        if (params.pattern !== undefined && (typeof params.pattern !== 'string' || !params.pattern.length)) {
            return { ok: false, error: 'invalid-pattern' };
        }
        if (params.pattern !== undefined && params.pattern.length > MAX_FIND_PATTERN_LENGTH) {
            return { ok: false, error: 'pattern-too-long' };
        }
        // The existing grep path checks the digest against the same bytes it searches.
        const hits = await searchWorkspace(workspace, {
            mode: 'grep', view: 'matches', path, expectedRevision: revision, offset, limit,
            pattern: params.pattern ?? found.query.pattern, caseSensitive: found.query.caseSensitive,
            literal: params.pattern !== undefined || found.query.literal,
        }, { signal, matchPageOnly: true });
        if (!('nextOffset' in hits))
            return { ok: false, path, error: hits.error };
        const rows = [];
        for (const hit of hits.items) {
            if ('line' in hit)
                rows.push({ line: hit.line, column: hit.column, endColumn: hit.endColumn, text: hit.text,
                    ...(hit.truncated ? { textStartColumn: hit.textStartColumn, truncated: true } : {}) });
        }
        const items = rowsWithinBudget(rows, maxInlineBytes);
        if (rows.length && !items.length)
            return { ok: false, error: 'row-exceeds-max-bytes', path, line: rows[0].line };
        const nextOffset = items.length < rows.length ? offset + items.length : hits.nextOffset;
        return { ok: true, path, revision, items, nextOffset };
    }
    if (view !== 'lines')
        return { ok: false, error: 'invalid-follow-view' };
    if (params.offset !== undefined || params.limit !== undefined || params.pattern !== undefined) {
        return { ok: false, error: 'match-options-require-matches-view' };
    }
    const line = params.line ?? firstLine;
    const before = params.before ?? 0;
    const after = params.after ?? 0;
    if (!within(line, 1, Number.MAX_SAFE_INTEGER))
        return { ok: false, error: 'invalid-line' };
    if (!within(before, 0, 20) || !within(after, 0, 20))
        return { ok: false, error: 'invalid-context' };
    const start = Math.max(1, line - before);
    signal?.throwIfAborted();
    const result = await readFilesBatch(workspace, [{
            path, offset: start, limit: line - start + after + 1, expectedRevision: revision, preserveLineEndings: true,
        }], { maxFileBytes: MAX_SCAN_FILE_BYTES, signal });
    signal?.throwIfAborted();
    const row = result.items[0];
    if (row.error)
        return { ok: false, path, error: row.error, ...(row.currentRevision ? { currentRevision: row.currentRevision } : {}) };
    if (row.totalLines === undefined || row.startLine === undefined || row.endLine === undefined || row.content === undefined) {
        return { ok: false, path, error: 'read-failed' };
    }
    if (line > row.totalLines)
        return { ok: false, path, error: 'line-out-of-range', totalLines: row.totalLines };
    const range = { path, revision, startLine: row.startLine, endLine: row.endLine };
    const exact = { ok: true, ...range, content: row.content };
    if (Buffer.byteLength(JSON.stringify(exact)) <= maxInlineBytes)
        return exact;
    const ref = cache.tryPut({ sessionId, principalId, producerTool: 'fast_follow', ttlMs: options.ttlMs ?? 3600000,
        items: [{ ...range, content: row.content }] });
    if (!ref)
        return { ok: false, path, error: 'result-exceeds-cache-capacity' };
    return { ok: true, ...range, refId: ref.refId, rowIndex: 0, field: 'content' };
}
