import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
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

async function* readDecodedPrefix(reader, budget) {
  let remaining = budget.perFile
  for await (const chunk of reader) {
    if (remaining <= 0 || budget.remaining <= 0) return
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const length = Math.min(bytes.length, remaining, budget.remaining)
    if (!length) continue
    remaining -= length
    budget.remaining -= length
    yield bytes.subarray(0, length)
    if (remaining <= 0 || budget.remaining <= 0) return
  }
}

async function containsText(filePath, range, query, openReaders, signal, decodedBudget) {
  const { reader, raw } = openReaders(filePath, { highWaterMark: 64 * 1024, signal, ...range })
  const input = decodedBudget
    ? Readable.from(readDecodedPrefix(reader, decodedBudget), { objectMode: false })
    : reader
  const bounded = createBoundedLineStream(input, { maxLineBytes: IMPORT_LIMITS.MAX_LINE_LENGTH_BYTES })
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
    if (input !== reader) input.destroy()
    reader.destroy()
    raw?.destroy()
    await finished(reader, { cleanup: true }).catch(() => {})
    if (raw) await finished(raw, { cleanup: true }).catch(() => {})
    if (input !== reader) await finished(input, { cleanup: true }).catch(() => {})
  }
}

export async function searchTranscriptContent(query, listFiles, {
  signal, openReaders = (path, options) => ({ reader: createReadStream(path, options) }), isCompressed,
  maxDecodedFileBytes = IMPORT_LIMITS.MAX_SEARCH_DECODED_FILE_BYTES,
  maxDecodedTotalBytes = IMPORT_LIMITS.MAX_SEARCH_DECODED_TOTAL_BYTES,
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
    const compressed = isCompressed?.(filePath) === true
    // A compressed archive needs a complete input stream to decode.
    if (budget <= 0 || (compressed && stats.size > budget)) continue
    candidates.push({ filePath, ranges: fileRanges(stats.size, budget), compressed })
    remainingBytes -= budget
  }

  const matched = []
  const decodedBudget = { perFile: maxDecodedFileBytes, remaining: maxDecodedTotalBytes }
  for (let offset = 0; offset < candidates.length; offset += SEARCH_BATCH_SIZE) {
    if (signal?.aborted) break
    await Promise.all(candidates.slice(offset, offset + SEARCH_BATCH_SIZE).map(async ({ filePath, ranges, compressed }) => {
      try {
        for (const range of ranges) {
          if (signal?.aborted || matched.length >= MAX_MATCHES) return
          if (compressed && (decodedBudget.remaining <= 0 || decodedBudget.perFile <= 0)) return
          if (await containsText(filePath, range, needle, openReaders, signal, compressed ? decodedBudget : undefined)) {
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
