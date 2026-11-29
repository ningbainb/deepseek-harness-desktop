import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { readFilesBatch } from '../packages/dsh-fast-ops/src/host/file-ops.ts'
import { performance } from 'node:perf_hooks'
import { ResultCache } from '../packages/dsh-fast-ops/src/host/result-cache.ts'
import { extractCurrentUserQuery } from '../packages/dsh-memory/src/core/query.ts'

// Run with Node 24 and --experimental-transform-types. Both probes assert their output.
const session = { header: {}, events: Array.from({ length: 50_000 }, () => ({ type: 'step/end' })) }
session.events.push({ type: 'turn/start' }, {
  type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'database migrations' }] },
})
const cache = new ResultCache({ getMaxRefs: () => 128 })
let ref
for (let i = 0; i < 128; i++) {
  ref = cache.put({ sessionId: 'local', producerTool: 'read', ttlMs: 3_600_000, items: [{ text: 'row' }] })
}
function measure(name, iterations, operation) {
  for (let i = 0; i < 100; i++) operation()
  const samples = []
  for (let sample = 0; sample < 7; sample++) {
    const start = performance.now()
    for (let i = 0; i < iterations; i++) operation()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  console.log(JSON.stringify({ name, iterations, medianMs: samples[3], node: process.version }))
}
measure('memory.latest-turn.50002-events', 500, () => {
  if (extractCurrentUserQuery(session) !== 'database migrations') throw Error('Unexpected memory query')
})
measure('nbfast.page.128-refs', 30_000, () => {
  if (cache.page({ sessionId: 'local', refId: ref.refId }).items[0].text !== 'row') throw Error('Unexpected page')
})

const root = fileURLToPath(new URL('../', import.meta.url))
const file = 'packages/dsh-fast-ops/src/host/file-ops.ts'
const originalRead = fs.readFile
let reads = 0
try {
  fs.readFile = (path, ...options) => {
    if (path === resolve(root, file)) reads++
    return originalRead(path, ...options)
  }
  syncBuiltinESMExports()
  const ranges = Array.from({ length: 8 }, (_, i) => ({ path: file, offset: i + 1, limit: 1 }))
  const batch = await readFilesBatch(root, ranges)
  if (batch.items.length !== 8 || new Set(batch.items.map(row => row.revision)).size !== 1 || !batch.items[0].revision) throw Error('Missing or inconsistent revision')
  console.log(JSON.stringify({ name: 'nbfast.same-file-ranges', ranges: ranges.length, fileReads: reads }))
} finally {
  fs.readFile = originalRead
  syncBuiltinESMExports()
}
