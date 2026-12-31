// Source launches use pnpm's package links instead of the packaged display
// index. Read the same public SDK records on demand, away from the Host's HMR
// resolver and its synchronous hooks. No profile directories are inspected.
import { parentPort, workerData } from 'node:worker_threads'
import { realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { collectDisplayRecords } from './display-index-records.mjs'
import { DISPLAY_READ } from './runtime-community-display.mjs'

const { store, entries, readState } = workerData
const physical = realpathSync.native ?? realpathSync
const root = physical(store)
let records = Object.create(null)
let roots = Object.create(null)
let count = 0
for (const [name, folder] of entries) {
  try {
    const dir = physical(folder)
    const path = relative(root, dir)
    const parts = path.split(sep)
    // pnpm shortens long store names on Windows. Require both a matching
    // package prefix and the complete physical path inside that store entry.
    const expected = name.replace('/', '+') + '@'
    const shortened = /^(@deepseek-ai\+dsh[-a-z0-9_.]+)_[a-f0-9]{32}$/u.exec(parts[0])
    if (isAbsolute(path) || parts.length !== 4
      || !(parts[0].startsWith(expected) || (shortened && expected.startsWith(shortened[1])))
      || join(root, parts[0], 'node_modules', name) !== dir) continue
    if (Atomics.compareExchange(readState, 0, DISPLAY_READ.idle, DISPLAY_READ.reading) !== DISPLAY_READ.idle) break
    try {
      collectDisplayRecords(name, dir, records)
      roots[name] = dir
    } finally {
      Atomics.compareExchange(readState, 0, DISPLAY_READ.reading, DISPLAY_READ.idle)
    }
  } catch { /* Incomplete installations stay on the SDK lookup. */ }
  if (Atomics.load(readState, 0) === DISPLAY_READ.cancelled) break
  // Return completed batches even if a later filesystem operation stalls.
  if (++count % 48 === 0) {
    parentPort.postMessage({ records, roots, complete: false })
    records = Object.create(null)
    roots = Object.create(null)
  }
}
if (Atomics.load(readState, 0) !== DISPLAY_READ.cancelled) parentPort.postMessage({ records, roots, complete: true })
