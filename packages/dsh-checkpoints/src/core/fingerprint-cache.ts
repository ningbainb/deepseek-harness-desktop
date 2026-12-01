import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { VALID_OBJECT } from './git.ts'
import { writeFileAtomic } from './sdk-adapter.ts'
import { assertWorkspacePath, type GitEntry, type WorkspaceEntry } from './workspace.ts'

const MAX_BYTES = 16 * 1024 * 1024
const FINGERPRINT = /^[0-9-]+(?::[0-9-]+){6}$/u

export async function readFingerprints(
  repository: string, expectedTree: string, treeEntries: () => Promise<Map<string, GitEntry>>,
): Promise<Map<string, WorkspaceEntry> | undefined> {
  const path = join(repository, 'fingerprints-v1.json')
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) return
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    let input: unknown
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) return
      const buffer = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if ((await file.stat()).mtimeMs !== opened.mtimeMs) return
      input = JSON.parse(buffer.toString('utf8'))
    } finally { await file.close() }
    if (!input || typeof input !== 'object') return
    const { tree, rows } = input as { tree?: unknown; rows?: unknown }
    if (tree !== expectedTree || !Array.isArray(rows) || rows.length > 50_000) return
    const entries = new Map<string, WorkspaceEntry>()
    const recorded = await treeEntries()
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 4) return
      const [path, mode, id, fingerprint] = row
      if (typeof path !== 'string' || (mode !== '100644' && mode !== '100755')
        || typeof id !== 'string' || !VALID_OBJECT.test(id)
        || typeof fingerprint !== 'string' || fingerprint.length > 180 || !FINGERPRINT.test(fingerprint)
        || entries.has(path)) return
      assertWorkspacePath(path)
      const entry = recorded.get(path)
      if (entry?.id !== id || entry.mode !== mode) return
      entries.set(path, { id, mode, fingerprint })
    }
    if (entries.size === recorded.size) return entries
  } catch { return undefined }
}

export async function writeFingerprints(repository: string, tree: string, entries: ReadonlyMap<string, WorkspaceEntry>): Promise<void> {
  const rows = Array.from(entries, ([path, { mode, id, fingerprint }]) => [path, mode, id, fingerprint])
  const data = JSON.stringify({ tree, rows })
  if (Buffer.byteLength(data) > MAX_BYTES) return
  // The manifest is committed first. A failed cache write only costs a scan.
  await writeFileAtomic(join(repository, 'fingerprints-v1.json'), data, { mode: 0o600 }).catch(() => {})
}
