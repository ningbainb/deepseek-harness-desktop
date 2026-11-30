import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

/** Recheck standing Host permission before staging or publishing queued changes. */
export type WorkspaceWriteCheck = (purpose?: 'rollback') => string | undefined

const pending = new Map<string, Promise<unknown>>()

function writeKey(path: string): string {
  let absolute = resolve(path)
  try { absolute = realpathSync.native(absolute) }
  catch { /* A missing target is reported by the operation. */ }
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/** Reserve all paths together so batches that share a target observe each other in invocation order. */
export async function withWorkspaceWrite<T>(targets: readonly string[], write: () => Promise<T>): Promise<T> {
  const keys = new Set(targets.map(writeKey))
  const predecessors = new Set([...keys].map(key => pending.get(key)))
  const run = Promise.allSettled(predecessors).then(write)
  for (const key of keys) pending.set(key, run)
  try {
    return await run
  } finally {
    for (const key of keys) if (pending.get(key) === run) pending.delete(key)
  }
}
