import { createHash } from 'node:crypto'

// A bounded Bloom filter records path membership without retaining excluded
// names or contents. A false positive can only preserve an extra file.
const MAX_BYTES = 8192

function positions(key: string, bits: number): number[] {
  const hash = createHash('sha256').update(key).digest()
  return [0, 2, 4, 6, 8, 10].map(offset => hash.readUInt16LE(offset) % bits)
}

function ancestors(path: string): string[] {
  const result: string[] = []
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) result.push(path.slice(0, i))
  return result
}

export function encodeIgnoredPaths(paths: readonly string[]): string {
  if (!paths.length) return ''
  const keys = new Set<string>()
  for (const path of paths) {
    keys.add(path)
    for (const parent of ancestors(path)) keys.add(parent + '/')
  }
  const bytes = Buffer.alloc(Math.min(MAX_BYTES, Math.max(64, keys.size * 12)))
  for (const key of keys) {
    for (const bit of positions(key, bytes.length * 8)) bytes[bit >>> 3]! |= 1 << (bit % 8)
  }
  return bytes.toString('hex')
}

export function validIgnoredPaths(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_BYTES * 2 && value.length % 2 === 0 && /^[0-9a-f]*$/u.test(value)
}

export function excludedAtCapture(encoded: string): (path: string) => boolean {
  const bytes = Buffer.from(encoded, 'hex')
  const has = (key: string) => positions(key, bytes.length * 8).every(bit => (bytes[bit >>> 3]! & (1 << (bit % 8))) !== 0)
  return path => bytes.length > 0 && (has(path) || has(path + '/') || ancestors(path).some(has))
}
