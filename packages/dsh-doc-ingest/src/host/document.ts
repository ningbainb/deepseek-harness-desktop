import { type DocumentMetadata, type DocumentResult, type DocumentSelection, type ReadOptions } from '../core/types.ts'
import { cacheDocumentKey, cacheDocumentResult, readCachedDocument } from './parse-cache.ts'
import { runParseWorker } from './worker.ts'
import { openWorkspaceDocument } from './workspace.ts'

const MAX_ACTIVE_JOBS = 2
let activeJobs = 0

export async function withIngestJob<T>(task: () => Promise<T>): Promise<T> {
  if (activeJobs >= MAX_ACTIVE_JOBS) throw new Error('Document extraction is busy. Retry when the current extraction finishes.')
  activeJobs++
  try {
    return await task()
  } finally {
    activeJobs--
  }
}

export async function readDocument(
  workspacePath: string,
  path: string,
  options: ReadOptions = {},
): Promise<DocumentResult> {
  const { signal, ...selection } = options
  return withIngestJob(() => parseWorkspaceDocument(workspacePath, path, selection, false, signal))
}

export async function inspectDocument(
  workspacePath: string,
  path: string,
  options: { signal?: AbortSignal } = {},
): Promise<DocumentMetadata> {
  return withIngestJob(async () => (await parseWorkspaceDocument(workspacePath, path, {}, true, options.signal)).metadata)
}

async function parseWorkspaceDocument(
  workspace: string, path: string, selection: DocumentSelection, inspect: boolean, signal?: AbortSignal,
): Promise<DocumentResult> {
  const { format, bytes } = await openWorkspaceDocument(workspace, path, signal)
  // The original file is reread under its normal scope and link checks, so a
  // cache can never outlive the caller's access or follow a replaced source.
  const key = process.env.DSH_HOME ? cacheDocumentKey(workspace, format, bytes, selection, inspect) : undefined
  const cached = key ? await readCachedDocument(key, format) : undefined
  signal?.throwIfAborted()
  if (cached) return cached
  const result = await runParseWorker({ kind: 'document', format, bytes, selection, inspect }, { signal })
  if (key && !signal?.aborted) await cacheDocumentResult(key, result)
  signal?.throwIfAborted()
  return result
}
