import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readTableFile } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-table-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('resumes after the visible preview or at the first oversized cell without restarting the table', async () => {
  const value = 'x'.repeat(2000)
  await writeFile(join(root, 'long.csv'), ['value', 'earlier', 'visible', value, 'later'].join('\n'))
  const cache = new ResultCache()
  for (const offset of [1, 2]) {
    const result = await readTableFile(root, { path: 'long.csv', offset }, { cache, sessionId: 's', maxInlineBytes: 512 })
    expect(result).toMatchObject({ spilled: true, rows: offset === 1 ? [{ value: 'visible' }] : [], nextOffset: 2 })
    const scope = { sessionId: 's', refId: result.ref!.refId, maxBytes: 512 }
    expect(cache.page({ ...scope, offset: result.nextOffset! })).toMatchObject({ error: 'row-exceeds-max-bytes', rowIndex: 2 })
    expect(cache.readField({ ...scope, rowIndex: 2, field: 'value' })).toMatchObject({ complete: false })
    expect(cache.page({ ...scope, offset: 3 })).toMatchObject({ items: [{ value: 'later' }], complete: true })
  }
})

it.each([512, 1024])('keeps the spill cursor in the built package entry at %s preview bytes', async maxInlineBytes => {
  const built = await import('@ningbainb/nbfast')
  const cache = new built.ResultCache()
  const scope = { sessionId: 'compiled-session', principalId: 'owner' }
  await writeFile(join(root, 'compiled.csv'), ['id,value', ...Array.from({ length: 6 }, (_, index) => index + ',' + 'x'.repeat(700))].join('\n'))
  const result = await built.readTableFile(root, { path: 'compiled.csv', offset: 1, limit: 3 }, { ...scope, cache, maxInlineBytes })
  if (!('ref' in result) || result.ref === undefined) throw new Error('expected a built table reference')
  const first = maxInlineBytes === 512 ? 1 : 2
  expect(result.nextOffset).toBe(first)
  const remainder = cache.page({ ...scope, refId: result.ref.refId, offset: result.nextOffset!, fields: ['id'] })
  expect([...result.rows.map(row => row.id), ...remainder.items!.map(row => row.id)]).toEqual(['1', '2', '3', '4', '5'])
})

it('projects ordinary and special column names in request order using the first duplicate header', async () => {
  await writeFile(join(root, 'values.csv'), 'id,name,__proto__,name,ignore\r\n1,first,proto,last,"skip\r\nthis"\r\n2,"two, ""quoted""",second,other,end\r\n3,short')
  const result = await readTableFile(root, { path: 'values.csv', offset: 1, limit: 1, columns: ['__proto__', 'unknown', 'name', 'name'] })
  expect(result).toMatchObject({ headers: ['__proto__', 'name', 'name'], totalRows: 3, nextOffset: 2, spilled: false })
  expect(Object.keys(result.rows![0])).toEqual(['__proto__', 'name'])
  expect(result.rows![0]['__proto__']).toBe('second')
  expect(result.rows![0].name).toBe('two, "quoted"')
})

it('keeps the whole projected table reachable by reference when a middle page spills', async () => {
  await writeFile(join(root, 'values.tsv'), 'id\tvalue\tx\r1\t"one\ntwo"\t"ignored\tfield"\r2\t' + 'x'.repeat(400) + '\tanything\n3\n')
  const cache = new ResultCache()
  const result = await readTableFile(root, { path: 'values.tsv', offset: 1, limit: 1, columns: ['value', 'id'] }, {
    cache, sessionId: 's', maxInlineBytes: 64,
  })
  expect(result).toMatchObject({ totalRows: 3, spilled: true, rows: [{ value: 'x'.repeat(400), id: '2' }] })
  const page = cache.page({ sessionId: 's', refId: result.ref!.refId })
  expect(page.items).toEqual([{ value: 'one\ntwo', id: '1' }, { value: 'x'.repeat(400), id: '2' }, { value: '', id: '3' }])
})
