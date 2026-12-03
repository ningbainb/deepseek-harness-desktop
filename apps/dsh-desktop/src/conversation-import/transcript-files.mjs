import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export async function collectTranscriptFiles(root, {
  signal, maxDepth = Infinity, accepts = name => /\.jsonl?$/u.test(name),
} = {}) {
  const files = []
  async function visit(dir, depth) {
    if (signal?.aborted || depth > maxDepth) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (signal?.aborted) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await visit(path, depth + 1)
      else if (entry.isFile() && accepts(entry.name)) files.push(path)
    }
  }
  await visit(root, 0)
  return files
}
