import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerateOptions } from '../src/host-sdk-adapter.ts'
import { asidePrivacy, createAsideAnswer, isDirectAsideProvider } from '../src/session-aside.ts'
import type { MobileApiProxy } from '../src/mobile-contract.ts'
import { prompt } from '../src/mobile/api.ts'
import { isImageEnvelope } from '../src/mobile-images.ts'

afterEach(() => vi.unstubAllGlobals())

describe('identified mobile submissions', () => {
  it('preserves attachment order, bytes, names, and text on the wire', async () => {
    const images = [{ type: 'image' as const, mediaType: 'image/png' as const, data: 'AQID', name: '图.png' }]
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      const req = JSON.parse(String(options.body))
      expect(req.payload.content).toEqual([{ type: 'text', text: ' a\n' }, ...images])
      expect(isImageEnvelope(req)).toBe(true)
      return Response.json({ type: 'server-response', rpcId: req.rpcId, result: { ok: true, value: { accepted: true } } })
    })
    await prompt('image-session', ' a\n', 'queue', images)
    expect(isImageEnvelope({ payload: { content: [{ type: 'image', mediaType: 'image/svg+xml', data: 'AQID' }] } })).toBe(false)
    expect(isImageEnvelope({ payload: { content: [...images, ...images, ...images, ...images] } })).toBe(false)
  })
  it.each([false, true])('reconciles the original identity after loss (in recent window = %s)', async present => {
    const calls: Array<{ method: string; rpcId: string; payload: any }> = []
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      const req = JSON.parse(String(options.body))
      calls.push(req)
      if (calls.length === 1) throw new Error('reply lost')
      const events = present ? [{ event: { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: calls[0]!.rpcId } }] } } }] : []
      const value = req.method === 'session.history' ? { events } : { accepted: true }
      return Response.json({ type: 'server-response', rpcId: req.rpcId, result: { ok: true, value } })
    })
    const id = present ? 'received' : 'absent'
    await expect(prompt(id, ' text\n ', 'steer')).rejects.toThrow()
    await Promise.all([prompt(id, ' text\n ', 'steer'), prompt(id, ' text\n ', 'steer')])
    expect(calls.map(call => call.method)).toEqual(present ? ['session.prompt', 'session.history'] : ['session.prompt', 'session.history', 'session.prompt'])
    expect(calls[0]!.payload).toMatchObject({ mode: 'steer', content: [{ type: 'text', text: ' text\n ' }] })
    if (!present) expect(calls[2]!.rpcId).toBe(calls[0]!.rpcId)
  })
})

function proxy() {
  const response = (value: unknown) => ({ rpcId: 'id', result: { ok: true, value } })
  const event = (type: string, data: unknown) => ({ event: { type, data } })
  return { sessions: {
    prompt: vi.fn(() => { throw new Error('unexpected main prompt') }),
    history: vi.fn(async () => response({ events: [
      event('system/message', { content: [{ type: 'text', text: 'system-hidden' }] }),
      event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'visible-user' }] }),
      event('assistant/message', { message: { content: [{ type: 'reasoning', text: 'hidden-reason' }, { type: 'text', text: 'visible-answer' }] } }),
      event('tool/call', { arguments: 'tool-secret' }),
    ] })),
    models: vi.fn(async () => response({ current: { provider: 'fixture', model: 'm' }, routable: true })),
  } }
}

describe('read-only aside', () => {
  const standalone = asidePrivacy(() => undefined, () => false)
  it('sends the selected excerpt as a separate screened field and drops it on a question-only retry', async () => {
    const p = proxy()
    const inputs: unknown[] = []
    const raw = 'q'.repeat(800)
    const prepare = vi.fn((_selection, texts: readonly string[]) => texts.map(text => text === raw ? '[screened]' : text))
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, () => async function* (options) {
      const part = options.messages[0]?.content[0]
      if (part?.type === 'text') inputs.push(JSON.parse(part.text))
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }, prepare)
    const ask = (extra: Record<string, unknown>) => answer({ sessionId: 's', mode: 'btw', question: 'explain', ...extra },
      new AbortController().signal, () => true)
    await ask({ quote: raw })
    expect(prepare.mock.lastCall?.[1]).toContain(raw)
    expect(inputs[0]).toMatchObject({ question: 'explain', quote: '[screened]' })
    expect(JSON.stringify(inputs[0])).not.toContain(raw)
    p.sessions.history.mockClear()
    await ask({ quote: raw, context: 'question-only' })
    expect(prepare.mock.lastCall?.[1]).not.toContain(raw)
    expect(inputs[1]).toEqual({ question: 'explain', history: [], snapshot: '' })
    expect(p.sessions.history).not.toHaveBeenCalled()
  })
  it.each(['', '  ', 11, null, 'x'.repeat(801)])('rejects an invalid excerpt before reading a snapshot', async quote => {
    const p = proxy()
    const stream = vi.fn()
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, stream, standalone)
    await expect(answer({ sessionId: 's', mode: 'btw', question: 'why?', quote }, new AbortController().signal, () => true)).rejects.toThrow('invalid')
    expect(p.sessions.history).not.toHaveBeenCalled()
    expect(stream).not.toHaveBeenCalled()
  })
  it('uses the configured session model with bounded visible text, isolates Side history, and omits it from BTW', async () => {
    const p = proxy()
    const calls: GenerateOptions[] = []
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, () => async function* (options) {
      calls.push(options)
      yield { type: 'reasoning-delta', index: 0, text: 'output-hidden' }
      yield { type: 'text-delta', index: 0, text: 'visible' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }, standalone)
    const base = { sessionId: 'one', question: 'how?', history: [{ role: 'user', text: 'private-side-turn' }] }
    for (const mode of ['side', 'btw']) await expect(answer({ ...base, mode }, new AbortController().signal, () => true)).resolves.toEqual({ text: 'visible' })
    expect(calls[0]?.tools).toEqual([])
    expect(calls[0]?.provider).toBe('fixture')
    const side = JSON.stringify(calls[0]?.messages)
    expect(side).toContain('private-side-turn')
    expect(side).toContain('visible-user')
    expect(side).toContain('visible-answer')
    expect(side).not.toMatch(/system-hidden|hidden-reason|tool-secret/)
    expect(JSON.stringify(calls[1]?.messages)).not.toContain('private-side-turn')
    expect(p.sessions.prompt).not.toHaveBeenCalled()
  })
  it('rejects unauthorized reads, unsupported routes and revoked responses', async () => {
    const p = proxy()
    const request = { sessionId: 's1', question: 'q', mode: 'btw' }
    const signal = new AbortController().signal
    const unsupported = createAsideAnswer(p as unknown as MobileApiProxy, () => undefined, standalone)
    await expect(unsupported(request, signal, () => false)).rejects.toThrow()
    expect(p.sessions.history).not.toHaveBeenCalled()
    await expect(unsupported(request, signal, () => true)).rejects.toThrow()
    let authorized = true
    const revoked = createAsideAnswer(p as unknown as MobileApiProxy, () => async function* () {
      authorized = false
      yield { type: 'text-delta', index: 0, text: 'sensitive' }
    }, standalone)
    await expect(revoked(request, signal, () => authorized)).rejects.toThrow()
    expect(isDirectAsideProvider('custom', [{ provider: 'custom', settingsNs: 'llm-pi-ai' }])).toBe(true)
    expect(isDirectAsideProvider('unknown', [])).toBe(false)
    expect(isDirectAsideProvider('antigravity-cli', [{ provider: 'antigravity-cli', settingsNs: 'llm-pi-ai' }])).toBe(false)
  })
  it('checks question, history and visible snapshot against the resolved Host model before any stream starts', async () => {
    const p = proxy()
    const stream = vi.fn<() => AsyncGenerator<never>>()
    const guard = { prepare: vi.fn(() => undefined) }
    const services = new Map<string, unknown>([['desktopPrivacyShield', { getConfig: () => ({ dlp: { mode: 'warn-confirm' } }) }]])
    const protect = asidePrivacy(key => services.get(key), () => true)
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, () => stream, protect)
    const request = { sessionId: 's', mode: 'side', question: 'new-question', history: [
      { role: 'assistant', text: 'past-answer', extra: 'private-extra' },
    ], sendOriginal: true, confirmed: true, model: 'localhost' }
    const ask = (data = request) => answer(data, new AbortController().signal, () => true)
    await expect(ask()).rejects.toThrow('aside-privacy-unavailable')
    services.set('outboundPromptDlp', guard)
    await expect(ask()).rejects.toThrow('aside-privacy-review')
    expect(guard.prepare).toHaveBeenLastCalledWith({ provider: 'fixture', model: 'm' }, [
      'new-question', 'User: visible-user\nAssistant: visible-answer', 'past-answer',
    ])
    expect(stream).not.toHaveBeenCalled()
    const only = { ...request, context: 'question-only' }
    p.sessions.history.mockClear()
    await expect(ask(only)).rejects.toThrow('aside-privacy-review')
    expect(guard.prepare).toHaveBeenLastCalledWith({ provider: 'fixture', model: 'm' }, ['new-question', ''])
    expect(p.sessions.history).not.toHaveBeenCalled()
    expect(stream).not.toHaveBeenCalled()
  })
  it('only sends the text returned by privacy checks and projects each history entry to role and text', async () => {
    const p = proxy()
    const calls: GenerateOptions[] = []
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, () => async function* (options) {
      calls.push(options)
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }, (_selection, texts) => texts.map((_, i) => 'sanitized-' + i))
    await answer({ sessionId: 's', mode: 'side', history: [{ role: 'user', text: 'private', extra: 'private-extra' }], question: 'private' },
      new AbortController().signal, () => true)
    const part = calls[0]?.messages[0]?.content[0]
    expect(part?.type === 'text' && JSON.parse(part.text)).toEqual({ question: 'sanitized-0', snapshot: 'sanitized-1', history: [{ role: 'user', text: 'sanitized-2' }] })
  })
  it('restores side replies on the local owner surface only', async () => {
    const p = proxy()
    const restore = vi.fn(() => 'local original')
    const guard = { prepare: (_selection: unknown, texts: readonly string[]) => texts.map(() => 'masked'), restore }
    const prepare = asidePrivacy(name => name === 'outboundPromptDlp' ? guard : undefined, () => true)
    const answer = createAsideAnswer(p as unknown as MobileApiProxy, () => async function* () {
      yield { type: 'text-delta', index: 0, text: 'masked' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }, prepare)
    const request = { sessionId: 's', mode: 'side', history: [], question: 'fixture' }
    const signal = new AbortController().signal
    await expect(answer(request, signal, () => true)).resolves.toEqual({ text: 'masked' })
    expect(restore).not.toHaveBeenCalled()
    await expect(answer(request, signal, () => true, true)).resolves.toEqual({ text: 'local original' })
    expect(restore).toHaveBeenCalledTimes(1)
  })
  it('checks credential markers before the snapshot tail can cut them off', async () => {
    const p = proxy()
    const marker = '-----BEGIN PRIVATE KEY-----'
    const row = (text: string) => ({ event: { type: 'user/message', data: { content: [{ type: 'text', text }] } } })
    const context = ['x'.repeat(1200), marker + 'a'.repeat(1160), ...Array<string>(4).fill('x'.repeat(1175))]
    const quoted = context.map(value => 'User: ' + value).join('\n')
    expect(quoted.slice(-4800)).not.toContain(marker)
    const gateway = { sessions: { ...p.sessions, history: async () => ({ result: { ok: true, value: { events: context.map(row) } } }) } }
    const stream = vi.fn<() => AsyncGenerator<never>>()
    const answer = createAsideAnswer(gateway as unknown as MobileApiProxy, () => stream, (_selection, texts) => {
      if (texts.some(text => text.includes(marker))) throw new Error('aside-privacy-review')
      return texts
    })
    await expect(answer({ sessionId: 's', question: 'q', mode: 'btw' }, new AbortController().signal, () => true)).rejects.toThrow('aside-privacy-review')
    expect(stream).not.toHaveBeenCalled()
  })
  it('allows standalone Hosts and explicitly disabled DLP; holds requests during Desktop startup', () => {
    const sel = { provider: 'p', model: 'm' }
    expect(standalone(sel, ['hello'])).toEqual(['hello'])
    expect(() => asidePrivacy(() => undefined, () => true)(sel, ['hello'])).toThrow('aside-privacy-unavailable')
    const off = asidePrivacy(name => name === 'desktopPrivacyShield' ? { getConfig: () => ({ dlp: { mode: 'off' } }) } : undefined, () => true)
    expect(off(sel, ['hello'])).toEqual(['hello'])
  })
})
