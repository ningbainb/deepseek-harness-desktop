import { Buffer } from 'node:buffer'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  MAX_TABLE_BYTES,
  MAX_TABLE_HEAD,
  MAX_TABLE_METRICS,
  MAX_TABLE_RESULT_GROUPS,
  type TableAnalysisError,
  type TableFormat,
  type TableAnalysisParams,
  type TableAnalysisSuccess,
} from './table-analysis-types.ts'
import { protectedPath } from './code-files.ts'
import { resolveSafeWorkspacePath } from './workspace-path.ts'

const MAX_ACTIVE_WORKERS = 2
const ANALYSIS_TIMEOUT_MS = 25_000
const TABLE_EXTENSION = /\.(csv|tsv|parquet|xlsx)$/iu
const READ_CHUNK_BYTES = 1024 * 1024
let activeWorkers = 0

function boundedInteger(value: unknown, min: number, max: number): boolean {
  return value === undefined || (Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max)
}

function validColumn(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function sameIdentity(left: { dev: bigint; ino: bigint }, right: { dev: bigint; ino: bigint }): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

async function readStableBytes(root: string, absolutePath: string, signal: AbortSignal): Promise<{ bytes: Buffer; format: TableFormat } | TableAnalysisError> {
  const target = await realpath(absolutePath)
  const verified = resolveSafeWorkspacePath(root, target)
  if (!verified.ok) return { ok: false, error: verified.error }
  if (protectedPath(verified.relativePath)) return { ok: false, error: 'protected-path' }
  const format = TABLE_EXTENSION.exec(target)?.[1]?.toLowerCase() as TableFormat | undefined
  if (!format) return { ok: false, error: 'unsupported-table-extension' }
  const pathStat = await lstat(target, { bigint: true })
  if (!pathStat.isFile()) return { ok: false, error: 'not-a-table-file' }
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
  signal.throwIfAborted()
  const file = await open(target, flags)
  try {
    const start = await file.stat({ bigint: true })
    const current = await realpath(absolutePath)
    if (!start.isFile() || !sameIdentity(start, pathStat) || relative(target, current) !== ''
      || !resolveSafeWorkspacePath(root, current).ok) return { ok: false, error: 'table-file-changed' }
    if (start.size > BigInt(MAX_TABLE_BYTES)) return { ok: false, error: 'table-size-limit' }
    const size = Number(start.size)
    const bytes = Buffer.allocUnsafeSlow(size)
    for (let offset = 0; offset < size;) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, offset, Math.min(READ_CHUNK_BYTES, size - offset), offset)
      if (bytesRead === 0) return { ok: false, error: 'table-file-changed' }
      offset += bytesRead
    }
    const end = await file.stat({ bigint: true })
    if (start.size !== end.size || start.mtimeNs !== end.mtimeNs || start.ctimeNs !== end.ctimeNs) {
      return { ok: false, error: 'table-file-changed' }
    }
    return { bytes, format }
  } finally {
    await file.close()
  }
}

function parseInWorker(bytes: Buffer, format: TableFormat, params: Omit<TableAnalysisParams, 'path'>, signal: AbortSignal) {
  signal.throwIfAborted()
  const url = new URL(import.meta.url.endsWith('.ts') ? './table-analysis-worker.ts' : './table-analysis-worker.js', import.meta.url)
  const worker = new Worker(url, {
    workerData: { bytes, format, params },
    transferList: [bytes.buffer as ArrayBuffer],
    execArgv: [],
    env: {},
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 3 },
  })
  worker.stdout.resume()
  worker.stderr.resume()
  let rejectOnAbort: (() => void) | undefined
  return new Promise<TableAnalysisSuccess | TableAnalysisError>((resolve, reject) => {
    rejectOnAbort = () => reject(signal.reason)
    signal.addEventListener('abort', rejectOnAbort, { once: true })
    if (signal.aborted) rejectOnAbort()
    worker.once('message', resolve)
    worker.once('error', () => resolve({ ok: false, error: 'table-analysis-failed' }))
    worker.once('exit', () => resolve({ ok: false, error: 'table-analysis-failed' }))
  }).finally(async () => {
    if (rejectOnAbort) signal.removeEventListener('abort', rejectOnAbort)
    // The DuckDB instance lives only for this job, including on abort or timeout.
    await worker.terminate()
  })
}

export async function analyzeTableFile(
  root: string, params: TableAnalysisParams, signal?: AbortSignal,
): Promise<TableAnalysisError | (TableAnalysisSuccess & { path: string })> {
  signal?.throwIfAborted()
  if (typeof params?.path !== 'string' || params.path.length === 0 || params.path.length > 4096
    || /[:\u0000-\u001F]/u.test(params.path) || isAbsolute(params.path)) return { ok: false as const, error: 'invalid-path' }
  if (!TABLE_EXTENSION.test(params.path)) return { ok: false as const, error: 'unsupported-table-extension' }
  if (Object.keys(params).some(key => !['path', 'columns', 'groupBy', 'head', 'groupLimit'].includes(key))
    || (params.columns !== undefined && (!Array.isArray(params.columns) || params.columns.length > MAX_TABLE_METRICS || !Array.from(params.columns).every(validColumn)))
    || (params.groupBy !== undefined && !validColumn(params.groupBy))
    || !boundedInteger(params.head, 0, MAX_TABLE_HEAD) || !boundedInteger(params.groupLimit, 1, MAX_TABLE_RESULT_GROUPS)) {
    return { ok: false as const, error: 'invalid-table-analysis-parameters' }
  }
  const resolved = resolveSafeWorkspacePath(root, params.path)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  if (protectedPath(resolved.relativePath)) return { ok: false, error: 'protected-path' }
  if (activeWorkers >= MAX_ACTIVE_WORKERS) return { ok: false as const, error: 'table-analysis-busy' }
  activeWorkers++
  const timeout = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS)
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  try {
    const input = await readStableBytes(root, resolved.absolutePath, combined)
    if ('error' in input) return input
    const { columns, groupBy, head, groupLimit } = params
    const result = await parseInWorker(input.bytes, input.format, { columns, groupBy, head, groupLimit }, combined)
    combined.throwIfAborted()
    return result.ok ? { ...result, path: resolved.relativePath } : result
  } catch (error) {
    signal?.throwIfAborted()
    return { ok: false as const, error: timeout.aborted ? 'table-analysis-timeout'
      : (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? 'not-found' : 'table-analysis-failed' }
  } finally {
    activeWorkers--
  }
}
