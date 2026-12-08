import { expect, it } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import { denoiseCommandOutput } from '../src/host/command-output.ts'
import { ResultCache } from '../src/host/result-cache.ts'

const scope = { sessionId: 'workspace', principalId: 'user' }
const input = { ...scope, ttlMs: 0, producerTool: 'fast_read_table' }
const settings = defaultSettings().denoise

it('rejects an invalid selector in full, including the first criterion or column beyond the documented limits', () => {
  const cache = new ResultCache()
  const keys = Array.from({ length: 33 }, (_, i) => 'key' + i)
  const row = Object.fromEntries(keys.map(key => [key, 'yes']))
  const multiByte = '\u{20000}'.repeat(128)
  const { refId } = cache.put({ ...input, items: [{ ...row, '': 'empty key', [multiByte]: 'long key' }] })
  const query = { ...scope, refId }
  const valid = Object.fromEntries(keys.slice(0, 16).map(key => [key, 'yes']))
  expect(cache.page({ ...query, equals: valid, fields: keys.slice(0, 32) }).items).toEqual([
    Object.fromEntries(keys.slice(0, 32).map(key => [key, 'yes'])),
  ])
  for (const equals of [{ ...valid, key16: 'does not match' }, null, ['wrong'], 'wrong']) {
    expect(cache.page({ ...query, equals })).toEqual({ ok: false, refId, error: 'invalid-equals' })
  }
  for (const fields of [keys, [multiByte + 'x'], [4], 'wrong', null]) {
    expect(cache.page({ ...query, fields })).toEqual({ ok: false, refId, error: 'invalid-fields' })
  }
  expect(cache.page({ ...query, fields: ['', multiByte] }).items).toEqual([{ '': 'empty key', [multiByte]: 'long key' }])
  expect(cache.page({ ...query, sessionId: 'other', fields: keys }).error).toBe('reference-not-found')
})

it('stops streamed publication as soon as a row crosses the cache cap and keeps existing entries', () => {
  const cache = new ResultCache()
  const { refId } = cache.put({ ...input, items: [{ saved: 1 }] })
  const chunk = { data: 'x'.repeat(1024 * 1024) }
  let produced = 0
  let closed = false
  function* rows() {
    try {
      for (let i = 0; i < 50; i++) { produced++; yield chunk }
    } finally { closed = true }
  }
  expect(cache.tryPutRows({ ...input, items: rows() })).toBeUndefined()
  expect(produced).toBe(16)
  expect(closed).toBe(true)
  expect(cache.stats()).toMatchObject({ totalRefs: 1, capacityEvictions: 1 })
  expect(cache.page({ ...scope, refId }).items).toEqual([{ saved: 1 }])
})

it('counts streamed snapshots exactly including empty arrays, commas, Unicode and escaped fields', () => {
  const cache = new ResultCache()
  const values = Array.from({ length: 1050 }, (_, i) => ({ i, text: 'quoted "tab\t, slash\\\n\u{20000}' }))
  for (const items of [[], values.slice(0, 1), values]) {
    const ref = cache.tryPutRows({ ...input, items: items.values() })!
    expect(ref.totalItems).toBe(items.length)
    expect(ref.totalBytes).toBe(Buffer.byteLength(JSON.stringify(items)))
    const read = { ...scope, refId: ref.refId, fields: ['i', 'text'] }
    const replay = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = cache.page({ ...read, offset })
      replay.push(...page.items!)
      offset = page.nextOffset!
    }
    expect(replay).toEqual(items)
    expect(cache.page({ ...read, principalId: 'other' }).error).toBe('reference-not-found')
  }
})

it('keeps structured snapshots stable across producer changes and changes to previously returned pages', () => {
  const cache = new ResultCache()
  const row = { group: 'source', detail: { words: ['before'] } }
  const requests = { ...input, items: [row] }
  const single = cache.put(requests)
  const [first, second] = cache.tryPutPair(requests, requests)!
  row.group = 'changed'
  row.detail.words.push('new')
  requests.items.length = 0
  for (const { refId } of [single, first, second]) {
    const query = { ...scope, refId, equals: { group: 'source' } }
    expect(cache.page(query).totalFiltered).toBe(1)
    const [copy] = cache.page({ ...query, fields: ['detail'] }).items!
    const detail = copy.detail as { words: string[] }
    detail.words.pop()
    expect(cache.readField({ ...scope, refId, rowIndex: 0, field: 'detail' })).toMatchObject({
      ok: true, text: '{"words":["before"]}',
    })
  }
})

it('resolves random and sequential filtered offsets against the immutable source order', () => {
  const cache = new ResultCache()
  const items = Array.from({ length: 12_431 }, (_, id) => ({ id, group: id % 5, odd: id % 2 !== 0 }))
  const { refId } = cache.put({ ...input, items })
  for (const group of [0, 1, 0]) {
    const matching = items.filter(item => item.group === group && item.odd)
    for (const offset of [0, 1, 62, 63, 64, 65, 126, 127, 128, 500, 890, matching.length - 2, matching.length + 3, 0]) {
      const page = cache.page({ ...scope, refId, offset, limit: 15, fields: ['id'], equals: { group, odd: true } })
      expect(page.totalFiltered).toBe(matching.length)
      expect(page.items).toEqual(matching.slice(offset, offset + 15).map(({ id }) => ({ id })))
      expect(page.nextOffset).toBe(offset + 15 >= matching.length ? null : offset + 15)
    }
  }
})

it('releases only live references and attributes a timed-out reference to TTL once', () => {
  let now = 1
  const cache = new ResultCache({ now: () => now })
  const metadata = cache.put({ ...input, items: [], ttlMs: 10 })
  const { refId } = metadata
  Object.assign(metadata, { ttlMs: 0, totalBytes: 0 })
  now = 12
  expect(cache.release(scope.sessionId, refId, scope.principalId)).toBe(false)
  expect(cache.stats()).toMatchObject({ totalRefs: 0, ttlEvictions: 1, hits: 0, misses: 0 })
})

it('preserves TAP skip and TODO reasons and stderr before carriage returns', () => {
  const passed = Array.from({ length: 140 }, (_, i) => `ok ${i + 1} - passing ordinary case`)
  const raw = [
    ...passed, 'ok 141 - Windows-only fixture # SKIP on this platform',
    'ok 142 - pending feature # TODO needs a maintainer',
    'not ok 143 - failing case', '[stderr]', 'Error: write failed\rprogress stopped',
  ].join('\r\n')
  const view = denoiseCommandOutput(raw, 'node --test', settings)
  expect(view).toContain('ok 141 - Windows-only fixture # SKIP on this platform')
  expect(view).toContain('ok 142 - pending feature # TODO needs a maintainer')
  expect(view).toContain('not ok 143 - failing case')
  expect(view).toContain('Error: write failed')
  expect(view).toContain('progress stopped')
  expect(view).toContain('[140 successful test records omitted]')
})

it('folds the Node TAP timing envelope for successful tests and preserves other diagnostics', () => {
  const passed = Array.from({ length: 80 }, (_, i) => [
    `# Subtest: inventory fixture ${i + 1}`, `ok ${i + 1} - inventory fixture ${i + 1}`,
    '  ---', '  duration_ms: 0.125', "  type: 'test'", '  ...',
  ]).flat()
  const details = [
    '# Subtest: useful passing diagnostic', 'ok 81 - useful passing diagnostic',
    '  ---', '  duration_ms: 0.5', "  type: 'test'", '  diagnostic: fallback was exercised', '  ...',
    '# Subtest: skipped fixture', 'ok 82 - skipped fixture # SKIP not supported',
    '  ---', '  duration_ms: 0.75', "  type: 'test'", '  ...',
    '# Subtest: broke during export', 'not ok 83 - broke during export',
    '  ---', '  duration_ms: 0.875', "  type: 'test'", '  error: missing result', '  ...',
    '1..83', '# pass 81', '# fail 1', '# skipped 1', '[stderr]',
    '# Subtest: stdout-like text on stderr', 'ok 1 - stdout-like text on stderr',
    '  ---', '  duration_ms: 0.125', "  type: 'test'", '  ...',
  ]
  const raw = ['TAP version 13', ...passed, ...details].join('\r\n')
  const view = denoiseCommandOutput(raw, 'node --test --test-reporter=tap', settings)
  expect(view).not.toContain('inventory fixture')
  expect(view).toContain('[81 successful test records omitted]')
  expect(view).toContain(details.filter(line => line !== 'ok 81 - useful passing diagnostic').join('\n'))
  expect(view?.match(/duration_ms: 0\.125/gu)).toHaveLength(1)
  expect(denoiseCommandOutput(raw, 'node --test', { ...settings, test: false })).toBeUndefined()
})

it('compacts cargo test success records while keeping failures, ignored tests, and the suite summary', () => {
  const passed = Array.from({ length: 128 }, (_, i) => `test module::case_${i} ... ok`)
  const rest = ['test module::flaky ... ignored, needs network', 'test module::broken ... FAILED',
    'assertion failed at line 19', 'test result: FAILED. 128 passed; 1 failed; 1 ignored']
  const raw = [...passed, ...rest].join('\n')
  const view = denoiseCommandOutput(raw, 'cargo test --workspace', settings)
  for (const record of rest) expect(view).toContain(record)
  expect(view).toContain('[128 successful test records omitted]')
  expect(denoiseCommandOutput(raw, 'cargo test --workspace', { ...settings, test: false })).toBeUndefined()
})

it.each(['short', 'long'])('keeps staged and unstaged examples separate in %s Git status', format => {
  const rows = (staged: boolean) => Array.from({ length: 55 }, (_, i) => {
    const path = (staged ? 'staged' : 'working') + '/long-directory/example-file-' + i + '.ts'
    if (format === 'short') return (staged ? 'M  ' : ' M ') + path
    return '\tmodified:   ' + path
  })
  const staged = rows(true)
  const working = rows(false)
  const raw = (format === 'short' ? [...staged, ...working] :
    ['Changes to be committed:', ...staged, '', 'Changes not staged for commit:', ...working]).join('\n')
  const view = denoiseCommandOutput(raw, format === 'short' ? 'git status --short' : 'git status', settings)
  expect(view).toContain(staged[11])
  expect(view).toContain(working[11])
  expect(view).not.toContain(staged[12])
  expect(view).not.toContain(working[12])
  expect(view?.match(/43 more Git status entries/g)).toHaveLength(2)
})
