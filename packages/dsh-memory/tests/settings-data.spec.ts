import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryPublicItem } from '../src/core/schema.ts'
import { filterMemoryItems, memoryExpiryDraft, memoryExpiryTimestamp, readMemoryCatalog, readMemorySource } from '../src/client/settings-data.ts'

const item = (id: string, changes: Partial<MemoryPublicItem> = {}): MemoryPublicItem => ({
  id, scope: 'global', content: 'Short summaries', tags: ['Preference'], pinned: false,
  source: 'explicit', createdAt: 100, updatedAt: 100, ...changes,
})

describe('memory settings list', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('searches content, tags and known targets in the selected scope', () => {
    const items = [
      item('global'),
      item('another-workspace', { scope: 'workspace', workspaceId: 'bravo' }),
      item('workspace', { scope: 'workspace', workspaceId: 'alpha', tags: ['Engineering'] }),
      item('session', { scope: 'session', sessionId: 'alpha', tags: ['Engineering'] }),
    ]
    expect(filterMemoryItems(items, 'workspace', ' ALPHA  engineering Short ')).toEqual([items[2]])
    expect(filterMemoryItems(items, 'session', 'alpha')).toEqual([items[3]])
  })

  it('shows pinned items first and newest edits within each group without changing source order', () => {
    const items = [item('old'), item('recent', { updatedAt: 300 }), item('pinned', { pinned: true })]
    expect(filterMemoryItems(items, 'all', '')).toEqual([items[2], items[1], items[0]])
    expect(items.map(entry => entry.id)).toEqual(['old', 'recent', 'pinned'])
  })

  it('passes cancellation to both principal-scoped reads and preserves a real empty result', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true, items: [] }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()
    await expect(readMemoryCatalog(signal)).resolves.toEqual({ items: [], pending: [] })
    expect(fetch.mock.calls).toEqual([
      ['/api/dsh-memory/items?view=manage&refresh=1', { cache: 'no-store', signal }],
      ['/api/dsh-memory/pending', { cache: 'no-store', signal }],
    ])
  })

  it('rejects an incomplete or failed result in place of presenting an empty catalog', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, items: [item('allowed')] }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: false, code: 'scope-unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [] }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()
    await expect(readMemoryCatalog(signal)).rejects.toThrow('invalid memory response')
    await expect(readMemoryCatalog(signal)).rejects.toMatchObject({ code: 'scope-unavailable' })
  })
})

describe('memory expiry editing', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses local minutes while preserving the exact saved instant in a repeated hour', () => {
    vi.stubEnv('TZ', 'America/New_York')
    const saved = 1_793_514_659_417
    const draft = memoryExpiryDraft(saved)
    expect(draft.value).toBe('2026-11-01T01:30')
    expect(memoryExpiryTimestamp(draft)).toBe(saved)
    expect(memoryExpiryTimestamp({ ...draft, value: '2026-11-06T13:30' })).toBe(1_793_989_800_000)
  })

  it('rejects impossible dates and skipped local minutes instead of normalizing them', () => {
    vi.stubEnv('TZ', 'America/New_York')
    for (const value of ['2026-02-29T12:00', '2026-03-08T02:30', '2026-03-08T24:01', '1793514659417']) {
      expect(memoryExpiryTimestamp({ value })).toBeNull()
    }
  })

  it('keeps out-of-range legacy instants until the expiry is explicitly cleared', () => {
    const draft = memoryExpiryDraft(Number.MAX_SAFE_INTEGER)
    expect(draft.value).toBe('')
    expect(memoryExpiryTimestamp(draft)).toBe(Number.MAX_SAFE_INTEGER)
    expect(memoryExpiryTimestamp(memoryExpiryDraft())).toBeUndefined()
    expect(memoryExpiryTimestamp({ ...memoryExpiryDraft(1_793_514_659_417), value: '' })).toBeUndefined()
  })
})

describe('memory source evidence', () => {
  const source = { sessionId: 'session-source', seq: 12, time: 80 }

  afterEach(() => vi.unstubAllGlobals())

  it('reads the exact item revision and preserves both kinds of evidence', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true, source, replacesUpdatedAt: 99 }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()

    await expect(readMemorySource('memory-id', 100, signal)).resolves.toEqual({ source, replacesUpdatedAt: 99 })
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/dsh-memory/source?id=memory-id&updatedAt=100', { cache: 'no-store', signal })
  })

  it('accepts zero and legacy-range timestamps even without a source turn', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, source: null, replacesUpdatedAt: 0 }))
      .mockResolvedValueOnce(Response.json({ ok: true, source: null, replacesUpdatedAt: 8_640_000_000_000_001 }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()

    await expect(readMemorySource('memory-id', 1, signal)).resolves.toEqual({ replacesUpdatedAt: 0 })
    await expect(readMemorySource('memory-id', Number.MAX_SAFE_INTEGER, signal)).resolves.toEqual({ replacesUpdatedAt: 8_640_000_000_000_001 })
  })

  it('preserves a verified turn when an older Host omits replacement evidence', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, source }))
      .mockResolvedValueOnce(Response.json({ ok: true, source: null }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()

    await expect(readMemorySource('memory-id', 100, signal)).resolves.toEqual({ source })
    await expect(readMemorySource('memory-id', 100, signal)).resolves.toEqual({})
  })

  it.each([-1, 4.5, '22', null, 100, 101, Number.MAX_SAFE_INTEGER + 1])(
    'omits the invalid replacement version %s while preserving the source turn', async replacesUpdatedAt => {
      vi.stubGlobal('fetch', async () => Response.json({ ok: true, source, replacesUpdatedAt }))
      const { signal } = new AbortController()
      await expect(readMemorySource('memory-id', 100, signal)).resolves.toEqual({ source })
    },
  )

  it('rejects a malformed turn and drops a cancelled response for a previous revision', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, source: { ...source, seq: -1 }, replacesUpdatedAt: 99 }))
      .mockResolvedValueOnce(Response.json({ ok: true, source: null, replacesUpdatedAt: 99 }))
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()

    await expect(readMemorySource('memory-id', 100, controller.signal)).rejects.toThrow('invalid memory source response')
    const stale = readMemorySource('memory-id', 100, controller.signal)
    controller.abort()
    await expect(stale).rejects.toMatchObject({ name: 'AbortError' })
  })
})
