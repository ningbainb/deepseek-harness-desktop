import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'

import { createBoundedLineStream } from './bounded-lines.mjs'
import { IMPORT_LIMITS } from './schema.mjs'

function fileRanges(size, compressed) {
  if (compressed || size <= IMPORT_LIMITS.MAX_SEARCH_FILE_BYTES) return [{}]
  const half = Math.floor(IMPORT_LIMITS.MAX_SEARCH_FILE_BYTES / 2)
  return [{ start: 0, end: half - 1 }, { start: size - half, end: size - 1 }]
}

async function containsText(filePath, range, query, openStream, signal) {
  const source = openStream(filePath, { highWaterMark: 64 * 1024, signal, ...range })
  const bounded = createBoundedLineStream(source, { maxLineBytes: IMPORT_LIMITS.MAX_LINE_LENGTH_BYTES })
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
    source.destroy()
  }
}

export async function searchTranscriptContent(query, listFiles, {
  signal, openStream = createReadStream, isCompressed,
} = {}) {
  const needle = typeof query === 'string' ? query.toLowerCase().trim() : ''
  if (!needle || signal?.aborted) return []
  const files = await listFiles()
  if (signal?.aborted) return []

  const entries = await Promise.all(files.map(async filePath => ({
    filePath,
    stats: await stat(filePath).catch(() => null),
  })))
  const candidates = []
  let remainingBytes = IMPORT_LIMITS.MAX_SEARCH_TOTAL_BYTES
  for (const { filePath, stats } of entries.filter(item => item.stats)
    .sort((left, right) => (right.stats.mtimeMs || 0) - (left.stats.mtimeMs || 0))) {
    if (signal?.aborted || remainingBytes <= 0) break
    const compressed = isCompressed?.(filePath) === true
    // A compressed archive needs a complete input stream to decode.
    if (compressed && stats.size > IMPORT_LIMITS.MAX_SEARCH_FILE_BYTES) continue
    const budget = Math.min(stats.size, IMPORT_LIMITS.MAX_SEARCH_FILE_BYTES)
    if (budget <= 0) continue
    candidates.push({ filePath, size: stats.size, compressed })
    remainingBytes -= budget
  }

  const matched = []
  const batchSize = 32
  for (let offset = 0; offset < candidates.length; offset += batchSize) {
    if (signal?.aborted) break
    await Promise.all(candidates.slice(offset, offset + batchSize).map(async ({ filePath, size, compressed }) => {
      try {
        for (const range of fileRanges(size, compressed)) {
          if (signal?.aborted) return
          if (await containsText(filePath, range, needle, openStream, signal)) {
            matched.push(filePath)
            break
          }
        }
      } catch {
        // A missing or unreadable transcript should not interrupt the other searches.
      }
    }))
    if (matched.length >= 100) break
  }
  return matched
}
