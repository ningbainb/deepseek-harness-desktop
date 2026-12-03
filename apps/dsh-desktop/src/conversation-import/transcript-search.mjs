import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { finished } from 'node:stream/promises'

import { createBoundedLineStream } from './bounded-lines.mjs'
import { IMPORT_LIMITS } from './schema.mjs'

const SEARCH_BATCH_SIZE = 32
const MAX_MATCHES = 100

function fileRanges(size, budget) {
  if (size <= budget) return [{ start: 0, end: size - 1 }]
  const head = Math.ceil(budget / 2)
  const tail = budget - head
  const ranges = [{ start: 0, end: head - 1 }]
  if (tail) ranges.push({ start: size - tail, end: size - 1 })
  return ranges
}

async function readFileEntries(files, signal) {
  const entries = []
  for (let offset = 0; offset < files.length; offset += SEARCH_BATCH_SIZE) {
    if (signal?.aborted) return []
    const batch = await Promise.all(files.slice(offset, offset + SEARCH_BATCH_SIZE).map(async filePath => ({
      filePath,
      stats: await stat(filePath).catch(() => null),
    })))
    entries.push(...batch.filter(item => item.stats))
  }
  return entries.sort((left, right) => (right.stats.mtimeMs || 0) - (left.stats.mtimeMs || 0))
}

async function containsText(filePath, range, query, openReaders, signal) {
  const { reader, raw } = openReaders(filePath, { highWaterMark: 64 * 1024, signal, ...range })
  const bounded = createBoundedLineStream(reader, { maxLineBytes: IMPORT_LIMITS.MAX_LINE_LENGTH_BYTES })
  const lines = createInterface({ input: bounded, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (signal?.aborted) return false
      if (line.toLowerCase().includes(query)) return true
    }
    return false
  } finally {
    lines.close()
    bounded.destroy()
    reader.destroy()
    raw?.destroy()
    await finished(reader, { cleanup: true }).catch(() => {})
    if (raw) await finished(raw, { cleanup: true }).catch(() => {})
  }
}

export async function searchTranscriptContent(query, listFiles, {
  signal, openReaders = (path, options) => ({ reader: createReadStream(path, options) }), isCompressed,
} = {}) {
  const needle = typeof query === 'string' ? query.toLowerCase().trim() : ''
  if (!needle || signal?.aborted) return []
  const files = await listFiles()
  if (signal?.aborted) return []

  const entries = await readFileEntries(files, signal)
  const candidates = []
  let remainingBytes = IMPORT_LIMITS.MAX_SEARCH_TOTAL_BYTES
  for (const { filePath, stats } of entries) {
    if (signal?.aborted || remainingBytes <= 0) break
    const budget = Math.min(stats.size, IMPORT_LIMITS.MAX_SEARCH_FILE_BYTES, remainingBytes)
    // A compressed archive needs a complete input stream to decode.
    if (budget <= 0 || (isCompressed?.(filePath) && stats.size > budget)) continue
    candidates.push({ filePath, ranges: fileRanges(stats.size, budget) })
    remainingBytes -= budget
  }

  const matched = []
  for (let offset = 0; offset < candidates.length; offset += SEARCH_BATCH_SIZE) {
    if (signal?.aborted) break
    await Promise.all(candidates.slice(offset, offset + SEARCH_BATCH_SIZE).map(async ({ filePath, ranges }) => {
      try {
        for (const range of ranges) {
          if (signal?.aborted || matched.length >= MAX_MATCHES) return
          if (await containsText(filePath, range, needle, openReaders, signal)) {
            if (matched.length < MAX_MATCHES) matched.push(filePath)
            break
          }
        }
      } catch {
        // A missing or unreadable transcript should not interrupt the other searches.
      }
    }))
    if (matched.length >= MAX_MATCHES) break
  }
  return matched
}
