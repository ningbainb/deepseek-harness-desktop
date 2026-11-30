import { realpath } from 'node:fs/promises'
import { selectCodeFiles } from './code-files.ts'
import { MAX_FIND_PATTERN_LENGTH, MAX_SCAN_FILE_BYTES, readFilesBatch, rowsWithinBudget, searchWorkspace } from './file-ops.ts'
import type { ResultCache } from './result-cache.ts'

export type FollowSearchParams = {
  refId: string
  index: number
  view?: 'lines' | 'matches'
  line?: number
  before?: number
  after?: number
  pattern?: string
  offset?: number
  limit?: number
}

interface FollowOptions {
  sessionId: string
  principalId?: string
  cache: ResultCache
  ttlMs?: number
  maxInlineBytes?: number
  signal?: AbortSignal
}

function within(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

export async function followSearch(rootDir: string, params: FollowSearchParams, options: FollowOptions) {
  const { cache, sessionId, principalId, signal } = options
  signal?.throwIfAborted()
  let workspace: string
  try { workspace = await realpath(rootDir) }
  catch { return { ok: false, error: 'workspace-unavailable' } as const }
  const found = cache.readFindFile({ rootDir: workspace, refId: params.refId, index: params.index, sessionId, principalId })
  if (!found.ok) return found
  const { path, firstLine, revision } = found.file
  const selection = await selectCodeFiles(workspace, { path }, 1, signal, { literalPath: true, requireFile: true })
  if (selection.error || selection.paths[0] !== path) return { ok: false, error: selection.error ?? 'not-found' } as const
  const maxInlineBytes = options.maxInlineBytes ?? 16384
  const view = params.view ?? 'lines'
  if (view === 'matches') {
    if (params.line !== undefined || params.before !== undefined || params.after !== undefined) {
      return { ok: false, error: 'line-options-require-lines-view' } as const
    }
    const offset = params.offset ?? 0
    const limit = params.limit ?? 5
    if (!within(offset, 0, Number.MAX_SAFE_INTEGER) || !within(limit, 1, 20)) {
      return { ok: false, error: 'invalid-match-page' } as const
    }
    if (params.pattern !== undefined && (typeof params.pattern !== 'string' || !params.pattern.length)) {
      return { ok: false, error: 'invalid-pattern' } as const
    }
    if (params.pattern !== undefined && params.pattern.length > MAX_FIND_PATTERN_LENGTH) {
      return { ok: false, error: 'pattern-too-long' } as const
    }
    // The existing grep path checks the digest against the same bytes it searches.
    const hits = await searchWorkspace(workspace, {
      mode: 'grep', view: 'matches', path, expectedRevision: revision, offset, limit,
      pattern: params.pattern ?? found.query.pattern, caseSensitive: found.query.caseSensitive,
      literal: params.pattern !== undefined || found.query.literal,
    }, { signal, matchPageOnly: true })
    if (!('nextOffset' in hits)) return { ok: false, path, error: hits.error } as const
    const rows = []
    for (const hit of hits.items) {
      if ('line' in hit) rows.push({ line: hit.line, column: hit.column, endColumn: hit.endColumn, text: hit.text,
        ...(hit.truncated ? { textStartColumn: hit.textStartColumn, truncated: true } : {}) })
    }
    const items = rowsWithinBudget(rows, maxInlineBytes)
    if (rows.length && !items.length) return { ok: false, error: 'row-exceeds-max-bytes', path, line: rows[0].line } as const
    const nextOffset = items.length < rows.length ? offset + items.length : hits.nextOffset
    return { ok: true, path, revision, items, nextOffset } as const
  }
  if (view !== 'lines') return { ok: false, error: 'invalid-follow-view' } as const
  if (params.offset !== undefined || params.limit !== undefined || params.pattern !== undefined) {
    return { ok: false, error: 'match-options-require-matches-view' } as const
  }
  const line = params.line ?? firstLine
  const before = params.before ?? 0
  const after = params.after ?? 0
  if (!within(line, 1, Number.MAX_SAFE_INTEGER)) return { ok: false, error: 'invalid-line' } as const
  if (!within(before, 0, 20) || !within(after, 0, 20)) return { ok: false, error: 'invalid-context' } as const

  const start = Math.max(1, line - before)
  signal?.throwIfAborted()
  const result = await readFilesBatch(workspace, [{
    path, offset: start, limit: line - start + after + 1, expectedRevision: revision, preserveLineEndings: true,
  }], { maxFileBytes: MAX_SCAN_FILE_BYTES, signal })
  signal?.throwIfAborted()
  const row = result.items[0]
  if (row.error) return { ok: false, path, error: row.error, ...(row.currentRevision ? { currentRevision: row.currentRevision } : {}) } as const
  if (row.totalLines === undefined || row.startLine === undefined || row.endLine === undefined || row.content === undefined) {
    return { ok: false, path, error: 'read-failed' } as const
  }
  if (line > row.totalLines) return { ok: false, path, error: 'line-out-of-range', totalLines: row.totalLines } as const
  const range = { path, revision, startLine: row.startLine, endLine: row.endLine }
  const exact = { ok: true, ...range, content: row.content } as const
  if (Buffer.byteLength(JSON.stringify(exact)) <= maxInlineBytes) return exact
  const ref = cache.tryPut({ sessionId, principalId, producerTool: 'fast_follow', ttlMs: options.ttlMs ?? 3600000,
    items: [{ ...range, content: row.content }] })
  if (!ref) return { ok: false, path, error: 'result-exceeds-cache-capacity' } as const
  return { ok: true, ...range, refId: ref.refId, rowIndex: 0, field: 'content' } as const
}
