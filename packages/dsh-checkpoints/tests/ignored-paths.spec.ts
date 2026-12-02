import { describe, expect, it } from 'vitest'
import { encodeIgnoredPaths, excludedAtCapture, validIgnoredPaths } from '../src/core/ignored-paths.ts'

describe('bounded checkpoint exclusion metadata', () => {
  it('retains excluded paths, ancestors and descendants within the serialized size limit', () => {
    const paths = Array.from({ length: 4000 }, (_, i) => 'reports/' + i + '/local.csv')
    const encoded = encodeIgnoredPaths(paths)
    expect(Buffer.byteLength(encoded)).toBeLessThanOrEqual(16 * 1024)
    expect(validIgnoredPaths(encoded)).toBe(true)
    expect(encoded).not.toContain('reports')
    const excluded = excludedAtCapture(encoded)
    for (const path of paths) expect(excluded(path)).toBe(true)
    expect(excluded('reports/11')).toBe(true)
    expect(excluded('reports/11/local.csv/notes')).toBe(true)
    expect(validIgnoredPaths('1f'.repeat(8193))).toBe(false)
    expect(validIgnoredPaths('1')).toBe(false)
    expect(validIgnoredPaths('zz')).toBe(false)
  })
})
