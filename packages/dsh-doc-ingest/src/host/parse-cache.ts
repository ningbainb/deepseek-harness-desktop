import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { DocumentFormat, DocumentResult, DocumentSelection } from '../core/types.ts'

const DIRECTORY = 'document-parse-cache-v1'
const CACHE_MAX_ENTRY = 2 * 1024 * 1024
const CACHE_MAX_TOTAL = 12 * 1024 * 1024
const CACHE_MAX_ITEMS = 48
const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000
const ENTRY_NAME = /^[a-f0-9]{64}\.json$/u
let writes = Promise.resolve()

export function cacheDocumentKey(
  workspace: string,
  format: DocumentFormat,
  bytes: Uint8Array,
  selection: DocumentSelection,
  inspect: boolean,
): string {
  const selector = JSON.stringify([workspace, format, inspect, selection.pages, selection.sheet, selection.section])
  const hash = createHash('sha256')
  // Earlier results could include hidden sheets, omit formulas, or silently skip unreadable PDF pages.
  if (format === 'ods') hash.update('ods-v3\0')
  else if (format === 'xlsx' || format === 'pdf') hash.update('parse-v2\0')
  return hash.update(selector).update('\0').update(bytes).digest('hex')
}

async function cacheDirectory(create = false): Promise<string | undefined> {
  const home = process.env.DSH_HOME
  if (!home || !isAbsolute(home)) return
  const parent = await realpath(home)
  const directory = join(parent, DIRECTORY)
  if (create) await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || relative(directory, await realpath(directory)) !== '') return
  return directory
}

function isResult(value: unknown, format: DocumentFormat): value is DocumentResult {
  if (!value || typeof value !== 'object') return false
  const { metadata, markdown } = value as Partial<DocumentResult>
  return typeof markdown === 'string' && !!metadata && metadata.format === format
    && ['headings', 'sheets'].every(key => {
      const items = metadata[key as 'headings' | 'sheets']
      return Array.isArray(items) && items.every(item => typeof item === 'string')
    })
}

export async function readCachedDocument(key: string, format: DocumentFormat): Promise<DocumentResult | undefined> {
  if (!ENTRY_NAME.test(key + '.json')) return
  try {
    const directory = await cacheDirectory()
    if (!directory) return
    const path = join(directory, key + '.json')
    const before = await lstat(path)
    if (!before.isFile() || before.nlink !== 1 || before.size > CACHE_MAX_ENTRY || Date.now() - before.mtimeMs > CACHE_MAX_AGE_MS) return
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const current = await file.stat()
      if (current.ino !== before.ino || current.dev !== before.dev || !current.isFile() || current.size !== before.size) return
      const bytes = Buffer.alloc(before.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if ((await file.stat()).mtimeMs !== current.mtimeMs) return
      const result: unknown = JSON.parse(bytes.toString('utf8'))
      return isResult(result, format) ? result : undefined
    } finally { await file.close() }
  } catch { return undefined }
}

async function prune(directory: string): Promise<void> {
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && (ENTRY_NAME.test(entry.name) || /^\.write-[a-f0-9-]{36}$/u.test(entry.name)))
  const items = (await Promise.all(entries.map(async entry => {
    const path = join(directory, entry.name)
    return { path, info: await lstat(path).catch(() => undefined), partial: entry.name.startsWith('.') }
  }))).sort((left, right) => (right.info?.mtimeMs ?? 0) - (left.info?.mtimeMs ?? 0))
  let count = 0
  let bytes = 0
  for (const { path, info, partial } of items) {
    if (!info?.isFile() || info.nlink !== 1) continue
    if (Date.now() - info.mtimeMs > CACHE_MAX_AGE_MS || !partial && (++count > CACHE_MAX_ITEMS || (bytes += info.size) > CACHE_MAX_TOTAL)) {
      await unlink(path).catch(() => {})
    }
  }
}

export async function cacheDocumentResult(key: string, result: DocumentResult): Promise<void> {
  if (!ENTRY_NAME.test(key + '.json')) return
  const run = writes.then(async () => {
    const directory = await cacheDirectory(true)
    if (!directory) return
    const data = JSON.stringify(result)
    if (Buffer.byteLength(data) > CACHE_MAX_ENTRY) return
    const temporary = join(directory, '.write-' + randomUUID())
    try {
      await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
      await rename(temporary, join(directory, key + '.json'))
    } finally { await unlink(temporary).catch(() => {}) }
    await prune(directory)
  }).catch(() => {})
  writes = run
  await run
}
