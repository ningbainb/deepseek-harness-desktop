import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { searchAst } from '../src/host/ast-tools.ts'
import { readWorkspaceCodeFile } from '../src/host/code-files.ts'

it('returns the exclusive end of an AST match ending at a newline and marks only lines it covers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nbfast-ast-end-'))
  try {
    const source = 'tick(1);\r\ntick(2);\r\n'
    writeFileSync(join(root, 'code.ts'), source)
    const page = await searchAst(root, { path: 'code.ts', pattern: '$NODE', limit: 1, contextLines: 1 })
    expect(page.items).toMatchObject([{ line: 1, startColumn: 1, endLine: 3, endColumn: 1, text: source }])
    expect(page.context).toMatchObject([{ startLine: 1, endLine: 3, matchLines: [1, 2] }])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('counts native AST matches outside a page spanning two files and returns context only for that page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nbfast-ast-pages-'))
  try {
    writeFileSync(join(root, 'a.ts'), 'tick(0);\ntick(1);\ntick(2);')
    writeFileSync(join(root, 'b.ts'), 'tick(3);\ntick(4);')
    const page = await searchAst(root, { pattern: 'tick($ARG)', offset: 2, limit: 2, contextLines: 1 })
    expect(page).toMatchObject({
      ok: true, parser: 'ast', totalMatches: 5, nextOffset: 4,
      items: [
        { path: 'a.ts', line: 3, startColumn: 1, endColumn: 8, text: 'tick(2)' },
        { path: 'b.ts', line: 1, startColumn: 1, endColumn: 8, text: 'tick(3)' },
      ],
      context: [
        { path: 'a.ts', lines: ['tick(1);', 'tick(2);'], matchLines: [3] },
        { path: 'b.ts', lines: ['tick(3);', 'tick(4);'], matchLines: [1] },
      ],
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('pages literal fallback occurrences within a line and across files, preserving exact columns and context', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nbfast-search-pages-'))
  try {
    writeFileSync(join(root, 'a.txt'), 'before\r\n例xx xx xx\r\nafter')
    writeFileSync(join(root, 'b.txt'), 'xxxx')
    const options = { pattern: 'xx', limit: 2, contextLines: 1 }
    const middle = await searchAst(root, { ...options, offset: 2 })
    expect(middle).toMatchObject({
      ok: true, parser: 'fallback', totalMatches: 5, nextOffset: 4,
      items: [
        { path: 'a.txt', line: 2, startColumn: 8, endColumn: 10, text: 'xx' },
        { path: 'b.txt', line: 1, startColumn: 1, endColumn: 3, text: 'xx' },
      ],
      context: [
        { path: 'a.txt', lines: ['before', '例xx xx xx', 'after'], matchLines: [2] },
        { path: 'b.txt', lines: ['xxxx'], matchLines: [1] },
      ],
    })
    expect(await searchAst(root, { ...options, offset: 4 })).toMatchObject({
      totalMatches: 5, nextOffset: null, items: [{ path: 'b.txt', startColumn: 3, endColumn: 5 }],
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('uses the byte length and revision of the original UTF-8 snapshot after a file changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nbfast-revision-'))
  try {
    const path = join(root, 'source.ts')
    const original = Buffer.from('\uFEFFconst 标记 = "\u{1D11E}"\r\n')
    writeFileSync(path, original)
    const file = await readWorkspaceCodeFile(root, 'source.ts')
    writeFileSync(path, 'replacement')
    expect(file?.byteLength).toBe(original.length)
    expect(file?.revision).toBe(createHash('sha256').update(original).digest('hex'))
    expect((await readWorkspaceCodeFile(root, 'source.ts'))?.revision).not.toBe(file?.revision)
    writeFileSync(path, Buffer.from([0xc3, 0x28]))
    expect(await readWorkspaceCodeFile(root, 'source.ts')).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
