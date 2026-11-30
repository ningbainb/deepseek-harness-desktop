import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import { ResultCache } from '../src/host/result-cache.ts'
import { FastOpsController } from '../src/host/tool-registry.ts'

const owner = { sessionId: 's', principalId: 'owner' }
const input = { ...owner, producerTool: 'fast_read_files', ttlMs: 0 }

describe('fast_result field paging', () => {
  it('recovers the original row from a filtered, projected page and reads its exact file content', () => {
    const cache = new ResultCache()
    const content = ('\t"\\\n中\u{20000}\u0001\uD800x\uDC00').repeat(11_000)
    const small = { kind: 'yes', content: 'fits' }
    const items = [{ kind: 'no' }, small, { kind: 'no' }, { kind: 'yes', content, extra: 'private note' }]
    const { refId } = cache.put({ ...input, items })
    const page = { ...owner, refId, fields: ['content'], equals: { kind: 'yes' }, maxBytes: 65536 }
    expect(cache.page(page)).toMatchObject({ items: [{ content: 'fits' }], nextOffset: 1, totalFiltered: 2 })
    const overflow = cache.page({ ...page, offset: 1 })
    expect(overflow).toMatchObject({ ok: false, error: 'row-exceeds-max-bytes', rowIndex: 3, fieldNames: ['content'] })

    const chunks: string[] = []
    let start: number | null = 0
    do {
      const part = cache.readField({ ...owner, refId, rowIndex: 3, field: 'content', start, maxBytes: 1024 })
      expect(part.ok).toBe(true)
      if (!part.ok) throw new Error(part.error)
      expect(part.encoding).toBe('text')
      expect(Buffer.byteLength(JSON.stringify(part.text), 'utf8')).toBeLessThanOrEqual(1024)
      chunks.push(part.text)
      if (!part.complete) expect(part.nextStart).toBe(start + part.text.length)
      start = part.nextStart
    } while (start !== null)
    expect(chunks.join('')).toBe(content)
    expect(cache.stats().totalRefs).toBe(1)
    expect(cache.page({ ...page, offset: 1, fields: ['kind'] }).items).toEqual([{ kind: 'yes' }])
  })

  it('replays JSON fields, including arrays, scalars and empty values', () => {
    const cache = new ResultCache()
    const values = { data: { a: ['x'.repeat(70500), '中'] }, list: [true, null], nil: null, count: 0, '': '' }
    const { refId } = cache.put({ ...input, items: [values] })
    for (const [field, value] of Object.entries(values)) {
      const parts: string[] = []
      let start: number | null = 0
      do {
        const part = cache.readField({ ...owner, refId, rowIndex: 0, field, start, maxBytes: 1024 })
        if (!part.ok) throw new Error(part.error)
        expect(part.encoding).toBe(typeof value === 'string' ? 'text' : 'json')
        parts.push(part.text)
        start = part.nextStart
      } while (start !== null)
      expect(parts.join('')).toBe(typeof value === 'string' ? value : JSON.stringify(value))
    }
  })

  it('checks raw row and cursor bounds, handles EOF, and does not split valid surrogate pairs', () => {
    const cache = new ResultCache()
    const content = 'x'.repeat(509) + '\u{20000}' + '\uD800'
    const { refId } = cache.put({ ...input, items: [{ content }] })
    const read = { ...owner, refId, rowIndex: 0, field: 'content', maxBytes: 512 }
    expect(cache.readField(read)).toMatchObject({ ok: true, text: 'x'.repeat(509), nextStart: 509 })
    expect(cache.readField({ ...read, start: 509 })).toMatchObject({ text: '\u{20000}\uD800', nextStart: null })
    expect(cache.readField({ ...read, start: content.length })).toMatchObject({ text: '', complete: true, nextStart: null })
    for (const start of [-1, 0.5, 510, content.length + 1, NaN, '1', null]) {
      expect(cache.readField({ ...read, start })).toMatchObject({ ok: false, error: 'invalid-field-start' })
    }
    for (const rowIndex of [-1, 1, 0.5, '0']) expect(cache.readField({ ...read, rowIndex }).ok).toBe(false)
    for (const field of ['toString', 'constructor', 'missing']) {
      expect(cache.readField({ ...read, field })).toMatchObject({ ok: false, error: 'field-not-found' })
    }
  })

  it('checks session, principal, expiration and release on each continuation; a field read keeps its reference hot', () => {
    let now = 1000
    const cache = new ResultCache({ now: () => now, getMaxRefs: () => 2 })
    const put = () => cache.put({ ...input, items: [{ line: 'a'.repeat(2000) }], ttlMs: 10 }).refId
    const refId = put()
    const idle = put()
    const read = { ...owner, refId, field: 'line', rowIndex: 0, start: 10, maxBytes: 512 }
    const missing = { ok: false, refId, error: 'reference-not-found' }
    expect(cache.readField({ ...read, sessionId: 'other', start: -1 })).toEqual(missing)
    expect(cache.readField({ ...read, principalId: 'other' })).toEqual(missing)
    expect(cache.readField(read).ok).toBe(true)
    const released = put()
    expect(cache.readField({ ...read, refId: idle }).error).toBe('reference-not-found')
    expect(cache.release(owner.sessionId, released, owner.principalId)).toBe(true)
    expect(cache.readField({ ...read, refId: released }).error).toBe('reference-not-found')
    now += 11
    expect(cache.readField(read)).toEqual(missing)
  })

  it('advertises and executes field reads through the registered tool, preserving page and release', () => {
    const ctx = new Context() as Context & Record<string, any>
    const tools = new Map<string, any>()
    ctx.tools = { register: (spec: any) => { tools.set(spec.name, spec) } }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    try {
      const spec = tools.get('fast_result')
      expect(spec.parameters.properties.action.enum).toEqual(expect.arrayContaining(['page', 'field', 'release']))
      const { refId } = controller.cache.put({ ...input, principalId: undefined, items: [{ a: 'abc' }] })
      const exec = (args: Record<string, unknown>) => spec.execute({ refId, ...args }, { agent: { session: { id: 's' } } })
      expect(exec({ action: 'field', rowIndex: 0, field: 'a' })).toMatchObject({ ok: true, text: 'abc', nextStart: null })
      expect(exec({ action: 'field', start: '0', rowIndex: 0, field: 'a' })).toMatchObject({ ok: false })
      expect(exec({ action: 'page' })).toMatchObject({ items: [{ a: 'abc' }], nextOffset: null })
      expect(exec({ action: 'release' })).toEqual({ ok: true, released: true })
      expect(exec({ action: 'field', rowIndex: 0, field: 'a' })).toEqual({ ok: false, refId, error: 'reference-not-found' })
    } finally {
      stop()
    }
  })

  it('filters cached JSON by value and keeps the raw row cursor for an oversized structured match', () => {
    const ctx = new Context() as Context & Record<string, any>
    const tools = new Map<string, any>()
    ctx.tools = { register: (spec: any) => { tools.set(spec.name, spec) } }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    try {
      const tag = { path: 'source.ts', lines: [2, 4] }
      const long = 'detail'.repeat(12_000)
      const { refId } = controller.cache.put({ ...input, principalId: undefined, items: [
        { id: 0, tag: { ...tag, lines: [4, 2] }, kind: ['excerpt'], text: 'different order' },
        { id: 1, tag, kind: ['excerpt'], text: 'fits' },
        { id: 2, tag, kind: ['excerpt'], text: long },
        { id: 3, tag: { ...tag, extra: true }, kind: ['excerpt'], text: 'different keys' },
      ] })
      const tool = tools.get('fast_result')
      const read = (args: Record<string, unknown>) =>
        tool.execute({ refId, ...args }, { agent: { session: { id: 's' } } })
      const request = { action: 'page', equals: { kind: ['excerpt'], tag: { lines: [2, 4], path: 'source.ts' } } }
      expect(read({ ...request, fields: ['id'], limit: 1 })).toMatchObject({
        ok: true, totalFiltered: 2, items: [{ id: 1 }], nextOffset: 1,
      })
      expect(read({ ...request, fields: ['text'], offset: 1 })).toMatchObject({
        ok: false, error: 'row-exceeds-max-bytes', rowIndex: 2, fieldNames: ['text'],
      })
      expect(read({ action: 'field', rowIndex: 2, field: 'text', start: long.length - 6 }))
        .toMatchObject({ ok: true, text: 'detail', complete: true })
    } finally {
      stop()
    }
  })
})
