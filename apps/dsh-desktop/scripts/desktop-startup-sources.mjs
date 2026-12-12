import { lstat, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  MAX_ARCHIVE_BYTES, MAX_RAW_BYTES, readPackagedModuleTree, sourceDigest,
  MAX_SOURCE_COUNT, STARTUP_ARCHIVE, unpackedDigest, wantsSource,
} from '../src/runtime-startup-sources.mjs'

function *candidates(entry, prefix = '') {
  for (const [name, file] of Object.entries(entry?.files ?? {})) {
    if (!/^[@\w.+-]+$/.test(name) || name === '.' || name === '..' || file.link) continue
    const path = prefix + name
    if (file.files) yield* candidates(file, path + '/')
    else if (unpackedDigest(file) && wantsSource(path)) yield { path, file }
  }
}

export async function writeStartupSources(nodeModulesRoot) {
  const root = dirname(nodeModulesRoot)
  const tree = readPackagedModuleTree(root)
  const entries = new Map()
  let raw = 0
  for (const { path, file } of candidates(tree)) {
    const digest = unpackedDigest(file)
    if (entries.has(digest) || raw + file.size + 4 > MAX_RAW_BYTES || entries.size >= MAX_SOURCE_COUNT) continue
    entries.set(digest, path)
    raw += 4 + file.size
  }
  // A single bounded pass. Pruning and after-pack repairs may leave a stale
  // entry in the ASAR table. Never include different bytes for that URL.
  const inputs = [...entries]
  const chunks = []
  for (let i = 0; i < inputs.length; i += 8) {
    const batch = await Promise.all(inputs.slice(i, i + 8).map(async ([digest, path]) => {
      const filename = join(nodeModulesRoot, path)
      const stat = await lstat(filename).catch(() => undefined)
      if (!stat?.isFile()) return
      const source = await readFile(filename)
      if (sourceDigest(source) !== digest) return
      const length = Buffer.alloc(4)
      length.writeUInt32LE(source.length)
      return [length, source]
    }))
    for (const pair of batch) if (pair) chunks.push(...pair)
  }
  if (!chunks.length) return { sources: 0, bytes: 0 }
  const archive = gzipSync(Buffer.concat(chunks), { level: 4 })
  if (archive.length > MAX_ARCHIVE_BYTES) return { sources: 0, bytes: 0 }
  await writeFile(join(root, 'runtime-support', STARTUP_ARCHIVE), archive, { flag: 'wx' })
  return { sources: chunks.length / 2, bytes: archive.length }
}
