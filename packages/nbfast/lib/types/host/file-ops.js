import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { selectCodeFiles } from "./code-files.js";
import { isLikelyBinary, resolveSafeWorkspacePath, sha256Hex } from "./workspace-path.js";
import { withWorkspaceWrite } from "./workspace-writes.js";
const DEFAULT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'lib', '.next', 'target']);
function isFileRevision(value) {
    return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}
const LINE_INDEX_STRIDE = 256;
function indexReadSnapshot(bytes) {
    const checkpoints = [0];
    let totalLines = 1;
    for (let offset = 0; offset < bytes.length; offset++) {
        if (bytes[offset] !== 10)
            continue;
        if (totalLines % LINE_INDEX_STRIDE === 0)
            checkpoints.push(offset + 1);
        totalLines++;
    }
    return { bytes, checkpoints, totalLines, revision: sha256Hex(bytes) };
}
async function readRangeSnapshot(path, maxFileBytes, signal) {
    const bytes = maxFileBytes === undefined ? await readFile(path, { signal }) : await readBoundedFile(path, maxFileBytes, signal, true);
    if (!Buffer.isBuffer(bytes))
        return bytes;
    const error = isLikelyBinary(bytes) ? 'binary-file' : !isUtf8(bytes) ? 'invalid-utf8' : undefined;
    if (!error)
        return indexReadSnapshot(bytes);
    // A guarded read can still identify a changed binary file. An ordinary text read needs no digest here.
    let revision;
    return { error, get revision() { return revision ??= sha256Hex(bytes); } };
}
/** Seek from the closest indexed line, without allocating strings for unrequested lines. */
function lineByteOffset(file, lineIndex) {
    if (lineIndex >= file.totalLines)
        return file.bytes.length;
    const block = Math.floor(lineIndex / LINE_INDEX_STRIDE);
    let offset = file.checkpoints[block] ?? 0;
    for (let line = block * LINE_INDEX_STRIDE; line < lineIndex; line++) {
        offset = file.bytes.indexOf(10, offset) + 1;
    }
    return offset;
}
export async function readFilesBatch(rootDir, files, options = {}) {
    const capped = files.slice(0, 32);
    const resolvedPaths = new Map();
    const snapshots = new Map();
    const results = await Promise.all(capped.map(async (item) => {
        let resolved = resolvedPaths.get(item.path);
        if (!resolved) {
            resolved = resolveSafeWorkspacePath(rootDir, item.path);
            resolvedPaths.set(item.path, resolved);
        }
        if (!resolved.ok)
            return { path: item.path, error: resolved.error };
        if (item.expectedRevision !== undefined && !isFileRevision(item.expectedRevision)) {
            return { path: resolved.relativePath, error: 'invalid-expected-revision' };
        }
        try {
            let snapshot = snapshots.get(resolved.absolutePath);
            if (!snapshot) {
                snapshot = readRangeSnapshot(resolved.absolutePath, options.maxFileBytes, options.signal);
                snapshots.set(resolved.absolutePath, snapshot);
            }
            const file = await snapshot;
            if (!('revision' in file))
                return { path: resolved.relativePath, error: file.error };
            if (item.expectedRevision !== undefined && item.expectedRevision !== file.revision) {
                return { path: resolved.relativePath, error: 'revision-mismatch', currentRevision: file.revision };
            }
            if ('error' in file)
                return { path: resolved.relativePath, error: file.error };
            const offset = Math.max(1, Math.floor(item.offset ?? 1));
            const limit = Math.max(1, Math.min(2000, Math.floor(item.limit ?? 200)));
            const startIdx = Math.min(file.totalLines, offset - 1);
            const endIdx = Math.min(file.totalLines, startIdx + limit);
            let endByte = lineByteOffset(file, endIdx);
            if (endIdx < file.totalLines) {
                endByte--; // Exclude the last selected line's terminator from the returned range.
                if (file.bytes[endByte - 1] === 13)
                    endByte--;
            }
            const text = file.bytes.toString('utf8', lineByteOffset(file, startIdx), endByte);
            return {
                path: resolved.relativePath,
                revision: file.revision,
                totalLines: file.totalLines,
                startLine: startIdx + 1,
                endLine: endIdx,
                nextOffset: endIdx < file.totalLines ? endIdx + 1 : null,
                truncated: endIdx < file.totalLines,
                content: item.preserveLineEndings ? text : text.replaceAll('\r\n', '\n'),
            };
        }
        catch (error) {
            options.signal?.throwIfAborted();
            return {
                path: resolved.relativePath,
                error: error?.code === 'ENOENT' ? 'not-found' : 'read-failed',
            };
        }
    }));
    if (!options.cache || !options.sessionId)
        return { items: results, spilled: false };
    const maxInlineBytes = options.maxInlineBytes ?? 16384;
    const serializedBytes = Buffer.byteLength(JSON.stringify(results), 'utf8');
    if (serializedBytes > maxInlineBytes) {
        const ref = options.cache.tryPut({
            sessionId: options.sessionId,
            principalId: options.principalId,
            producerTool: 'fast_read_files',
            items: results,
            ttlMs: options.ttlMs ?? 3600000,
            preview: `fast_read_files: ${results.length} files (${serializedBytes} bytes) spilled to cache`,
        });
        return {
            items: results.map(({ content: _omit, ...summary }) => ({
                ...summary,
                truncated: true,
            })),
            ...(ref ? { ref, spilled: true } : { error: 'result-exceeds-cache-capacity', spilled: false }),
        };
    }
    return { items: results, spilled: false };
}
function globToRegExp(glob) {
    let out = '^';
    let i = 0;
    const normalized = glob.replaceAll('\\', '/').replace(/^\.\//u, '');
    while (i < normalized.length) {
        const ch = normalized[i];
        if (ch === '*') {
            if (normalized[i + 1] === '*') {
                if (normalized[i + 2] === '/') {
                    out += '(?:.*/)?';
                    i += 3;
                    continue;
                }
                out += '.*';
                i += 2;
                continue;
            }
            out += '[^/]*';
            i += 1;
            continue;
        }
        if (ch === '?') {
            out += '[^/]';
            i += 1;
            continue;
        }
        out += ch.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
        i += 1;
    }
    out += '$';
    return new RegExp(out, 'u');
}
function compileGlobMatcher(patterns) {
    if (!patterns || patterns.length === 0)
        return () => true;
    const positives = [];
    const negatives = [];
    for (const raw of patterns) {
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        if (trimmed.startsWith('!'))
            negatives.push(globToRegExp(trimmed.slice(1)));
        else
            positives.push(globToRegExp(trimmed));
    }
    return (relPath) => {
        if (negatives.some(re => re.test(relPath)))
            return false;
        return positives.length === 0 || positives.some(re => re.test(relPath));
    };
}
class ScanCoverage {
    reasons = new Set();
    skippedPaths = [];
    skippedCount = 0;
    skip(path, reason) {
        this.reasons.add(reason);
        this.skippedCount++;
        if (this.skippedPaths.length < 16)
            this.skippedPaths.push({ path, reason });
    }
    summary(maxExampleBytes) {
        return this.reasons.size === 0 ? { complete: true } : {
            complete: false, truncationReasons: [...this.reasons], skippedCount: this.skippedCount,
            skippedPaths: maxExampleBytes === undefined ? this.skippedPaths : rowsWithinBudget(this.skippedPaths, maxExampleBytes),
        };
    }
}
async function discoverFiles(rootDir, base, includeHidden, maxFiles, requireSingleFile = false, signal) {
    const files = [];
    const coverage = new ScanCoverage();
    async function walk(directory) {
        signal?.throwIfAborted();
        let entries;
        try {
            entries = await readdir(join(rootDir, directory), { withFileTypes: true });
        }
        catch {
            coverage.skip(directory, 'read-failed');
            return;
        }
        signal?.throwIfAborted();
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (coverage.reasons.has('file-limit'))
                return;
            if (entry.isSymbolicLink() || (!includeHidden && entry.name.startsWith('.')))
                continue;
            const path = directory === '.' ? entry.name : directory + '/' + entry.name;
            if (entry.isDirectory() && !DEFAULT_IGNORED_DIRS.has(entry.name))
                await walk(path);
            if (entry.isFile()) {
                if (files.length === maxFiles) {
                    coverage.reasons.add('file-limit');
                    return;
                }
                files.push(path);
            }
        }
    }
    try {
        // The explicitly requested root already passed resolveSafeWorkspacePath.
        // Directory entries encountered during traversal still exclude symbolic links.
        const info = await stat(join(rootDir, base));
        if (requireSingleFile && !info.isFile())
            return { error: 'revision-requires-single-file' };
        if (info.isDirectory())
            await walk(base);
        else if (info.isFile())
            files.push(base);
        else
            return { error: 'unsupported-file-type' };
    }
    catch (error) {
        signal?.throwIfAborted();
        return { error: error.code === 'ENOENT' ? 'not-found' : 'read-failed' };
    }
    return { files, coverage };
}
export const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
async function readBoundedFile(absolute, maxBytes, signal, strictPath = false) {
    signal?.throwIfAborted();
    const flags = constants.O_RDONLY | (strictPath && process.platform !== 'win32' ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0);
    const handle = await open(absolute, flags);
    try {
        const info = await handle.stat({ bigint: true });
        if (!info.isFile())
            return { error: 'unsupported-file-type' };
        if (info.size > maxBytes)
            return { error: 'file-size-limit' };
        if (strictPath) {
            // Discovery excluded symlinks below its canonical root. Recheck the path against the opened descriptor.
            if (relative(absolute, await realpath(absolute)) !== '')
                return { error: 'file-changed' };
            const named = await lstat(absolute, { bigint: true });
            if (!named.isFile() || named.dev !== info.dev || named.ino !== info.ino)
                return { error: 'file-changed' };
        }
        const size = Number(info.size);
        // Read one extra byte so a file growing during the snapshot cannot pass the size guard.
        const bytes = Buffer.allocUnsafe(size + 1);
        let used = 0;
        while (used < bytes.length) {
            signal?.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, used, bytes.length - used, null);
            if (bytesRead === 0)
                break;
            used += bytesRead;
        }
        if (used !== size)
            return { error: 'file-changed' };
        return bytes.subarray(0, used);
    }
    finally {
        await handle.close();
    }
}
async function readScanFile(absolute, path, coverage, signal, strictPath = false) {
    try {
        const snapshot = await readBoundedFile(absolute, MAX_SCAN_FILE_BYTES, signal, strictPath);
        if (!Buffer.isBuffer(snapshot)) {
            coverage.skip(path, snapshot.error);
            return;
        }
        if (isLikelyBinary(snapshot))
            return;
        if (!isUtf8(snapshot)) {
            coverage.skip(path, 'invalid-utf8');
            return;
        }
        return snapshot;
    }
    catch {
        signal?.throwIfAborted();
        coverage.skip(path, 'read-failed');
        return;
    }
}
export function rowsWithinBudget(rows, budget) {
    let bytes = 2; // JSON array brackets
    const preview = [];
    for (const row of rows) {
        bytes += Buffer.byteLength(JSON.stringify(row)) + (preview.length > 0 ? 1 : 0);
        if (bytes > budget)
            break;
        preview.push(row);
    }
    return preview;
}
function previewWithinBudget(rows, maxRows, maxBytes) {
    // Legacy spill thresholds still allow a small inline preview.
    return rowsWithinBudget(rows.slice(0, maxRows), Math.max(512, maxBytes));
}
const MAX_CONTEXT_LINES_AROUND_MATCH = 5;
const MAX_CONTEXT_BLOCK_LINES = 16;
const MAX_CONTEXT_LINE_LENGTH = 240;
/** Keep the selected hit in view while reporting offsets in the original line. */
function matchExcerpt(line, hit) {
    const width = MAX_CONTEXT_LINE_LENGTH;
    const column = hit.index + 1;
    const endColumn = column + hit[0].length;
    const padding = Math.max(0, Math.floor((width - hit[0].length) / 2));
    let start = Math.max(0, Math.min(hit.index - padding, line.length - width));
    let end = Math.min(line.length, start + width);
    // UTF-16 positions are intentional. Cut only between complete code points.
    if (start > 0 && line.codePointAt(start - 1) > 0xffff)
        start++;
    if (end < line.length && line.codePointAt(end - 1) > 0xffff)
        end--;
    return { text: line.slice(start, end), column, endColumn, textStartColumn: start + 1,
        truncated: start !== 0 || end !== line.length };
}
export function collectSearchContext(path, revision, lines, matchLines, radius) {
    const ranges = [];
    for (const line of matchLines) {
        const start = Math.max(1, line - radius);
        const end = Math.min(lines.length, line + radius);
        const previous = ranges.at(-1);
        if (previous && start <= previous.end + 1) {
            previous.end = Math.max(previous.end, end);
            previous.hits.push(line);
        }
        else {
            ranges.push({ start, end, hits: [line] });
        }
    }
    const context = [];
    for (const range of ranges) {
        for (let startLine = range.start; startLine <= range.end; startLine += MAX_CONTEXT_BLOCK_LINES) {
            const endLine = Math.min(range.end, startLine + MAX_CONTEXT_BLOCK_LINES - 1);
            const original = lines.slice(startLine - 1, endLine);
            let truncated = false;
            const excerpt = original.map(line => {
                if (line.length <= MAX_CONTEXT_LINE_LENGTH)
                    return line;
                truncated = true;
                return line.slice(0, MAX_CONTEXT_LINE_LENGTH).replace(/[\uD800-\uDBFF]$/u, '') + '…';
            });
            context.push({ path, revision, startLine, endLine,
                matchLines: range.hits.filter(line => line >= startLine && line <= endLine), lines: excerpt, truncated });
        }
    }
    return context;
}
// Keep line boundaries identical to grep's split(/\r?\n/), including its final empty line.
function countMatchingLines(source, regex) {
    let firstLine = 0;
    let firstStart = 0;
    let firstEnd = 0;
    let matchingLines = 0;
    let start = 0;
    for (let line = 1;; line++) {
        const newline = source.indexOf('\n', start);
        let end = newline < 0 ? source.length : newline;
        if (newline >= 0 && source.charCodeAt(end - 1) === 13)
            end--;
        if (regex.test(source.slice(start, end))) {
            if (matchingLines === 0) {
                firstLine = line;
                firstStart = start;
                firstEnd = end;
            }
            matchingLines++;
        }
        if (newline < 0)
            return { firstLine, matchingLines, firstStart, firstEnd };
        start = newline + 1;
    }
}
async function scanFileOverview(rootDir, files, regex, coverage, page, options, findPage = false) {
    const items = [];
    let hit;
    let filesMatched = 0;
    let totalMatches = 0;
    for (const path of files.sort()) {
        options.signal?.throwIfAborted();
        const snapshot = await readScanFile(join(rootDir, path), path, coverage, options.signal, findPage);
        options.signal?.throwIfAborted();
        if (!snapshot)
            continue;
        const source = snapshot.toString('utf8');
        const { firstLine, matchingLines, firstStart, firstEnd } = countMatchingLines(source, regex);
        if (!matchingLines)
            continue;
        if (filesMatched >= page.offset && items.length < page.limit) {
            const revision = sha256Hex(snapshot);
            items.push({ path, firstLine, matchingLines, revision });
            if (findPage && page.offset === 0 && totalMatches === 0 && matchingLines === 1) {
                const line = source.slice(firstStart, firstEnd);
                const match = regex.exec(line);
                if (match)
                    hit = { path, line: firstLine, revision, ...matchExcerpt(line, match) };
            }
        }
        filesMatched++;
        totalMatches += matchingLines;
    }
    return { items, filesMatched, totalMatches, hit: totalMatches === 1 ? hit : undefined };
}
function searchFilePage(items, offset, totalFiles, options) {
    const next = offset + items.length;
    const result = { ok: true, items, nextOffset: next < totalFiles ? next : null, spilled: false };
    const maxInlineBytes = options.maxInlineBytes ?? 16384;
    const serializedBytes = Buffer.byteLength(JSON.stringify(items));
    if (serializedBytes <= maxInlineBytes || !items.length)
        return result;
    if (options.cache && options.sessionId) {
        const ref = options.cache.tryPut({
            sessionId: options.sessionId, principalId: options.principalId, ttlMs: options.ttlMs ?? 3600000,
            producerTool: 'fast_search', items, preview: `fast_search: ${items.length} files from offset ${offset}`,
        });
        if (!ref)
            return { ok: false, error: 'result-exceeds-cache-capacity', items: [] };
        options.onPageSpill?.(serializedBytes);
        return { ...result, items: previewWithinBudget(items, 15, maxInlineBytes), ref, refOffset: offset, spilled: true };
    }
    const preview = previewWithinBudget(items, items.length, maxInlineBytes);
    if (!preview.length)
        return { ok: false, error: 'row-exceeds-max-bytes', items: [] };
    const nextOffset = offset + preview.length;
    return { ...result, items: preview, nextOffset: nextOffset < totalFiles ? nextOffset : null };
}
function compileSearchPattern(query, literal, caseSensitive) {
    if (!query)
        return { error: 'pattern-required' };
    try {
        const escaped = literal ? query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') : query;
        return { regex: new RegExp(escaped, caseSensitive ? 'u' : 'iu') };
    }
    catch {
        return { error: 'invalid-regex' };
    }
}
export const MAX_FIND_PATTERN_LENGTH = 1000;
/** A unique line answers the query directly. Broader queries disclose files and retain only their page for follow-up. */
export async function findWorkspace(rootDir, params, options = {}) {
    options.signal?.throwIfAborted();
    if (typeof params.pattern !== 'string' || !params.pattern.length)
        return { ok: false, error: 'pattern-required' };
    if (params.pattern.length > MAX_FIND_PATTERN_LENGTH)
        return { ok: false, error: 'pattern-too-long' };
    const literal = params.literal ?? true;
    const caseSensitive = params.caseSensitive === true;
    const compiled = compileSearchPattern(params.pattern, literal, caseSensitive);
    if ('error' in compiled)
        return { ok: false, error: compiled.error };
    if ((params.offset !== undefined && (!Number.isSafeInteger(params.offset) || params.offset < 0)) ||
        (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit < 1))) {
        return { ok: false, error: 'invalid-search-page' };
    }
    const offset = params.offset ?? 0;
    const limit = Math.min(48, params.limit ?? 48);
    // Pin the root before the scan: a later change of workspace or junction cannot redirect a retained page.
    let workspace;
    try {
        workspace = await realpath(rootDir);
    }
    catch (error) {
        return { ok: false, error: error.code === 'ENOENT' ? 'not-found' : 'read-failed' };
    }
    const scanCoverage = new ScanCoverage();
    const scan = await selectCodeFiles(workspace, params, 8000, options.signal, {
        literalPath: true, includeHidden: params.includeHidden === true,
        onSkip: (path, reason) => scanCoverage.skip(path, reason),
    });
    options.signal?.throwIfAborted();
    if (scan.error)
        return { ok: false, error: scan.error };
    const { items, filesMatched, totalMatches, hit } = await scanFileOverview(workspace, scan.paths, compiled.regex, scanCoverage, { offset, limit }, options, true);
    const budget = Math.min(8192, options.maxInlineBytes ?? 4096);
    const coverage = scanCoverage.summary(Math.min(512, budget));
    if (coverage.complete && hit) {
        const direct = { ok: true, hit };
        if (Buffer.byteLength(JSON.stringify(direct)) <= budget)
            return direct;
    }
    const tuples = items.map(({ path, matchingLines, firstLine }) => [path, matchingLines, firstLine]);
    const files = rowsWithinBudget(tuples, budget);
    const next = offset + files.length;
    const page = { ok: true, files, filesMatched, totalMatches, nextOffset: next < filesMatched ? next : null, ...coverage };
    if (!items.length)
        return page;
    if (!files.length)
        return { ok: false, error: 'row-exceeds-max-bytes' };
    if (!options.cache || !options.sessionId)
        return { ok: false, error: 'search-reference-unavailable' };
    const ref = options.cache.tryPutFind({
        sessionId: options.sessionId, principalId: options.principalId, ttlMs: options.ttlMs ?? 3600000,
        rootDir: workspace, pattern: params.pattern, literal, caseSensitive, items: items.slice(0, files.length),
    });
    if (!ref)
        return { ok: false, error: 'result-exceeds-cache-capacity' };
    return { ...page, refId: ref.refId };
}
export async function searchWorkspace(rootDir, params, options = {}) {
    options.signal?.throwIfAborted();
    if (params.view !== undefined) {
        if (params.view !== 'files' && params.view !== 'matches')
            return { ok: false, error: 'invalid-search-view', items: [] };
        if (params.mode !== 'grep')
            return { ok: false, error: 'view-requires-grep', items: [] };
    }
    const base = resolveSafeWorkspacePath(rootDir, params.path ?? '.');
    if (!base.ok)
        return { ok: false, error: base.error, items: [] };
    const pin = params.expectedRevision;
    if (pin !== undefined) {
        if (!isFileRevision(pin))
            return { ok: false, error: 'invalid-expected-revision', items: [] };
        if (params.mode !== 'grep' || !params.path || (params.view !== undefined && params.view !== 'matches')) {
            return { ok: false, error: 'revision-requires-single-file', items: [] };
        }
    }
    const matcher = compileGlobMatcher(params.include);
    const scan = await discoverFiles(rootDir, base.relativePath, params.includeHidden === true, 8000, pin !== undefined, options.signal);
    if ('error' in scan)
        return { ok: false, error: scan.error, items: [] };
    options.signal?.throwIfAborted();
    const { files, coverage } = scan;
    const eligible = files.filter(matcher);
    if (pin !== undefined && !eligible.length)
        return { ok: false, error: 'revision-path-excluded', items: [] };
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 80)));
    if (params.mode === 'glob') {
        const sliced = eligible.slice(offset, offset + limit).map(path => ({ path }));
        const page = searchFilePage(sliced, offset, eligible.length, options);
        if (!page.ok)
            return page;
        return { ...page, mode: 'glob', totalMatches: eligible.length, filesMatched: eligible.length, ...coverage.summary() };
    }
    const compiled = compileSearchPattern(params.pattern ?? '', params.literal, params.caseSensitive);
    if ('error' in compiled)
        return { ok: false, error: compiled.error, items: [] };
    const { regex } = compiled;
    if (params.view === 'files') {
        const scan = await scanFileOverview(rootDir, eligible, regex, coverage, { offset, limit }, options);
        const page = searchFilePage(scan.items, offset, scan.filesMatched, options);
        if (!page.ok)
            return page;
        return { ...page, mode: 'grep', view: 'files', filesMatched: scan.filesMatched,
            totalMatches: scan.totalMatches, ...coverage.summary() };
    }
    const matches = [];
    const context = [];
    const requestedContext = params.contextLines ?? 0;
    const radius = Number.isFinite(requestedContext) ? Math.max(0, Math.min(MAX_CONTEXT_LINES_AROUND_MATCH, Math.floor(requestedContext))) : 0;
    const matchedFiles = new Set();
    const windowSize = options.matchPageOnly ? limit : 2000;
    const windowStart = options.matchPageOnly ? offset : Math.floor(offset / windowSize) * windowSize;
    let totalMatches = 0;
    let moreMatches = false;
    for (const relPath of eligible) {
        options.signal?.throwIfAborted();
        const buf = await readScanFile(join(rootDir, relPath), relPath, coverage, options.signal, options.matchPageOnly);
        options.signal?.throwIfAborted();
        if (!buf) {
            if (pin !== undefined)
                return { ok: false, path: relPath, error: coverage.skippedPaths[0]?.reason ?? 'binary-file', items: [] };
            continue;
        }
        if (pin !== undefined) {
            const currentRevision = sha256Hex(buf);
            if (currentRevision !== pin)
                return { ok: false, path: relPath, error: 'revision-mismatch', currentRevision, items: [] };
        }
        const lines = buf.toString('utf8').split(/\r?\n/u);
        const pagedMatchLines = [];
        for (let idx = 0; idx < lines.length; idx++) {
            const line = lines[idx];
            const hit = params.view === 'matches' ? regex.exec(line) : null;
            if (params.view === 'matches' ? !hit : !regex.test(line))
                continue;
            if (matches.length === windowSize) {
                moreMatches = true;
                coverage.reasons.add('match-limit');
                break;
            }
            matchedFiles.add(relPath);
            const index = totalMatches++;
            if (index < windowStart)
                continue;
            if (radius > 0 && index >= offset && index < offset + limit)
                pagedMatchLines.push(idx + 1);
            if (hit) {
                matches.push({ path: relPath, line: idx + 1, ...matchExcerpt(line, hit) });
            }
            else {
                const text = line.length > 240 ? line.slice(0, 240).replace(/[\uD800-\uDBFF]$/u, '') + '...' : line;
                matches.push({ path: relPath, line: idx + 1, text });
            }
        }
        if (pagedMatchLines.length > 0)
            context.push(...collectSearchContext(relPath, pin ?? sha256Hex(buf), lines, pagedMatchLines, radius));
        if (moreMatches)
            break;
    }
    const pageStart = offset - windowStart;
    const paged = matches.slice(pageStart, pageStart + limit);
    const serializedBytes = Buffer.byteLength(JSON.stringify(paged), 'utf8');
    const maxInlineBytes = options.maxInlineBytes ?? 16384;
    let ref;
    let contextRef;
    if (options.cache && options.sessionId) {
        const scope = { sessionId: options.sessionId, principalId: options.principalId, producerTool: 'fast_search', ttlMs: options.ttlMs ?? 3600000 };
        const spillContext = context.length > 0 && (serializedBytes > maxInlineBytes ||
            serializedBytes + Buffer.byteLength(JSON.stringify(context), 'utf8') > maxInlineBytes);
        const contextInput = spillContext ? {
            ...scope, items: context, preview: `fast_search: ${context.length} context excerpts for the requested match page`,
        } : undefined;
        if (serializedBytes > maxInlineBytes) {
            const matchInput = {
                ...scope, items: matches, preview: `fast_search: ${matches.length} matches from offset ${windowStart}`,
            };
            const stored = contextInput ? options.cache.tryPutPair(matchInput, contextInput) : [options.cache.tryPut(matchInput)];
            if (!stored?.[0])
                return { ok: false, error: 'result-exceeds-cache-capacity', items: [] };
            ref = stored[0];
            contextRef = stored[1];
        }
        else if (contextInput) {
            contextRef = options.cache.tryPut(contextInput);
            if (!contextRef)
                return { ok: false, error: 'result-exceeds-cache-capacity', items: [] };
        }
        if (ref || contextRef)
            options.onPageSpill?.(serializedBytes + (contextRef?.totalBytes ?? 0));
    }
    const contextOutput = radius === 0 ? {} : contextRef ? { contextRef } : { context };
    const matchView = params.view === 'matches' ? { view: 'matches' } : {};
    if (ref) {
        return {
            ok: true,
            mode: 'grep',
            totalMatches,
            filesMatched: matchedFiles.size,
            ...coverage.summary(),
            items: previewWithinBudget(paged, 15, maxInlineBytes),
            nextOffset: moreMatches ? totalMatches : null,
            refOffset: windowStart,
            ref,
            ...matchView,
            ...contextOutput,
            spilled: true,
        };
    }
    return {
        ok: true,
        mode: 'grep',
        totalMatches,
        filesMatched: matchedFiles.size,
        ...coverage.summary(),
        items: paged,
        nextOffset: moreMatches || offset + paged.length < totalMatches ? offset + paged.length : null,
        ...matchView,
        ...contextOutput,
        spilled: contextRef !== undefined,
    };
}
async function stageFileReplacement(targetPath, content, expectedRevision, checkWrite) {
    let mode;
    try {
        mode = (await stat(targetPath)).mode & 0o777;
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
        if (expectedRevision !== undefined)
            return { ok: false, error: 'not-found' };
        await mkdir(dirname(targetPath), { recursive: true });
    }
    const temporary = join(dirname(targetPath), '.nbfast-' + randomUUID() + '.tmp');
    const denied = checkWrite?.();
    if (denied)
        return { ok: false, error: denied };
    const handle = await open(temporary, 'wx', mode);
    let published = false;
    try {
        try {
            await handle.writeFile(content, 'utf8');
            if (mode !== undefined && process.platform !== 'win32')
                await handle.chmod(mode);
        }
        finally {
            await handle.close();
        }
        if (expectedRevision !== undefined) {
            let bytes;
            try {
                bytes = await readFile(targetPath);
            }
            catch (error) {
                if (error.code === 'ENOENT')
                    return { ok: false, error: 'not-found' };
                throw error;
            }
            const currentRevision = sha256Hex(bytes);
            if (currentRevision !== expectedRevision)
                return { ok: false, error: 'revision-mismatch', currentRevision };
        }
        const denied = checkWrite?.();
        if (denied)
            return { ok: false, error: denied };
        await rename(temporary, targetPath);
        published = true;
    }
    finally {
        if (!published)
            await rm(temporary, { force: true });
    }
}
/** Replace in one rename so readers see the previous file until publication. */
export async function writeFileAtomicBytes(targetPath, content) {
    await withWorkspaceWrite([targetPath], () => stageFileReplacement(targetPath, content));
}
export function buildCompactDiff(beforeText, afterText, path) {
    const a = beforeText.split(/\r?\n/u);
    const b = afterText.split(/\r?\n/u);
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix])
        prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix
        && suffix < b.length - prefix
        && a[a.length - 1 - suffix] === b[b.length - 1 - suffix])
        suffix++;
    const output = [`--- ${path}`, `+++ ${path}`];
    if (prefix === a.length && a.length === b.length) {
        output.push(beforeText === afterText ? '(no changes)' : '(line endings changed)');
        return output.join('\n');
    }
    const appendHunk = (start, beforeEnd, afterEnd) => {
        const beforeStart = beforeEnd === start ? start : start + 1;
        const afterStart = afterEnd === start ? start : start + 1;
        output.push(`@@ -${beforeStart},${beforeEnd - start} +${afterStart},${afterEnd - start} @@`);
        for (let i = start; i < beforeEnd; i++)
            output.push('- ' + a[i]);
        for (let i = start; i < afterEnd; i++)
            output.push('+ ' + b[i]);
    };
    const end = a.length - suffix;
    if (a.length !== b.length) {
        appendHunk(prefix, end, b.length - suffix);
    }
    else {
        // Aligned replacements can omit every unchanged run without an LCS matrix.
        let i = prefix;
        while (i < end) {
            const start = i;
            while (i < end && a[i] !== b[i])
                i++;
            if (i > start)
                appendHunk(start, i, i);
            while (i < end && a[i] === b[i])
                i++;
        }
    }
    return output.join('\n');
}
export async function editFilesBatch(rootDir, params, checkWrite) {
    const resolved = resolveSafeWorkspacePath(rootDir, params.path);
    if (!resolved.ok)
        return { ok: false, error: resolved.error };
    const edit = () => editCurrentFile(rootDir, params, checkWrite);
    return params.dryRun ? edit() : withWorkspaceWrite([resolved.absolutePath], edit);
}
async function editCurrentFile(rootDir, params, checkWrite) {
    const resolved = resolveSafeWorkspacePath(rootDir, params.path);
    if (!resolved.ok)
        return { ok: false, error: resolved.error };
    if (!/^[a-f0-9]{64}$/u.test(params.expectedRevision)) {
        return { ok: false, error: 'invalid-expected-revision' };
    }
    if (!Array.isArray(params.edits) || params.edits.length === 0 || params.edits.length > 100) {
        return { ok: false, error: 'invalid-edits-count' };
    }
    let buf;
    try {
        buf = await readFile(resolved.absolutePath);
    }
    catch {
        return { ok: false, error: 'not-found' };
    }
    if (isLikelyBinary(buf))
        return { ok: false, error: 'binary-file' };
    const currentRevision = sha256Hex(buf);
    if (currentRevision !== params.expectedRevision) {
        return { ok: false, error: 'revision-mismatch', currentRevision };
    }
    if (!isUtf8(buf))
        return { ok: false, error: 'invalid-utf8' };
    const original = buf.toString('utf8');
    const spans = [];
    for (let i = 0; i < params.edits.length; i++) {
        const edit = params.edits[i];
        if (!edit.oldText)
            return { ok: false, error: `edit[${i}]-empty-oldText` };
        const first = original.indexOf(edit.oldText);
        if (first < 0)
            return { ok: false, error: `edit[${i}]-not-found` };
        const second = original.indexOf(edit.oldText, first + 1);
        if (second >= 0)
            return { ok: false, error: `edit[${i}]-not-unique` };
        spans.push({ start: first, end: first + edit.oldText.length, newText: edit.newText });
    }
    spans.sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i++) {
        if (spans[i].start < spans[i - 1].end) {
            return { ok: false, error: 'overlapping-edits' };
        }
    }
    let updated = '';
    let cursor = 0;
    for (const span of spans) {
        updated += original.slice(cursor, span.start) + span.newText;
        cursor = span.end;
    }
    updated += original.slice(cursor);
    const newRevision = sha256Hex(Buffer.from(updated, 'utf8'));
    if (params.dryRun) {
        return {
            ok: true,
            dryRun: true,
            path: resolved.relativePath,
            previousRevision: currentRevision,
            nextRevision: newRevision,
            appliedEdits: spans.length,
            diff: buildCompactDiff(original, updated, resolved.relativePath),
        };
    }
    const conflict = await stageFileReplacement(resolved.absolutePath, updated, currentRevision, checkWrite);
    if (conflict)
        return { ...conflict };
    return {
        ok: true,
        dryRun: false,
        path: resolved.relativePath,
        previousRevision: currentRevision,
        revision: newRevision,
        appliedEdits: spans.length,
    };
}
export async function statFile(rootDir, relPath) {
    const resolved = resolveSafeWorkspacePath(rootDir, relPath);
    if (!resolved.ok)
        return { ok: false, error: resolved.error };
    try {
        const st = await stat(resolved.absolutePath);
        if (st.isDirectory()) {
            return { ok: true, exists: true, path: resolved.relativePath, kind: 'directory', bytes: 0, mtimeMs: st.mtimeMs };
        }
        if (!st.isFile()) {
            return { ok: true, exists: true, path: resolved.relativePath, kind: 'other', bytes: st.size, mtimeMs: st.mtimeMs };
        }
        const file = await open(resolved.absolutePath, 'r');
        try {
            const metadata = await file.stat();
            const hash = createHash('sha256');
            const chunk = Buffer.allocUnsafe(128 * 1024);
            let bytes = 0;
            let lines = 1;
            let binary = false;
            while (bytes < metadata.size) {
                const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, metadata.size - bytes), null);
                if (!bytesRead)
                    break;
                const block = chunk.subarray(0, bytesRead);
                hash.update(block);
                if (bytes < 4096)
                    binary ||= isLikelyBinary(block.subarray(0, 4096 - bytes));
                if (!binary) {
                    for (let i = 0; i < bytesRead; i++)
                        if (block[i] === 10)
                            lines++;
                }
                bytes += bytesRead;
            }
            const after = await file.stat();
            if (bytes !== metadata.size || after.size !== bytes || after.mtimeMs !== metadata.mtimeMs || after.ctimeMs !== metadata.ctimeMs) {
                return { ok: false, error: 'file-changed' };
            }
            return { ok: true, exists: true, path: resolved.relativePath, kind: 'file',
                bytes, mtimeMs: metadata.mtimeMs, binary, lines: binary ? undefined : lines, revision: hash.digest('hex') };
        }
        finally {
            await file.close();
        }
    }
    catch (error) {
        if (error?.code === 'ENOENT') {
            return { ok: true, exists: false, path: resolved.relativePath };
        }
        return { ok: false, error: 'stat-failed' };
    }
}
export async function diffPreview(rootDir, relPath, proposedContent) {
    const resolved = resolveSafeWorkspacePath(rootDir, relPath);
    if (!resolved.ok)
        return { ok: false, error: resolved.error };
    try {
        const buf = await readFile(resolved.absolutePath);
        if (isLikelyBinary(buf))
            return { ok: false, error: 'binary-file' };
        if (!isUtf8(buf))
            return { ok: false, error: 'invalid-utf8' };
        const before = buf.toString('utf8');
        return {
            ok: true,
            path: resolved.relativePath,
            currentRevision: sha256Hex(buf),
            diff: buildCompactDiff(before, proposedContent, resolved.relativePath),
        };
    }
    catch {
        return { ok: false, error: 'not-found' };
    }
}
export async function replaceAcrossFiles(rootDir, params, checkWrite) {
    if (!params.oldText)
        return { ok: false, error: 'oldText-required' };
    const base = resolveSafeWorkspacePath(rootDir, params.path ?? '.');
    if (!base.ok)
        return { ok: false, error: base.error };
    const dryRun = params.dryRun !== false;
    const matcher = compileGlobMatcher(params.include);
    const scan = await discoverFiles(rootDir, base.relativePath, false, 4000);
    if ('error' in scan)
        return { ok: false, error: scan.error };
    const { files, coverage } = scan;
    const changed = [];
    let totalReplacements = 0;
    for (const relPath of files.filter(matcher)) {
        const abs = join(rootDir, relPath);
        const replace = async () => {
            const resolved = resolveSafeWorkspacePath(rootDir, relPath);
            if (!resolved.ok)
                return { ok: false, error: resolved.error };
            const buf = await readScanFile(resolved.absolutePath, relPath, coverage);
            if (!buf)
                return;
            const text = buf.toString('utf8');
            if (!text.includes(params.oldText))
                return;
            const parts = text.split(params.oldText);
            if (!dryRun) {
                const conflict = await stageFileReplacement(resolved.absolutePath, parts.join(params.newText), sha256Hex(buf), checkWrite);
                if (conflict)
                    return conflict;
            }
            totalReplacements += parts.length - 1;
            changed.push({ path: relPath, replacements: parts.length - 1 });
        };
        const conflict = dryRun ? await replace() : await withWorkspaceWrite([abs], replace);
        if (conflict)
            return { ...conflict, ...coverage.summary(), complete: false, path: relPath, dryRun, filesChanged: changed.length, totalReplacements, files: changed.slice(0, 100) };
    }
    return {
        ok: true,
        dryRun,
        ...coverage.summary(),
        filesChanged: changed.length,
        totalReplacements,
        files: changed.slice(0, 100),
    };
}
/** CSV/TSV record scanner. Boundaries are always parsed, even for a skipped field. */
function* delimitedRows(text, delimiter, columnsForRow, decode = (start, end) => text.slice(start, end)) {
    const controls = /["\r\n]/g;
    // Use an escaped code unit so callers of the generic parser can supply a
    // punctuation separator. Separators match one code unit.
    const separator = delimiter.length === 1 ? delimiter.charCodeAt(0) : -1;
    const escaped = separator < 0 ? '' : '\\u' + separator.toString(16).padStart(4, '0');
    const tokens = new RegExp('["\r\n' + escaped + ']', 'g');
    let row = 0;
    let cells = [];
    let column = 0;
    let columns = columnsForRow?.(row);
    let keep = columns?.has(column) ?? true;
    let start = 0;
    let prefix = '';
    let hasText = false;
    let quoted = false;
    let pos = 0;
    let recordStart = 0;
    while (pos < text.length) {
        if (column === 0 && pos === start && !quoted && !hasText && columns?.size === 0) {
            // A skipped record with no quotes can jump directly to its line ending.
            controls.lastIndex = pos;
            if (!controls.test(text)) {
                yield [];
                return;
            }
            const end = controls.lastIndex - 1;
            const boundary = text.charCodeAt(end);
            if (boundary !== 34) {
                yield [];
                row++;
                columns = columnsForRow?.(row);
                keep = columns?.has(0) ?? true;
                pos = end + (boundary === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1);
                start = pos;
                recordStart = pos;
                continue;
            }
        }
        tokens.lastIndex = pos;
        if (!tokens.test(text)) {
            hasText = true;
            break;
        }
        let i = tokens.lastIndex - 1;
        if (i > pos)
            hasText = true;
        const code = text.charCodeAt(i);
        if (quoted && code === 34) {
            if (keep)
                prefix += decode(start, i);
            if (text.charCodeAt(i + 1) === 34) {
                start = ++i; // The second quote becomes part of the next literal span.
                hasText = true;
            }
            else {
                quoted = false;
                start = i + 1;
            }
        }
        else if (!quoted && code === 34 && !hasText) {
            quoted = true;
            start = i + 1;
        }
        else if (!quoted && (code === separator || code === 13 || code === 10)) {
            if (keep)
                cells[column] = prefix + decode(start, i);
            if (code === separator) {
                column++;
            }
            else {
                if (code === 13 && text.charCodeAt(i + 1) === 10)
                    i++;
                yield cells;
                cells = [];
                column = 0;
                recordStart = i + 1;
                row++;
                columns = columnsForRow?.(row);
            }
            start = i + 1;
            prefix = '';
            hasText = false;
            keep = columns?.has(column) ?? true;
        }
        else {
            hasText = true;
        }
        pos = i + 1;
    }
    if (hasText || pos > recordStart) {
        if (keep)
            cells[column] = prefix + decode(start, text.length);
        yield cells;
    }
}
/** RFC-4180 CSV/TSV parser handling quoted commas and embedded newlines. */
export function parseDelimitedTable(text, delimiter) {
    return Array.from(delimitedRows(text.replace(/^\uFEFF/u, ''), delimiter));
}
export async function readTableFile(rootDir, params, options = {}) {
    const resolved = resolveSafeWorkspacePath(rootDir, params.path);
    if (!resolved.ok)
        return { ok: false, error: resolved.error };
    let buf;
    try {
        buf = await readFile(resolved.absolutePath);
    }
    catch {
        return { ok: false, error: 'not-found' };
    }
    if (isLikelyBinary(buf))
        return { ok: false, error: 'binary-file' };
    const delimiter = params.delimiter ?? (resolved.relativePath.toLowerCase().endsWith('.tsv') ? '\t' : ',');
    if (!isUtf8(buf))
        return { ok: false, error: 'invalid-utf8' };
    if (buf.length >= 3 && buf.readUIntBE(0, 3) === 0xefbbbf)
        buf = buf.subarray(3);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
    const end = offset + limit;
    const selected = new Set();
    const skipped = new Set();
    // Match ASCII syntax at byte offsets. Only selected cells are decoded as UTF-8.
    const syntax = buf.toString('latin1');
    const decode = (start, end) => buf.toString('utf8', start, end);
    const records = delimitedRows(syntax, delimiter, row => {
        if (row === 0)
            return undefined; // Read all header names before planning the projection.
        return row > offset && row <= end ? selected : skipped;
    }, decode);
    const first = records.next();
    if (first.done) {
        return { ok: true, path: resolved.relativePath, headers: [], totalRows: 0, rows: [] };
    }
    const headers = first.value;
    const indices = new Map();
    headers.forEach((name, index) => { if (!indices.has(name))
        indices.set(name, index); });
    const wantedCols = Array.isArray(params.columns) && params.columns.length > 0
        ? params.columns.filter(name => indices.has(name))
        : headers;
    const projection = Array.from(new Set(wantedCols), name => {
        const index = indices.get(name);
        selected.add(index);
        return { name, index };
    });
    const project = (cells) => Object.fromEntries(projection.map(({ name, index }) => [name, cells[index] ?? '']));
    const sliced = [];
    let totalRows = 0;
    for (const cells of records) {
        if (totalRows >= offset && totalRows < end)
            sliced.push(project(cells));
        totalRows++;
    }
    const maxInlineBytes = options.maxInlineBytes ?? 16384;
    const bytes = Buffer.byteLength(JSON.stringify(sliced), 'utf8');
    if (bytes > maxInlineBytes && options.cache && options.sessionId) {
        // A spilled reference covers all rows. Reuse the same bytes so a concurrent
        // file change cannot mix the preview with a different table.
        function* projectedRows() {
            const allRecords = delimitedRows(syntax, delimiter, () => selected, decode);
            allRecords.next();
            for (const cells of allRecords)
                yield project(cells);
        }
        const ref = options.cache.tryPutRows({
            sessionId: options.sessionId,
            principalId: options.principalId,
            producerTool: 'fast_read_table',
            items: projectedRows(),
            ttlMs: options.ttlMs ?? 3600000,
            preview: `${resolved.relativePath}: ${totalRows} rows (${wantedCols.length} cols)`,
        });
        if (!ref)
            return { ok: false, error: 'result-exceeds-cache-capacity', rows: [], totalRows };
        options.onPageSpill?.(bytes);
        return {
            ok: true,
            path: resolved.relativePath,
            headers: wantedCols,
            totalRows,
            rows: previewWithinBudget(sliced, 10, maxInlineBytes),
            ref,
            spilled: true,
        };
    }
    return {
        ok: true,
        path: resolved.relativePath,
        headers: wantedCols,
        totalRows,
        rows: sliced,
        nextOffset: offset + sliced.length < totalRows ? offset + sliced.length : null,
        spilled: false,
    };
}
