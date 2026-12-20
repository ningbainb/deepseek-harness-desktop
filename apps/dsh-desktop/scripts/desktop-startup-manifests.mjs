import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { readPackagedModuleTree, sourceDigest, unpackedDigest } from '../src/runtime-startup-sources.mjs'
import {
  MANIFEST_ARCHIVE, MAX_MANIFEST_ARCHIVE_BYTES, MAX_MANIFEST_BYTES, MAX_MANIFEST_COUNT, isStartupManifest,
} from '../src/runtime-startup-manifests.mjs'

// The SDK's installation scan also reads unscoped and third-party packages.
// Never walk nested dependencies, workspace links or a user profile.
function *manifests(tree) {
  for (const [name, entry] of Object.entries(tree.files)) {
    if (entry.link) continue
    if (name.startsWith('@')) {
      for (const [pkg, directory] of Object.entries(entry.files ?? {})) {
        if (!directory.link) yield [name + '/' + pkg + '/package.json', directory.files?.['package.json']]
      }
    } else yield [name + '/package.json', entry.files?.['package.json']]
  }
}

export async function writeStartupManifests(nodeModulesRoot) {
  const root = dirname(nodeModulesRoot)
  const tree = readPackagedModuleTree(root)
  const files = []
  let size = 0
  if (tree?.files) for (const [path, file] of manifests(tree)) {
    if (!isStartupManifest(path) || !unpackedDigest(file) || size + 12 + file.size > MAX_MANIFEST_BYTES) continue
    files.push({ path: join(nodeModulesRoot, path), file })
    size += 12 + file.size
    if (files.length === MAX_MANIFEST_COUNT) break
  }
  const chunks = []
  for (let i = 0; i < files.length; i += 8) {
    const batch = await Promise.all(files.slice(i, i + 8).map(async ({ path, file }) => {
      const stat = await lstat(path).catch(() => undefined)
      if (!stat?.isFile() || stat.size !== file.size) return
      const bytes = await readFile(path)
      if (sourceDigest(bytes) !== unpackedDigest(file)) return
      const header = Buffer.alloc(12)
      header.writeUInt32LE(bytes.length)
      header.writeDoubleLE(stat.mtimeMs, 4)
      return [header, bytes]
    }))
    for (const pair of batch) if (pair) chunks.push(...pair)
  }
  if (!chunks.length) return { manifests: 0, bytes: 0 }
  const archive = gzipSync(Buffer.concat(chunks), { level: 4 })
  if (archive.length > MAX_MANIFEST_ARCHIVE_BYTES) return { manifests: 0, bytes: 0 }
  const destination = join(root, 'runtime-support', MANIFEST_ARCHIVE)
  const temporary = `${destination}.${randomUUID()}`
  await writeFile(temporary, archive, { flag: 'wx' })
  try { await rename(temporary, destination) }
  catch (error) { await unlink(temporary).catch(() => {}); throw error }
  return { manifests: chunks.length / 2, bytes: archive.length }
}
