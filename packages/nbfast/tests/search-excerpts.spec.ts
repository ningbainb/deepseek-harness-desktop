import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { searchWorkspace } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-hit-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('returns original UTF-16 coordinates and a visible hit near the end of a long line', async () => {
  const prefix = '\u{20000}'.repeat(201)
  const line = prefix + 'onReady(42)' + '\u{20000}'.repeat(120)
  await writeFile(join(root, 'sample.ts'), line + '\r\n')
  const query = { mode: 'grep' as const, pattern: 'onReady\\(\\d+\\)' }
  const legacy = await searchWorkspace(root, query)
  expect(legacy.items?.[0]).toEqual({ path: 'sample.ts', line: 1, text: expect.stringMatching(/\.\.\.$/u) })
  const result = await searchWorkspace(root, { ...query, view: 'matches' })
  const row = result.items?.[0] as { column: number; endColumn: number; textStartColumn: number; text: string; truncated: boolean }
  expect(row).toMatchObject({ column: 403, endColumn: 414, truncated: true })
  expect(row.text.length).toBeLessThanOrEqual(240)
  expect(row.text.isWellFormed()).toBe(true)
  expect(row.text).toBe(line.slice(row.textStartColumn - 1, row.textStartColumn - 1 + row.text.length))
  expect(row.text.slice(row.column - row.textStartColumn, row.endColumn - row.textStartColumn)).toBe('onReady(42)')
})

it('keeps long match ranges and empty matches accurate on cached pages', async () => {
  const source = 'prefix' + '\u{20000}'.repeat(250)
  await writeFile(join(root, 'sample.txt'), [source, source, source].join('\n'))
  const cache = new ResultCache()
  const result = await searchWorkspace(root, {mode:'grep', view:'matches', pattern:'\u{20000}+'},
    { cache, sessionId:'s', maxInlineBytes:512 })
  expect(result.spilled).toBe(true)
  const refId = ('ref' in result && result.ref?.refId) || ''
  const row = cache.page({ sessionId:'s', refId, offset:1, limit:1 }).items?.[0]
  expect(row).toMatchObject({ line:2, column:7, endColumn:507, textStartColumn:7, truncated:true })
  expect(String(row?.text).isWellFormed()).toBe(true)
  const end = await searchWorkspace(root, {mode:'grep', view:'matches', pattern:'$', limit:1})
  expect(end.items?.[0]).toMatchObject({line:1, column:507, endColumn:507, truncated:true})
})
