import { Context } from '@deepseek-ai/cordis'
import { copyFile, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolRegistrationSpec } from '../src/core/host-types.ts'
import { defaultSettings } from '../src/core/settings.ts'
import { FastOpsController } from '../src/host/tool-registry.ts'
import { analyzeTableFile } from '../src/host/table-analysis.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'nbfast-table-analysis-'))
  roots.push(root)
  return root
}

// This suite exercises real Worker and WASM startup. The production request
// still enforces its own 25-second deadline while loading the local engine.
describe('workspace table analysis', { timeout: 30_000 }, () => {
  it('uses quoted UTF-8 CSV values, computes column metrics and groups, and reports invalid input cells', async () => {
    const root = await workspace()
    await writeFile(join(root, 'sales.csv'), '\uFEFFcity,amount,description\r\n"宁波,东部",10,"two\r\nlines"\r\n"宁波,东部",20,x\r\n上海,,y\r\n上海,not-numeric,z\r\n')
    const result = await analyzeTableFile(root, { path: 'sales.csv', columns: ['amount'], groupBy: 'city', head: 2 })
    expect(result).toMatchObject({
      ok: true,
      totalRows: 4,
      headers: ['city', 'amount', 'description'],
      head: [['宁波,东部', '10', 'two\r\nlines'], ['宁波,东部', '20', 'x']],
      columns: [{ name: 'amount', count: 3, numericCount: 2, blankCount: 1, invalidCount: 1, sum: 30, min: 10, max: 20, avg: 15 }],
      groupCount: 2,
      groups: expect.arrayContaining([
        { value: '宁波,东部', rows: 2, columns: [expect.objectContaining({ name: 'amount', sum: 30, avg: 15 })] },
        { value: '上海', rows: 2, columns: [expect.objectContaining({ name: 'amount', numericCount: 0, sum: null })] },
      ]),
      sourceIsUntrusted: true,
    })
  })

  it.each([['csv', ','], ['tsv', '\t']])('does not report partial totals for an unclosed quoted field in %s', async (extension, separator) => {
    const root = await workspace()
    const path = 'monthly.' + extension
    const content = ['amount' + separator + 'memo', '10' + separator + '"pending', '20' + separator + 'complete'].join('\n')
    await writeFile(join(root, path), content)
    expect(await analyzeTableFile(root, { path, columns: ['amount'], head: 0 }))
      .toEqual({ ok: false, error: 'unclosed-table-quote' })
  })

  it('enforces the column limit on rows outside the preview even for row-count-only requests', async () => {
    const root = await workspace()
    const path = 'wide.csv'
    const firstRow = 'field\nnormal\n'
    await writeFile(join(root, path), firstRow + Array(257).fill('x').join(','))
    for (const head of [0, 1, 2]) {
      expect(await analyzeTableFile(root, { path, head })).toEqual({ ok: false, error: 'table-column-limit' })
    }
    await writeFile(join(root, path), firstRow + Array(256).fill('x').join(','))
    expect(await analyzeTableFile(root, { path, head: 0 })).toMatchObject({ ok: true, totalRows: 2 })
  })

  it('finishes exactly 100000 rows and rejects a larger table without returning partial sums', async () => {
    const root = await workspace()
    const path = join(root, 'one.tsv')
    const lines = 'x\tvalue\n' + 'a\t2\n'.repeat(100_000)
    await writeFile(path, lines)
    const args = { path: 'one.tsv', columns: ['value'], groupBy: 'x', head: 0 }
    expect(await analyzeTableFile(root, args)).toMatchObject({
      ok: true, totalRows: 100_000, groupCount: 1, head: [],
      columns: [expect.objectContaining({ name: 'value', sum: 200_000, avg: 2 })],
    })
    await writeFile(path, lines + 'a\t2\n')
    expect(await analyzeTableFile(root, args)).toEqual({ ok: false, error: 'table-row-limit' })
  })

  it.each([
    { extension: 'parquet', rows: [['north', '3'], ['south', '2'], ['north', '10']], numericCount: 3, invalidCount: 0, sum: 15 },
    { extension: 'xlsx', rows: [['north', '3'], ['south', 'bad'], ['north', '10']], numericCount: 2, invalidCount: 1, sum: 13 },
  ])('aggregates a local $extension fixture and preserves its exact bytes', async ({ extension, rows, numericCount, invalidCount, sum }) => {
    // Both fixtures are original, small synthetic tables. Excel covers rich shared
    // strings, worksheet relationship order, inline text and a cached formula.
    const root = await workspace()
    const path = `sales.${extension}`
    const fixture = new URL(`./fixtures/table-analysis.${extension}`, import.meta.url)
    await copyFile(fixture, join(root, path))
    const head = extension === 'parquet' ? 2 : undefined
    expect(await analyzeTableFile(root, { path, columns: ['amount'], groupBy: 'region', groupLimit: 1, head })).toMatchObject({
      ok: true,
      path,
      sourceIsUntrusted: true,
      totalRows: 3,
      headers: ['region', 'amount'],
      head: rows.slice(0, head ?? 3),
      columns: [{ name: 'amount', count: 3, numericCount, blankCount: 0, invalidCount, sum, min: extension === 'xlsx' ? 3 : 2, max: 10, avg: sum / numericCount }],
      groupCount: 2,
      groups: [{ value: 'north', rows: 2, columns: [expect.objectContaining({ sum: 13, avg: 6.5 })] }],
    })
    expect(await readFile(join(root, path))).toEqual(await readFile(fixture))
  })

  it('keeps SQL syntax in column names and values as plain data and refuses extra operations', async () => {
    const root = await workspace()
    const column = 'sum); DROP TABLE input_rows; --'
    await writeFile(join(root, 'literal.csv'), `key,${column}\nLOAD httpfs;,3\nLOAD httpfs;,4\n`)
    const args = { path: 'literal.csv', columns: [column], groupBy: 'key' }
    expect(await analyzeTableFile(root, args)).toMatchObject({
      ok: true, totalRows: 2, groups: [{ value: 'LOAD httpfs;', rows: 2, columns: [expect.objectContaining({ name: column, sum: 7 })] }],
    })
    const extraOperation = { ...args, sql: 'SELECT * FROM nowhere' }
    expect(await analyzeTableFile(root, extraOperation)).toEqual({ ok: false, error: 'invalid-table-analysis-parameters' })
  })

  it.each([
    ['parquet', 'invalid-parquet-table'],
    ['xlsx', 'invalid-excel-table'],
  ])('rejects malformed %s input without returning content or parser errors', async (extension, error) => {
    const root = await workspace()
    const path = `broken.${extension}`
    await writeFile(join(root, path), 'invalid binary input')
    expect(await analyzeTableFile(root, { path })).toEqual({ ok: false, error })
  })

  it('registers a discoverable tool and refuses a revoked session before reading', async () => {
    const root = await workspace()
    await writeFile(join(root, 'sales.csv'), 'region,amount\nnorth,3\nsouth,2\n')
    const ctx = new Context() as Context & Record<string, unknown>
    const tools = new Map<string, ToolRegistrationSpec['execute']>()
    const scope = { source: 'remote', principalId: 'principal', deviceId: 'device' }
    let allowed = true
    ctx.tools = { register: (spec: ToolRegistrationSpec) => { tools.set(spec.name, spec.execute) } }
    ctx.userScope = { currentScope: () => scope, canAccess: () => ({ allowed }) }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const dispose = controller.mount()
    try {
      const agent = { session: { id: 'session' }, workspace: { path: root } }
      const discover = tools.get('fast_discover')!
      const analysis = tools.get('fast_analyze_table')!
      expect(discover({ query: '汇总' }, { agent })).toMatchObject({ activated: ['fast_analyze_table'] })
      expect(await analysis({ path: 'sales.csv', columns: ['amount'] }, { agent })).toMatchObject({
        ok: true, totalRows: 2, columns: [expect.objectContaining({ name: 'amount', sum: 5 })],
      })
      allowed = false
      expect(await analysis({ path: 'sales.csv' }, { agent })).toEqual({ ok: false, error: 'session-unavailable' })
    } finally {
      dispose()
    }
  })

  it('rejects paths outside the workspace, ambiguous columns, and a cancelled job', async () => {
    const root = await workspace()
    const other = await workspace()
    await writeFile(join(other, 'outside.csv'), 'x\n1\n')
    await symlink(other, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await analyzeTableFile(root, { path: 'escape/outside.csv' })).toEqual({ ok: false, error: 'symlink-outside-workspace' })
    await writeFile(join(root, 'credentials.csv'), 'x\n1\n')
    expect(await analyzeTableFile(root, { path: 'credentials.csv' })).toEqual({ ok: false, error: 'protected-path' })
    await writeFile(join(root, 'duplicate.csv'), 'a,a\n1,2\n')
    expect(await analyzeTableFile(root, { path: 'duplicate.csv', columns: ['a'] })).toEqual({ ok: false, error: 'ambiguous-table-column', column: 'a' })
    await expect(analyzeTableFile(root, { path: 'duplicate.csv' }, AbortSignal.abort())).rejects.toThrow()
  })
})
