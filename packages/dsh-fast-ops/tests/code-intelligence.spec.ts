import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { outlineWorkspace } from '../src/host/ast-outline.ts'
import { rewriteAst, searchAst } from '../src/host/ast-tools.ts'
import { mapRepository } from '../src/host/repo-map.ts'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'nbfast-code-intelligence-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

it('outlines a Python class, its decorated method, and the following top-level function', async () => {
  writeFileSync(join(root, 'reports.py'), [
    'class Report(Base):', '    @classmethod', '    def render(cls, data):', '        return data',
    '', 'def load():', '    return Report()', '',
  ].join('\n'))
  const result = await outlineWorkspace(root, { path: 'reports.py' })
  expect(result.files?.[0]).toMatchObject({
    parser: 'ast',
    symbols: [
      { name: 'Report', kind: 'class', level: 0, signature: 'class Report(Base):', startLine: 1, endLine: 4 },
      { name: 'render', kind: 'method', level: 1, signature: 'def render(cls, data):', startLine: 3, endLine: 4 },
      { name: 'load', kind: 'function', level: 0, startLine: 6, endLine: 7 },
    ],
  })
})

it('includes HTML and CSS declarations in the token-bounded map without their bodies', async () => {
  writeFileSync(join(root, 'panel.htm'), '<article><h1>Sample content</h1></article>')
  writeFileSync(join(root, 'panel.css'), '.pane[data-active] { color: teal; }')
  const map = await mapRepository(root, { maxTokens: 80 })
  expect(map.map).toContain('  <article>')
  expect(map.map).toContain('  .pane[data-active]')
  expect(map.map).not.toMatch(/Sample content|teal/u)
  expect(map.estimatedTokens).toBeLessThanOrEqual(80)
})

it('pages multiline literal matches with exact UTF-16 positions and original line endings', async () => {
  writeFileSync(join(root, 'notes.txt'), 'start\r\nsee \u{1d11e}left\r\nright\r\nleft\r\nright end')
  const query = { path: 'notes.txt', pattern: 'left\r\nright', limit: 1, contextLines: 1 }
  expect(await searchAst(root, query)).toMatchObject({
    ok: true, parser: 'fallback', totalMatches: 2, nextOffset: 1,
    items: [{ line: 2, startColumn: 7, endLine: 3, endColumn: 6, text: query.pattern }],
  })
  expect(await searchAst(root, { ...query, offset: 1 })).toMatchObject({
    ok: true, totalMatches: 2, nextOffset: null,
    items: [{ line: 4, startColumn: 1, endLine: 5, endColumn: 6 }],
    context: [{ matchLines: [4, 5] }],
  })
})

it('returns a reusable revision map, identifies unsupported files, and applies only the previewed sources', async () => {
  writeFileSync(join(root, 'a.ts'), 'export const result = format(4)\n')
  writeFileSync(join(root, 'notes.txt'), 'format(4)\n')
  const query = { pattern: 'format($A)', replacement: 'render($A)' }
  const preview = await rewriteAst(root, query)
  expect(preview).toMatchObject({
    ok: true, dryRun: true, affectedFiles: 1, skippedUnsupportedFiles: 1,
    expectedRevisions: { 'a.ts': preview.files?.[0]?.revision },
  })
  const applied = await rewriteAst(root, { ...query, dryRun: false, expectedRevisions: preview.expectedRevisions })
  expect(applied).toMatchObject({ ok: true, written: ['a.ts'], skippedUnsupportedFiles: 1 })
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toContain('render(4)')
  expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('format(4)\n')
  for (const dryRun of [true, false]) {
    expect(await rewriteAst(root, { ...query, path: 'notes.txt', dryRun })).toMatchObject({
      ok: false, error: 'unsupported-language', skippedUnsupportedFiles: 1,
    })
  }
  expect(await rewriteAst(root, { ...query, include: ['*.tsx'] })).toMatchObject({
    ok: true, affectedFiles: 0, expectedRevisions: {}, skippedUnsupportedFiles: 0,
  })
})
