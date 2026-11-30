import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readTableFile } from '../src/host/file-ops.ts'
import { ResultCache } from '../src/host/result-cache.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'nbfast-table-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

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
