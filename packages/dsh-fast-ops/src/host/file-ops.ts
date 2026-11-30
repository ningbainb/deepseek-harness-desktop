import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ResultCache, StorageReference } from './result-cache.ts'
import { isLikelyBinary, resolveSafeWorkspacePath, sha256Hex } from './workspace-path.ts'
import { withWorkspaceWrite, type WorkspaceWriteCheck } from './workspace-writes.ts'

const DEFAULT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'lib', '.next', 'target'])

export interface ReadRangeRequest {
  path: string
  offset?: number
  limit?: number
}

export interface ReadBatchItemResult {
  path: string
  revision?: string
  totalLines?: number
  startLine?: number
  endLine?: number
  truncated?: boolean
  content?: string
  error?: string
}

const LINE_INDEX_STRIDE = 256

function indexReadSnapshot(bytes: Buffer) {
  const checkpoints = [0]
  let totalLines = 1
  for (let offset = 0; offset < bytes.length; offset++) {
    if (bytes[offset] !== 10) continue
    if (totalLines % LINE_INDEX_STRIDE === 0) checkpoints.push(offset + 1)
    totalLines++
  }
  return { bytes, checkpoints, totalLines, revision: sha256Hex(bytes) }
}

type ReadSnapshot = ReturnType<typeof indexReadSnapshot>

/** Seek from the closest indexed line, without allocating strings for unrequested lines. */
function lineByteOffset(file: ReadSnapshot, lineIndex: number): number {
  if (lineIndex >= file.totalLines) return file.bytes.length
  const block = Math.floor(lineIndex / LINE_INDEX_STRIDE)
  let offset = file.checkpoints[block] ?? 0
  for (let line = block * LINE_INDEX_STRIDE; line < lineIndex; line++) {
    offset = file.bytes.indexOf(10, offset) + 1
  }
  return offset
}

export async function readFilesBatch(
  rootDir: string,
  files: readonly ReadRangeRequest[],
  options: {
    sessionId?: string
    principalId?: string
    maxInlineBytes?: number
    ttlMs?: number
    cache?: ResultCache
  } = {},
): Promise<{ items: ReadBatchItemResult[]; ref?: StorageReference; spilled: boolean; error?: string }> {
  const capped = files.slice(0, 32)
  const resolvedPaths = new Map<string, ReturnType<typeof resolveSafeWorkspacePath>>()
  const snapshots = new Map<string, Promise<ReadSnapshot | undefined>>()
  const results: ReadBatchItemResult[] = await Promise.all(
    capped.map(async (item) => {
      let resolved = resolvedPaths.get(item.path)
      if (!resolved) {
        resolved = resolveSafeWorkspacePath(rootDir, item.path)
        resolvedPaths.set(item.path, resolved)
      }
      if (!resolved.ok) return { path: item.path, error: resolved.error }
      try {
        let snapshot = snapshots.get(resolved.absolutePath)
        if (!snapshot) {
          snapshot = readFile(resolved.absolutePath).then(bytes => isLikelyBinary(bytes) ? undefined : indexReadSnapshot(bytes))
          snapshots.set(resolved.absolutePath, snapshot)
        }
        const file = await snapshot
        if (!file) return { path: resolved.relativePath, error: 'binary-file' }
        const offset = Math.max(1, Math.floor(item.offset ?? 1))
        const limit = Math.max(1, Math.min(2000, Math.floor(item.limit ?? 200)))
        const startIdx = Math.min(file.totalLines, offset - 1)
        const endIdx = Math.min(file.totalLines, startIdx + limit)
        let endByte = lineByteOffset(file, endIdx)
        if (endIdx < file.totalLines) {
          endByte-- // Exclude the last selected line's terminator from the returned range.
          if (file.bytes[endByte - 1] === 13) endByte--
        }
        const content = file.bytes.toString('utf8', lineByteOffset(file, startIdx), endByte).replaceAll('\r\n', '\n')
        return {
          path: resolved.relativePath,
          revision: file.revision,
          totalLines: file.totalLines,
          startLine: startIdx + 1,
          endLine: endIdx,
          truncated: endIdx < file.totalLines,
          content,
        }
      } catch (error) {
        return {
          path: resolved.relativePath,
          error: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not-found' : 'read-failed',
        }
      }
    }),
  )

  const maxInlineBytes = options.maxInlineBytes ?? 16384
  const serializedBytes = Buffer.byteLength(JSON.stringify(results), 'utf8')
  if (serializedBytes > maxInlineBytes && options.cache && options.sessionId) {
    const ref = options.cache.tryPut({
      sessionId: options.sessionId,
      principalId: options.principalId,
      producerTool: 'fast_read_files',
      items: results as unknown as Record<string, unknown>[],
      ttlMs: options.ttlMs ?? 3600000,
      preview: `fast_read_files: ${results.length} files (${serializedBytes} bytes) spilled to cache`,
    })
    return {
      items: results.map(({ content: _omit, ...summary }) => ({
        ...summary,
        truncated: true,
      })),
      ...(ref ? { ref, spilled: true } : { error: 'result-exceeds-cache-capacity', spilled: false }),
    }
  }
  return { items: results, spilled: false }
}

function globToRegExp(glob: string): RegExp {
  let out = '^'
  let i = 0
  const normalized = glob.replaceAll('\\', '/').replace(/^\.\//u, '')
  while (i < normalized.length) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 3
          continue
        }
        out += '.*'
        i += 2
        continue
      }
      out += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      i += 1
      continue
    }
    out += ch.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    i += 1
  }
  out += '$'
  return new RegExp(out, 'u')
}

function compileGlobMatcher(patterns?: readonly string[]) {
  if (!patterns || patterns.length === 0) return () => true
  const positives: RegExp[] = []
  const negatives: RegExp[] = []
  for (const raw of patterns) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('!')) negatives.push(globToRegExp(trimmed.slice(1)))
    else positives.push(globToRegExp(trimmed))
  }
  return (relPath: string) => {
    if (negatives.some(re => re.test(relPath))) return false
    return positives.length === 0 || positives.some(re => re.test(relPath))
  }
}

async function walkFiles(
  rootDir: string,
  baseRel: string,
  includeHidden: boolean,
  maxScanFiles: number,
  out: string[],
): Promise<void> {
  if (out.length >= maxScanFiles) return
  const absDir = baseRel === '.' ? rootDir : join(rootDir, baseRel)
  let entries
  try {
    entries = await readdir(absDir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (out.length >= maxScanFiles) break
    if (!includeHidden && entry.name.startsWith('.')) continue
    if (entry.isSymbolicLink()) continue
    const rel = baseRel === '.' ? entry.name : `${baseRel}/${entry.name}`
    if (entry.isDirectory()) {
      if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue
      await walkFiles(rootDir, rel, includeHidden, maxScanFiles, out)
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
}

export interface SearchWorkspaceParams {
  mode: 'glob' | 'grep'
  path?: string
  include?: readonly string[]
  pattern?: string
  literal?: boolean
  caseSensitive?: boolean
  includeHidden?: boolean
  offset?: number
  limit?: number
  contextLines?: number
}

type SearchContext = {
  path: string
  revision: string
  startLine: number
  endLine: number
  matchLines: number[]
  lines: string[]
  truncated: boolean
}

const MAX_CONTEXT_LINES_AROUND_MATCH = 5
const MAX_CONTEXT_BLOCK_LINES = 16
const MAX_CONTEXT_LINE_LENGTH = 240

export function collectSearchContext(
  path: string,
  revision: string,
  lines: readonly string[],
  matchLines: readonly number[],
  radius: number,
): SearchContext[] {
  const ranges: Array<{ start: number; end: number; hits: number[] }> = []
  for (const line of matchLines) {
    const start = Math.max(1, line - radius)
    const end = Math.min(lines.length, line + radius)
    const previous = ranges.at(-1)
    if (previous && start <= previous.end + 1) {
      previous.end = Math.max(previous.end, end)
      previous.hits.push(line)
    } else {
      ranges.push({ start, end, hits: [line] })
    }
  }
  const context: SearchContext[] = []
  for (const range of ranges) {
    for (let startLine = range.start; startLine <= range.end; startLine += MAX_CONTEXT_BLOCK_LINES) {
      const endLine = Math.min(range.end, startLine + MAX_CONTEXT_BLOCK_LINES - 1)
      const original = lines.slice(startLine - 1, endLine)
      let truncated = false
      const excerpt = original.map(line => {
        if (line.length <= MAX_CONTEXT_LINE_LENGTH) return line
        truncated = true
        return line.slice(0, MAX_CONTEXT_LINE_LENGTH).replace(/[\uD800-\uDBFF]$/u, '') + '…'
      })
      context.push({ path, revision, startLine, endLine,
        matchLines: range.hits.filter(line => line >= startLine && line <= endLine), lines: excerpt, truncated })
    }
  }
  return context
}

export async function searchWorkspace(
  rootDir: string,
  params: SearchWorkspaceParams,
  options: {
    sessionId?: string
    principalId?: string
    maxInlineBytes?: number
    ttlMs?: number
    cache?: ResultCache
  } = {},
) {
  const base = resolveSafeWorkspacePath(rootDir, params.path ?? '.')
  if (!base.ok) return { ok: false, error: base.error, items: [] }

  const matcher = compileGlobMatcher(params.include)
  const discovered: string[] = []
  await walkFiles(rootDir, base.relativePath, params.includeHidden === true, 8000, discovered)
  const eligible = discovered.filter(matcher)

  const offset = Math.max(0, Math.floor(params.offset ?? 0))
  const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 80)))

  if (params.mode === 'glob') {
    const sliced = eligible.slice(offset, offset + limit).map(path => ({ path }))
    return {
      ok: true,
      mode: 'glob' as const,
      totalMatches: eligible.length,
      filesMatched: eligible.length,
      items: sliced,
      nextOffset: offset + sliced.length < eligible.length ? offset + sliced.length : null,
      spilled: false,
    }
  }

  const query = params.pattern ?? ''
  if (!query) return { ok: false, error: 'pattern-required', items: [] }
  let regex: RegExp
  try {
    const escaped = params.literal ? query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') : query
    regex = new RegExp(escaped, params.caseSensitive ? 'u' : 'iu')
  } catch {
    return { ok: false, error: 'invalid-regex', items: [] }
  }

  const matches: Array<{ path: string; line: number; text: string }> = []
  const context: SearchContext[] = []
  const requestedContext = params.contextLines ?? 0
  const radius = Number.isFinite(requestedContext) ? Math.max(0, Math.min(MAX_CONTEXT_LINES_AROUND_MATCH, Math.floor(requestedContext))) : 0
  const matchedFiles = new Set<string>()
  const maxCollected = 2000

  for (const relPath of eligible) {
    if (matches.length >= maxCollected) break
    let buf: Uint8Array
    try {
      buf = await readFile(join(rootDir, relPath))
    } catch {
      continue
    }
    if (buf.byteLength > 2 * 1024 * 1024 || isLikelyBinary(buf)) continue
    const lines = Buffer.from(buf).toString('utf8').split(/\r?\n/u)
    const pagedMatchLines: number[] = []
    for (let idx = 0; idx < lines.length; idx++) {
      if (!regex.test(lines[idx])) continue
      matchedFiles.add(relPath)
      if (radius > 0 && matches.length >= offset && matches.length < offset + limit) pagedMatchLines.push(idx + 1)
      const snippet = lines[idx].length > 240 ? `${lines[idx].slice(0, 240)}...` : lines[idx]
      matches.push({ path: relPath, line: idx + 1, text: snippet })
      if (matches.length >= maxCollected) break
    }
    if (pagedMatchLines.length > 0) context.push(...collectSearchContext(relPath, sha256Hex(buf), lines, pagedMatchLines, radius))
  }

  const paged = matches.slice(offset, offset + limit)
  const serializedBytes = Buffer.byteLength(JSON.stringify(paged), 'utf8')
  const maxInlineBytes = options.maxInlineBytes ?? 16384
  let ref: StorageReference | undefined
  let contextRef: StorageReference | undefined
  if (options.cache && options.sessionId) {
    const scope = { sessionId: options.sessionId, principalId: options.principalId, producerTool: 'fast_search', ttlMs: options.ttlMs ?? 3600000 }
    const spillContext = context.length > 0 && (serializedBytes > maxInlineBytes ||
      serializedBytes + Buffer.byteLength(JSON.stringify(context), 'utf8') > maxInlineBytes)
    const contextInput = spillContext ? {
      ...scope, items: context, preview: `fast_search: ${context.length} context excerpts for the requested match page`,
    } : undefined
    if (serializedBytes > maxInlineBytes) {
      const matchInput = {
        ...scope, items: matches, preview: `fast_search: ${matches.length} matches across ${matchedFiles.size} files`,
      }
      const stored = contextInput ? options.cache.tryPutPair(matchInput, contextInput) : [options.cache.tryPut(matchInput)]
      if (!stored?.[0]) return { ok: false, error: 'result-exceeds-cache-capacity', items: [] }
      ref = stored[0]
      contextRef = stored[1]
    } else if (contextInput) {
      contextRef = options.cache.tryPut(contextInput)
      if (!contextRef) return { ok: false, error: 'result-exceeds-cache-capacity', items: [] }
    }
  }
  const contextOutput = radius === 0 ? {} : contextRef ? { contextRef } : { context }
  if (ref) {
    return {
      ok: true,
      mode: 'grep' as const,
      totalMatches: matches.length,
      filesMatched: matchedFiles.size,
      items: paged.slice(0, 15),
      nextOffset: null,
      ref,
      ...contextOutput,
      spilled: true,
    }
  }

  return {
    ok: true,
    mode: 'grep' as const,
    totalMatches: matches.length,
    filesMatched: matchedFiles.size,
    items: paged,
    nextOffset: offset + paged.length < matches.length ? offset + paged.length : null,
    ...contextOutput,
    spilled: contextRef !== undefined,
  }
}

type WriteConflict = { ok: false; error: string; currentRevision?: string }

async function stageFileReplacement(
  targetPath: string, content: string, expectedRevision?: string, checkWrite?: WorkspaceWriteCheck,
): Promise<WriteConflict | undefined> {
  let mode: number | undefined
  try { mode = (await stat(targetPath)).mode & 0o777 }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (expectedRevision !== undefined) return { ok: false, error: 'not-found' }
    await mkdir(dirname(targetPath), { recursive: true })
  }

  const temporary = join(dirname(targetPath), '.dsh-fast-ops-' + randomUUID() + '.tmp')
  const denied = checkWrite?.()
  if (denied) return { ok: false, error: denied }
  const handle = await open(temporary, 'wx', mode)
  let published = false
  try {
    try {
      await handle.writeFile(content, 'utf8')
      if (mode !== undefined && process.platform !== 'win32') await handle.chmod(mode)
    } finally { await handle.close() }
    if (expectedRevision !== undefined) {
      let bytes: Buffer
      try { bytes = await readFile(targetPath) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, error: 'not-found' }
        throw error
      }
      const currentRevision = sha256Hex(bytes)
      if (currentRevision !== expectedRevision) return { ok: false, error: 'revision-mismatch', currentRevision }
    }
    const denied = checkWrite?.()
    if (denied) return { ok: false, error: denied }
    await rename(temporary, targetPath)
    published = true
  } finally {
    if (!published) await rm(temporary, { force: true })
  }
}

/** Replace in one rename so readers see the previous file until publication. */
export async function writeFileAtomicBytes(targetPath: string, content: string): Promise<void> {
  await withWorkspaceWrite([targetPath], () => stageFileReplacement(targetPath, content))
}

export function buildCompactDiff(beforeText: string, afterText: string, path: string): string {
  const a = beforeText.split(/\r?\n/u)
  const b = afterText.split(/\r?\n/u)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) suffix++
  if (prefix === a.length && a.length === b.length) return `--- ${path}\n+++ ${path}\n(no changes)`
  const removed = a.slice(prefix, a.length - suffix).map(line => `- ${line}`)
  const added = b.slice(prefix, b.length - suffix).map(line => `+ ${line}`)
  return [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
    ...removed,
    ...added,
  ].join('\n')
}

export interface EditReplacement {
  oldText: string
  newText: string
}

interface EditFileParams {
  path: string
  expectedRevision: string
  edits: readonly EditReplacement[]
  dryRun?: boolean
}

export async function editFilesBatch(rootDir: string, params: EditFileParams, checkWrite?: WorkspaceWriteCheck) {
  const resolved = resolveSafeWorkspacePath(rootDir, params.path)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  const edit = () => editCurrentFile(rootDir, params, checkWrite)
  return params.dryRun ? edit() : withWorkspaceWrite([resolved.absolutePath], edit)
}

async function editCurrentFile(rootDir: string, params: EditFileParams, checkWrite?: WorkspaceWriteCheck) {
  const resolved = resolveSafeWorkspacePath(rootDir, params.path)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  if (!/^[a-f0-9]{64}$/u.test(params.expectedRevision)) {
    return { ok: false, error: 'invalid-expected-revision' }
  }
  if (!Array.isArray(params.edits) || params.edits.length === 0 || params.edits.length > 100) {
    return { ok: false, error: 'invalid-edits-count' }
  }

  let buf: Uint8Array
  try {
    buf = await readFile(resolved.absolutePath)
  } catch {
    return { ok: false, error: 'not-found' }
  }
  if (isLikelyBinary(buf)) return { ok: false, error: 'binary-file' }
  const currentRevision = sha256Hex(buf)
  if (currentRevision !== params.expectedRevision) {
    return { ok: false, error: 'revision-mismatch', currentRevision }
  }

  const original = Buffer.from(buf).toString('utf8')
  const spans: Array<{ start: number; end: number; newText: string }> = []
  for (let i = 0; i < params.edits.length; i++) {
    const edit = params.edits[i]
    if (!edit.oldText) return { ok: false, error: `edit[${i}]-empty-oldText` }
    const first = original.indexOf(edit.oldText)
    if (first < 0) return { ok: false, error: `edit[${i}]-not-found` }
    const second = original.indexOf(edit.oldText, first + 1)
    if (second >= 0) return { ok: false, error: `edit[${i}]-not-unique` }
    spans.push({ start: first, end: first + edit.oldText.length, newText: edit.newText })
  }

  spans.sort((a, b) => a.start - b.start)
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) {
      return { ok: false, error: 'overlapping-edits' }
    }
  }

  let updated = ''
  let cursor = 0
  for (const span of spans) {
    updated += original.slice(cursor, span.start) + span.newText
    cursor = span.end
  }
  updated += original.slice(cursor)

  const newRevision = sha256Hex(Buffer.from(updated, 'utf8'))
  if (params.dryRun) {
    return {
      ok: true,
      dryRun: true,
      path: resolved.relativePath,
      previousRevision: currentRevision,
      nextRevision: newRevision,
      appliedEdits: spans.length,
      diff: buildCompactDiff(original, updated, resolved.relativePath),
    }
  }

  const conflict = await stageFileReplacement(resolved.absolutePath, updated, currentRevision, checkWrite)
  if (conflict) return { ...conflict }
  return {
    ok: true,
    dryRun: false,
    path: resolved.relativePath,
    previousRevision: currentRevision,
    revision: newRevision,
    appliedEdits: spans.length,
  }
}

export async function statFile(rootDir: string, relPath: string) {
  const resolved = resolveSafeWorkspacePath(rootDir, relPath)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  try {
    const st = await stat(resolved.absolutePath)
    if (st.isDirectory()) {
      return { ok: true, exists: true, path: resolved.relativePath, kind: 'directory', bytes: 0, mtimeMs: st.mtimeMs }
    }
    if (!st.isFile()) {
      return { ok: true, exists: true, path: resolved.relativePath, kind: 'other', bytes: st.size, mtimeMs: st.mtimeMs }
    }
    const buf = await readFile(resolved.absolutePath)
    const binary = isLikelyBinary(buf)
    const lines = binary ? undefined : Buffer.from(buf).toString('utf8').split(/\r?\n/u).length
    return {
      ok: true,
      exists: true,
      path: resolved.relativePath,
      kind: 'file',
      bytes: st.size,
      mtimeMs: st.mtimeMs,
      binary,
      lines,
      revision: sha256Hex(buf),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, exists: false, path: resolved.relativePath }
    }
    return { ok: false, error: 'stat-failed' }
  }
}

export async function diffPreview(rootDir: string, relPath: string, proposedContent: string) {
  const resolved = resolveSafeWorkspacePath(rootDir, relPath)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  try {
    const buf = await readFile(resolved.absolutePath)
    if (isLikelyBinary(buf)) return { ok: false, error: 'binary-file' }
    const before = Buffer.from(buf).toString('utf8')
    return {
      ok: true,
      path: resolved.relativePath,
      currentRevision: sha256Hex(buf),
      diff: buildCompactDiff(before, proposedContent, resolved.relativePath),
    }
  } catch {
    return { ok: false, error: 'not-found' }
  }
}

export async function replaceAcrossFiles(
  rootDir: string,
  params: {
    oldText: string
    newText: string
    include?: readonly string[]
    path?: string
    dryRun?: boolean
  },
  checkWrite?: WorkspaceWriteCheck,
) {
  if (!params.oldText) return { ok: false, error: 'oldText-required' }
  const base = resolveSafeWorkspacePath(rootDir, params.path ?? '.')
  if (!base.ok) return { ok: false, error: base.error }

  const dryRun = params.dryRun !== false
  const matcher = compileGlobMatcher(params.include)
  const files: string[] = []
  await walkFiles(rootDir, base.relativePath, false, 4000, files)

  const changed: Array<{ path: string; replacements: number }> = []
  let totalReplacements = 0

  for (const relPath of files.filter(matcher)) {
    const abs = join(rootDir, relPath)
    const replace = async () => {
      const resolved = resolveSafeWorkspacePath(rootDir, relPath)
      if (!resolved.ok) return { ok: false as const, error: resolved.error }
      let buf: Buffer
      try { buf = await readFile(resolved.absolutePath) }
      catch { return }
      if (buf.byteLength > 2 * 1024 * 1024 || isLikelyBinary(buf)) return
      const text = buf.toString('utf8')
      if (!text.includes(params.oldText)) return
      const parts = text.split(params.oldText)
      if (!dryRun) {
        const conflict = await stageFileReplacement(resolved.absolutePath, parts.join(params.newText), sha256Hex(buf), checkWrite)
        if (conflict) return conflict
      }
      totalReplacements += parts.length - 1
      changed.push({ path: relPath, replacements: parts.length - 1 })
    }
    const conflict = dryRun ? await replace() : await withWorkspaceWrite([abs], replace)
    if (conflict) return { ...conflict, path: relPath, dryRun, filesChanged: changed.length, totalReplacements, files: changed.slice(0, 100) }
  }

  return {
    ok: true,
    dryRun,
    filesChanged: changed.length,
    totalReplacements,
    files: changed.slice(0, 100),
  }
}

/** CSV/TSV record scanner. Boundaries are always parsed, even for a skipped field. */
function* delimitedRows(
  text: string,
  delimiter: string,
  columnsForRow?: (row: number) => ReadonlySet<number> | undefined,
  decode = (start: number, end: number) => text.slice(start, end),
): Generator<string[], void> {
  const controls = /["\r\n]/g
  // Use an escaped code unit so callers of the generic parser can supply a
  // punctuation separator. Separators match one code unit.
  const separator = delimiter.length === 1 ? delimiter.charCodeAt(0) : -1
  const escaped = separator < 0 ? '' : '\\u' + separator.toString(16).padStart(4, '0')
  const tokens = new RegExp('["\r\n' + escaped + ']', 'g')
  let row = 0
  let cells: string[] = []
  let column = 0
  let columns = columnsForRow?.(row)
  let keep = columns?.has(column) ?? true
  let start = 0
  let prefix = ''
  let hasText = false
  let quoted = false

  let pos = 0
  while (pos < text.length) {
    if (column === 0 && pos === start && !quoted && !hasText && columns?.size === 0) {
      // A skipped record with no quotes can jump directly to its line ending.
      controls.lastIndex = pos
      if (!controls.test(text)) { yield []; return }
      const end = controls.lastIndex - 1
      const boundary = text.charCodeAt(end)
      if (boundary !== 34) {
        yield []
        row++
        columns = columnsForRow?.(row)
        keep = columns?.has(0) ?? true
        pos = end + (boundary === 13 && text.charCodeAt(end + 1) === 10 ? 2 : 1)
        start = pos
        continue
      }
    }
    tokens.lastIndex = pos
    if (!tokens.test(text)) { hasText = true; break }
    let i = tokens.lastIndex - 1
    if (i > pos) hasText = true
    const code = text.charCodeAt(i)
    if (quoted && code === 34) {
      if (keep) prefix += decode(start, i)
      if (text.charCodeAt(i + 1) === 34) {
        start = ++i // The second quote becomes part of the next literal span.
        hasText = true
      } else {
        quoted = false
        start = i + 1
      }
    } else if (!quoted && code === 34 && !hasText) {
      quoted = true
      start = i + 1
    } else if (!quoted && (code === separator || code === 13 || code === 10)) {
      if (keep) cells[column] = prefix + decode(start, i)
      if (code === separator) {
        column++
      } else {
        if (code === 13 && text.charCodeAt(i + 1) === 10) i++
        yield cells
        cells = []
        column = 0
        row++
        columns = columnsForRow?.(row)
      }
      start = i + 1
      prefix = ''
      hasText = false
      keep = columns?.has(column) ?? true
    } else {
      hasText = true
    }
    pos = i + 1
  }
  if (hasText || column > 0) {
    if (keep) cells[column] = prefix + decode(start, text.length)
    yield cells
  }
}

/** RFC-4180 CSV/TSV parser handling quoted commas and embedded newlines. */
export function parseDelimitedTable(text: string, delimiter: string): string[][] {
  return Array.from(delimitedRows(text, delimiter))
}

export async function readTableFile(
  rootDir: string,
  params: {
    path: string
    delimiter?: ',' | '\t'
    offset?: number
    limit?: number
    columns?: readonly string[]
  },
  options: {
    sessionId?: string
    principalId?: string
    maxInlineBytes?: number
    ttlMs?: number
    cache?: ResultCache
  } = {},
) {
  const resolved = resolveSafeWorkspacePath(rootDir, params.path)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  let buf: Buffer
  try {
    buf = await readFile(resolved.absolutePath)
  } catch {
    return { ok: false, error: 'not-found' }
  }
  if (isLikelyBinary(buf)) return { ok: false, error: 'binary-file' }

  const delimiter = params.delimiter ?? (resolved.relativePath.toLowerCase().endsWith('.tsv') ? '\t' : ',')
  const offset = Math.max(0, Math.floor(params.offset ?? 0))
  const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)))
  const end = offset + limit
  const selected = new Set<number>()
  const skipped = new Set<number>()
  // Match ASCII syntax at byte offsets. Only selected cells are decoded as UTF-8.
  const syntax = buf.toString('latin1')
  const decode = (start: number, end: number) => buf.toString('utf8', start, end)
  const records = delimitedRows(syntax, delimiter, row => {
    if (row === 0) return undefined // Read all header names before planning the projection.
    return row > offset && row <= end ? selected : skipped
  }, decode)
  const first = records.next()
  if (first.done) {
    return { ok: true, path: resolved.relativePath, headers: [], totalRows: 0, rows: [] }
  }
  const headers = first.value
  const indices = new Map<string, number>()
  headers.forEach((name, index) => { if (!indices.has(name)) indices.set(name, index) })
  const wantedCols = Array.isArray(params.columns) && params.columns.length > 0
    ? params.columns.filter(name => indices.has(name))
    : headers
  const projection = Array.from(new Set(wantedCols), name => {
    const index = indices.get(name)!
    selected.add(index)
    return { name, index }
  })
  const project = (cells: string[]): Record<string, string> =>
    Object.fromEntries(projection.map(({ name, index }) => [name, cells[index] ?? '']))

  const sliced: Record<string, string>[] = []
  let totalRows = 0
  for (const cells of records) {
    if (totalRows >= offset && totalRows < end) sliced.push(project(cells))
    totalRows++
  }

  const maxInlineBytes = options.maxInlineBytes ?? 16384
  const bytes = Buffer.byteLength(JSON.stringify(sliced), 'utf8')
  if (bytes > maxInlineBytes && options.cache && options.sessionId) {
    // A spilled reference covers all rows. Reuse the same bytes so a concurrent
    // file change cannot mix the preview with a different table.
    const allRecords = delimitedRows(syntax, delimiter, () => selected, decode)
    allRecords.next()
    const dataRows = Array.from(allRecords, project)
    const ref = options.cache.tryPut({
      sessionId: options.sessionId,
      principalId: options.principalId,
      producerTool: 'fast_read_table',
      items: dataRows,
      ttlMs: options.ttlMs ?? 3600000,
      preview: `${resolved.relativePath}: ${totalRows} rows (${wantedCols.length} cols)`,
    })
    if (!ref) return { ok: false, error: 'result-exceeds-cache-capacity', rows: [], totalRows }
    return {
      ok: true,
      path: resolved.relativePath,
      headers: wantedCols,
      totalRows,
      rows: sliced.slice(0, 10),
      ref,
      spilled: true,
    }
  }

  return {
    ok: true,
    path: resolved.relativePath,
    headers: wantedCols,
    totalRows,
    rows: sliced,
    nextOffset: offset + sliced.length < totalRows ? offset + sliced.length : null,
    spilled: false,
  }
}
