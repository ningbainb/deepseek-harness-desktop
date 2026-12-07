import { describe, expect, it } from 'vitest'
import { ResultCache } from '../src/host/result-cache.ts'

describe('nbfast ResultCache', () => {
  it.each(['', '路径\u{20000}\ud800'])('preserves text row boundaries and byte accounting with prefix %j', prefix => {
    const cache = new ResultCache()
    const text = ('x'.repeat(468) + '"' + 'y'.repeat(450) + '\\' + prefix + '\t\n\x1b\x7f' + 'z'.repeat(510)).repeat(5)
    const expected: { text: string }[] = []
    let row = ''
    for (const character of text) {
      if (Buffer.byteLength(JSON.stringify({ text: row + character })) > 480) {
        expected.push({ text: row })
        row = character
      } else row += character
    }
    expected.push({ text: row })
    const ref = cache.putText({ sessionId: 's', principalId: 'owner', producerTool: 'command_exec', ttlMs: 0, text })
    expect(ref?.totalItems).toBe(expected.length)
    expect(ref?.totalBytes).toBe(Buffer.byteLength(JSON.stringify(expected)))
    expect(cache.page({ sessionId: 's', principalId: 'owner', refId: ref!.refId, limit: 512, maxBytes: 16_384 })).toMatchObject({
      ok: true, items: expected, complete: true,
    })
  })

  it('measures scoped lookups and counts each automatic eviction once across Host diagnostics', () => {
    let now = 1000
    const cache = new ResultCache({ now: () => now, getMaxRefs: () => 2 })
    const store = (ttlMs = 0) => cache.put({
      sessionId: 's', principalId: 'owner', producerTool: 'read', ttlMs, items: [{ value: now }],
    }).refId
    const page = (refId: string, principalId = 'owner') => cache.page({ sessionId: 's', principalId, refId })
    expect(cache.stats()).toMatchObject({ hits: 0, misses: 0, hitRate: null, ttlEvictions: 0, capacityEvictions: 0 })
    const first = store(10)
    now++
    const second = store()
    expect(page(first).ok).toBe(true)
    expect(page(first, 'other')).toEqual({ ok: false, refId: first, error: 'reference-not-found' })
    expect(page('unknown')).toEqual({ ok: false, refId: 'unknown', error: 'reference-not-found' })
    now = 1011
    expect(page(first).ok).toBe(false)
    store()
    store()
    expect(page(second).ok).toBe(false)
    expect(cache.stats()).toMatchObject({ totalRefs: 2, totalItems: 2, hits: 1, misses: 4, hitRate: 0.2, ttlEvictions: 1, capacityEvictions: 1 })
    cache.reclaimAll()
    expect(cache.stats()).toMatchObject({ totalRefs: 0, hits: 1, misses: 4, ttlEvictions: 1, capacityEvictions: 1 })
  })
  it('counts byte-pressure evictions separately from explicit release and clear', () => {
    const cache = new ResultCache()
    const store = (value: string) => cache.put({ sessionId: 's', producerTool: 'read', ttlMs: 0, items: [{ value }] }).refId
    const released = store('released')
    expect(cache.release('s', released)).toBe(true)
    const retained = store('still available')
    const large = store('a'.repeat(16 * 1024 * 1024))
    expect(cache.page({ sessionId: 's', refId: large }).error).toBe('reference-not-found')
    expect(cache.page({ sessionId: 's', refId: retained }).items).toEqual([{ value: 'still available' }])
    expect(cache.release('s', retained)).toBe(true)
    store('cleared')
    expect(cache.clearSession('s')).toBe(1)
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, hitRate: 0.5, ttlEvictions: 0, capacityEvictions: 1 })
  })

  it('counts only live references as manually cleared after idle TTL expiry', () => {
    let now = 100
    const cache = new ResultCache({ now: () => now })
    const put = (sessionId: string, ttlMs: number) => cache.put({ sessionId, ttlMs, producerTool: 'read', items: [] })
    put('a', 10)
    put('a', 0)
    put('b', 30)
    put('b', 0)
    now = 111
    expect(cache.clearSession('a')).toBe(1)
    now = 131
    expect(cache.reclaimAll()).toBe(1)
    expect(cache.stats()).toMatchObject({ totalRefs: 0, totalBytes: 0, ttlEvictions: 2, capacityEvictions: 0 })
  })

  it('keeps inclusive TTL boundaries when earlier references are released or inserted later', () => {
    let now = 1000
    const cache = new ResultCache({ now: () => now })
    const put = (ttlMs: number) => cache.put({ sessionId: 's', producerTool: 'read', ttlMs, items: [{ ok: true }] }).refId
    const read = (refId: string) => cache.page({ sessionId: 's', refId }).ok
    const long = put(1000)
    const released = put(100)
    const short = put(200)
    cache.release('s', released)
    now = 1200
    expect(read(short)).toBe(true)
    now++
    expect(read(short)).toBe(false)
    expect(read(long)).toBe(true)
    now = 2001
    expect(read(long)).toBe(false)
  })

  it('supports equals filtering, fields projection, byte-bounded paging, and session isolation', () => {
    let now = 1000
    const cache = new ResultCache({ getMaxRefs: () => 2, now: () => now })

    const ref = cache.put({
      sessionId: 'sess-a',
      producerTool: 'fast_search',
      ttlMs: 5000,
      items: [
        { path: 'a.ts', line: 10, kind: 'error' },
        { path: 'b.ts', line: 20, kind: 'warn' },
        { path: 'c.ts', line: 30, kind: 'error' },
        { path: 'd.ts', line: 40, kind: 'error' },
      ],
    })

    // Cross-session read must fail.
    expect(cache.page({ sessionId: 'sess-b', refId: ref.refId })).toEqual({
      ok: false,
      refId: ref.refId,
      error: 'reference-not-found',
    })

    const page1 = cache.page({
      sessionId: 'sess-a',
      refId: ref.refId,
      equals: { kind: 'error' },
      fields: ['path', 'line'],
      offset: 0,
      limit: 2,
    })
    expect(page1.ok).toBe(true)
    expect(page1.totalFiltered).toBe(3)
    expect(page1.items).toEqual([
      { path: 'a.ts', line: 10 },
      { path: 'c.ts', line: 30 },
    ])
    expect(page1.nextOffset).toBe(2)
    expect(page1.complete).toBe(false)

    const page2 = cache.page({
      sessionId: 'sess-a',
      refId: ref.refId,
      equals: { kind: 'error' },
      fields: ['path'],
      offset: page1.nextOffset!,
      limit: 2,
    })
    expect(page2.items).toEqual([{ path: 'd.ts' }])
    expect(page2.complete).toBe(true)
    expect(page2.nextOffset).toBeNull()

    // TTL expiry removes stale references.
    now += 6000
    expect(cache.page({ sessionId: 'sess-a', refId: ref.refId }).ok).toBe(false)
  })

  it('keeps a freshly read reference when several tools run in the same millisecond', () => {
    const cache = new ResultCache({ getMaxRefs: () => 2, now: () => 42 })
    const store = () => cache.put({ sessionId: 's', producerTool: 'read', items: [], ttlMs: 0 }).refId
    const recent = store()
    const idle = store()
    expect(cache.page({ sessionId: 's', refId: recent }).ok).toBe(true)
    store()
    expect(cache.page({ sessionId: 's', refId: recent }).ok).toBe(true)
    expect(cache.page({ sessionId: 's', refId: idle }).ok).toBe(false)
  })

  it('keeps earlier results when two individually admissible payloads exceed the shared byte budget', () => {
    const cache = new ResultCache()
    const retained = cache.put({ sessionId: 'other', producerTool: 'read', ttlMs: 0, items: [{ value: 'previous' }] })
    const input = { sessionId: 'search', producerTool: 'fast_search', ttlMs: 0, items: [{ text: 'a'.repeat(8 * 1024 * 1024) }] }
    expect(cache.tryPutPair(input, input)).toBeUndefined()
    expect(cache.stats()).toMatchObject({ totalRefs: 1, totalBytes: retained.totalBytes })
    expect(cache.page({ sessionId: 'other', refId: retained.refId }).items).toEqual([{ value: 'previous' }])
  })

  it('evicts least-recently-accessed references when exceeding maxCachedRefs', () => {
    let now = 1000
    const cache = new ResultCache({ getMaxRefs: () => 2, now: () => ++now })
    const r1 = cache.put({ sessionId: 's', producerTool: 't', items: [{ id: 1 }], ttlMs: 60000 })
    const r2 = cache.put({ sessionId: 's', producerTool: 't', items: [{ id: 2 }], ttlMs: 60000 })
    cache.page({ sessionId: 's', refId: r1.refId }) // touch r1 so r2 is LRU
    const r3 = cache.put({ sessionId: 's', producerTool: 't', items: [{ id: 3 }], ttlMs: 60000 })

    expect(cache.page({ sessionId: 's', refId: r2.refId }).ok).toBe(false)
    expect(cache.page({ sessionId: 's', refId: r1.refId }).ok).toBe(true)
    expect(cache.page({ sessionId: 's', refId: r3.refId }).ok).toBe(true)
  })
})
