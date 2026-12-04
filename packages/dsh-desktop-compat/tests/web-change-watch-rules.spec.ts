import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diffWatchText, MAX_HTML_BYTES, MAX_TEXT_BYTES, normalizeWatchPage, watchContentHash } from '../src/web-change-watch-content.ts'
import { WebChangeWatchRules } from '../src/web-change-watch-rules.ts'

const URL = 'https://status.example.test/current'
const INTERVAL = 15 * 60_000
const roots: string[] = []
const signal = () => new AbortController().signal
const yes = async () => true

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-change-watch-'))
  roots.push(root)
  const file = join(root, 'web-change-watch.json')
  const clock = { time: 1_000 }
  const owners = new Set(['alice', 'bob'])
  const fetch = vi.fn(async (url: string, _signal: AbortSignal) => ({ html: '<main>initial page</main>', url }))
  const open = () => new WebChangeWatchRules(file, { fetch }, owner => owners.has(owner), () => clock.time)
  return { rules: open(), open, clock, fetch, owners, file }
}

describe('webpage change watch', () => {
  it('checks URL uniqueness against the committed rules shared by two instances', async () => {
    const { rules, open } = await fixture()
    const second = open()
    await Promise.all([rules.list('alice'), second.list('alice')])
    const first = await rules.create('alice', URL, 15, signal(), yes)

    await expect(second.create('alice', URL, 15, signal(), yes)).rejects.toThrow('already watched')
    const other = await second.create('alice', 'https://other.example.test/', 30, signal(), yes)
    await expect(rules.list('alice')).resolves.toEqual([first, other])
  })

  it('keeps a newer baseline and unrelated rule after a slow check in another instance', async () => {
    const { rules, fetch, open, clock } = await fixture()
    const first = await rules.create('alice', URL, 15, signal(), yes)
    const otherWorker = open()
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<{ html: string; url: string }>()
    fetch.mockImplementationOnce(async () => { started.resolve(); return reply.promise })
    const pending = rules.tick()
    await started.promise
    clock.time += 1
    fetch.mockResolvedValueOnce({ html: '<p>newer baseline</p>', url: URL })
    await otherWorker.tick()
    const other = await otherWorker.create('alice', 'https://other.example.test/', 30, signal(), yes)
    clock.time += INTERVAL
    reply.resolve({ html: '<p>older response</p>', url: URL })
    await pending

    await expect(open().list('alice')).resolves.toContainEqual(other)
    fetch.mockImplementation(async url => ({ html: '<p>following baseline</p>', url }))
    await open().tick()
    await expect(open().history('alice', first.id)).resolves.toMatchObject({ changes: [{ removed: 'newer', added: 'following' }] })
  })

  it('requires explicit approval before storage or scheduled requests', async () => {
    const { rules, fetch, owners } = await fixture()
    const approve = vi.fn(async () => false)
    await expect(rules.create('alice', URL + '#details', 15, signal(), approve)).rejects.toThrow('not approved')
    expect(approve).toHaveBeenCalledExactlyOnceWith(URL, 15)
    await expect(rules.list('alice')).resolves.toEqual([])
    await rules.tick()
    expect(fetch).not.toHaveBeenCalled()

    for (const url of ['http://status.example.test/', 'https://user:pass@status.example.test/', 'https://localhost/',
      'https://printer.internal/', 'https://127.0.0.1/', 'https://2130706433/', 'https://[::1]/', 'https://status.example.test:444/']) {
      await expect(rules.create('alice', url, 15, signal(), approve)).rejects.toThrow('public HTTPS')
    }
    await expect(rules.create('alice', URL, 1, signal(), approve)).rejects.toThrow('interval')
    expect(approve).toHaveBeenCalledTimes(1)
    await expect(rules.create('alice', URL, 15, signal(), async () => {
      owners.delete('alice')
      return true
    })).rejects.toThrow('authorized Desktop owner')
    await rules.tick()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('discards a pending response if the stored baseline changed without moving the check cursor', async () => {
    const { rules, fetch, file } = await fixture()
    await rules.create('alice', URL, 15, signal(), yes)
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<{ html: string; url: string }>()
    fetch.mockImplementationOnce(async () => { started.resolve(); return reply.promise })
    const pending = rules.tick()
    await started.promise
    let restored = ''
    try {
      const document = JSON.parse(await readFile(file, 'utf8'))
      const text = 'restored baseline'
      document.rules[0].snapshot = { text, hash: watchContentHash(text) }
      restored = JSON.stringify(document)
      await writeFile(file, restored)
    } finally {
      reply.resolve({ html: '<p>older response</p>', url: URL })
      await pending
    }
    await expect(readFile(file, 'utf8')).resolves.toBe(restored)
  })

  it('discards the response when owner access is withdrawn before the final write', async () => {
    const { rules, fetch, file, owners } = await fixture()
    await rules.create('alice', URL, 15, signal(), yes)
    const before = await readFile(file, 'utf8')
    fetch.mockImplementationOnce(async url => {
      vi.spyOn(owners, 'has').mockReturnValueOnce(true).mockReturnValue(false)
      return { html: '<main>late page</main>', url }
    })
    await rules.tick()
    expect(fetch).toHaveBeenCalledOnce()
    await expect(readFile(file, 'utf8')).resolves.toBe(before)
  })

  it('persists a stable baseline and diff across restarts and ignores markup-only changes', async () => {
    const { rules, fetch, open, clock } = await fixture()
    const rule = await rules.create('alice', URL, 15, signal(), yes)
    expect(rule.baselineReady).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    await rules.tick()
    await rules.tick()
    expect(fetch).toHaveBeenCalledTimes(1)
    await expect(rules.history('alice', rule.id)).resolves.toMatchObject({ rule: { baselineReady: true }, changes: [] })
    await expect(rules.list('bob')).resolves.toEqual([])
    await expect(rules.history('bob', rule.id)).rejects.toThrow('not found')
    await expect(rules.remove('bob', rule.id, signal())).resolves.toBe(false)

    const restarted = open()
    clock.time += INTERVAL
    fetch.mockResolvedValueOnce({ html: '<main id="different"> initial <b>page</b><!-- irrelevant --></main><script>changed()</script>', url: URL })
    await restarted.tick()
    await expect(restarted.history('alice', rule.id)).resolves.toMatchObject({ changes: [] })

    clock.time += INTERVAL
    fetch.mockResolvedValueOnce({ html: '<main>updated page</main>', url: 'https://status.example.test/revised' })
    await restarted.tick()
    const history = await open().history('alice', rule.id)
    expect(history.rule).toMatchObject({ lastChangedAt: clock.time, nextCheckAt: clock.time + INTERVAL })
    expect(history.changes).toEqual([expect.objectContaining({
      at: clock.time, offset: 0, removed: 'initial', added: 'updated', removedLength: 7, addedLength: 7,
      previousHash: expect.stringMatching(/^[0-9a-f]{64}$/u), currentHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
    })])
    expect(history.changes[0]?.previousHash).not.toBe(history.changes[0]?.currentHash)
  })

  it('keeps the last good baseline through invalid content and requests, and caps change history', async () => {
    const { rules, fetch, clock } = await fixture()
    const { id } = await rules.create('alice', URL, 15, signal(), yes)
    await rules.tick()
    fetch.mockResolvedValueOnce({ html: 'different page', url: 'https://external.example.test/current' })
    clock.time += INTERVAL
    await rules.tick()
    await expect(rules.history('alice', id)).resolves.toMatchObject({ rule: { problem: expect.stringContaining('outside') }, changes: [] })
    fetch.mockRejectedValueOnce(new Error('sensitive request metadata'))
    clock.time += INTERVAL
    await rules.tick()
    await expect(rules.history('alice', id)).resolves.toMatchObject({ rule: { problem: 'The controlled public HTTPS request failed.' }, changes: [] })
    fetch.mockResolvedValueOnce({ html: '<script>render()</script>', url: URL })
    clock.time += INTERVAL
    await rules.tick()
    await expect(rules.history('alice', id)).resolves.toMatchObject({ rule: { problem: expect.stringContaining('invalid') }, changes: [] })

    for (let index = 0; index <= 20; index++) {
      fetch.mockResolvedValueOnce({ html: `page ${String(index).padStart(2, '0')}`, url: URL })
      clock.time += INTERVAL
      await rules.tick()
      if (index === 0) expect((await rules.history('alice', id)).changes[0]?.removed).toBe('initial page')
    }
    const history = await rules.history('alice', id)
    expect(history.rule.problem).toBeUndefined()
    expect(history.changes).toHaveLength(20)
    expect(history.changes[0]?.added).toBe('20')
    expect(history.changes.at(-1)?.added).toBe('1')
  })

  it('coalesces scheduler ticks, skips revoked owners, and discards an in-flight check when removed', async () => {
    const { rules, fetch, owners } = await fixture()
    const { id } = await rules.create('alice', URL, 15, signal(), yes)
    owners.delete('alice')
    await rules.tick()
    expect(fetch).not.toHaveBeenCalled()
    owners.add('alice')
    let release!: (page: { html: string; url: string }) => void
    const waiting = new Promise<{ html: string; url: string }>(resolve => { release = resolve })
    let started!: () => void
    const began = new Promise<void>(resolve => { started = resolve })
    fetch.mockImplementationOnce(async () => { started(); return waiting })
    const tick = rules.tick()
    expect(rules.tick()).toBe(tick)
    await began
    await expect(rules.remove('alice', id, signal())).resolves.toBe(true)
    expect(fetch.mock.calls[0]?.[1].aborted).toBe(true)
    release({ html: 'late content', url: URL })
    await tick
    await expect(rules.list('alice')).resolves.toEqual([])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('fails closed on corrupted persisted state', async () => {
    const { rules, fetch, file } = await fixture()
    await writeFile(file, '{"version":2,"rules":[]}')
    await expect(rules.tick()).rejects.toThrow('state is invalid')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('bounded webpage normalization', () => {
  it('normalizes visible text with stable entities, Unicode, and block spacing', () => {
    const page = '<!doctype html><head><title>ignored</title></head><!-- ignored --><main>'
      + '<h1 data-test=">">Cafe\u0301&nbsp;&amp; tea</h1><p>sa<b>me</b> &#27979;&#x8bd5;</p>'
      + '<style>hidden</style><script>hidden</script><template>hidden</template></main>'
    expect(normalizeWatchPage(page)).toBe('Café & tea same 测试')
    expect(normalizeWatchPage('<head><title>ignored</title><body><svg/><p>Status &AMP; updates</p></body>')).toBe('Status & updates')
  })

  it('enforces source, normalized text, and excerpt limits', () => {
    expect(() => normalizeWatchPage('a'.repeat(MAX_HTML_BYTES + 1))).toThrow('webpage exceeds')
    expect(() => normalizeWatchPage('字'.repeat(MAX_TEXT_BYTES))).toThrow('text exceeds')
    expect(diffWatchText('前' + '𠀀'.repeat(300) + '后', '前新后')).toEqual({
      offset: 1, removedLength: 300, addedLength: 1, removed: '𠀀'.repeat(240), added: '新',
    })
  })
})
