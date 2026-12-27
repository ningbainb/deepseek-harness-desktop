/** @vitest-environment jsdom */
import type { SessionEventLikeEntry } from '../src/client/settings-sdk-adapter.ts'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayEn, relayZh, type RelayLocaleKey } from '../src/client/locales.ts'
import { RelayInterruptedReply, RelayReplyPanel, readRelayInterruption } from '../src/client/RelayInterruptedReply.tsx'
import { RELAY_KEYS_URL, RELAY_WALLET_URL } from '../src/relay-protocol.ts'

const relay = 'project-relay'
const finish = { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT' } } } }
const stream = [
  { type: 'reasoning-chunks', texts: ['private reasoning'] },
  { type: 'text-chunks', texts: ['first ', 'part'] },
  { type: 'tool-call-chunks', args: ['private tool arguments'] },
  { type: 'chunk', chunk: { type: 'text-delta', text: ' only' } },
  { type: 'chunk', chunk: { type: 'block-end', block: { type: 'text', text: 'first part only' } } },
  finish,
]

// Use the serialized Session record shape. A view must ignore anything that
// does not positively identify a failed relay attempt for this exact turn.
function event(seq: number, type: string, data: object): SessionEventLikeEntry {
  return JSON.parse(JSON.stringify({ type: 'event', event: { seq, time: seq, type, data } }))
}
const header = (seq: number, provider: string) => event(seq, 'request/header', { header: { config: { provider } } })
const attempt = event(7, 'assistant/attempt', { turn: 2, step: 1, stream })

describe('relay response recovery', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('recovers from a failed session projection inside the chat slot without resending the turn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    let broken = true
    const binding = () => {
      if (broken) throw new Error('private projection error')
      return { eventSource: { getSnapshot: () => ({ entries: [header(1, relay), attempt] }) } }
    }
    try {
      render(<RelayInterruptedReply {...({
        sessionId: 'session', sessions: { binding }, turn: { turn: 2, end: { seq: 9, data: { reason: { kind: 'error' } } } },
        t: (key: RelayLocaleKey) => relayZh[key],
      } as unknown as React.ComponentProps<typeof RelayInterruptedReply>)} />)
      broken = false
      fireEvent.click(screen.getByRole('button', { name: relayZh.retryPanel }))
      expect(screen.getByText(relayZh.interruptedCaution)).toBeTruthy()
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      log.mockRestore()
    }
  })

  it('retains just visible text from the terminal attempt, even after reconnecting and switching models', () => {
    const history = [
      header(1, relay),
      event(4, 'assistant/attempt', { turn: 1, step: 1, stream }),
      event(5, 'turn/start', { turn: 2 }),
      attempt,
      event(8, 'step/end', { turn: 2, step: 1 }),
      header(10, 'other-provider'),
    ]
    expect(readRelayInterruption(history, 2, 9)).toEqual({ text: 'first part only' })
    expect(readRelayInterruption([event(1, 'request/context', { provider: relay }), attempt], 2, 9)).toEqual({ text: 'first part only' })
    expect(readRelayInterruption([header(1, relay), header(3, 'other'), attempt], 2, 9)).toBeUndefined()
    expect(readRelayInterruption([attempt], 2, 9)).toBeUndefined()
    expect(readRelayInterruption(history, 3, 12)).toBeUndefined()
    expect(readRelayInterruption(history, 2, 7)).toBeUndefined()
  })

  it('uses the last durable route in a paged conversation with an unchanged request header', () => {
    const prior = event(3, 'assistant/message', { turn: 1, message: { source: { kind: 'model', provider: relay } } })
    const start = event(5, 'turn/start', { turn: 2 })
    expect(readRelayInterruption([prior, start, attempt], 2, 9)).toEqual({ text: 'first part only' })
    expect(readRelayInterruption([prior, start, header(6, 'other'), attempt], 2, 9)).toBeUndefined()
    expect(readRelayInterruption([start, attempt], 2, 9, relay)).toEqual({ text: 'first part only' })
    expect(readRelayInterruption([start, attempt, header(11, relay)], 2, 9, relay)).toBeUndefined()
    expect(readRelayInterruption([start, attempt], 2, 9, 'other')).toBeUndefined()
  })

  it('ignores successful, superseded and unrelated attempts without offering a replay', () => {
    for (const type of ['assistant/message', 'step/start', 'llm/retry-started']) {
      expect(readRelayInterruption([header(1, relay), attempt, event(8, type, { turn: 2 })], 2, 9)).toBeUndefined()
    }
    const complete = event(7, 'assistant/attempt', { turn: 2, stream: [
      stream[1], { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } },
    ] })
    expect(readRelayInterruption([header(1, relay), complete], 2, 9)).toBeUndefined()
    const auth = event(7, 'assistant/attempt', { turn: 2, stream: [
      { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH' } } } },
    ] })
    expect(readRelayInterruption([header(1, relay), auth], 2, 9)).toBeUndefined()
  })

  it.each([
    ['insufficient_user_quota', 'account-quota', RELAY_WALLET_URL, relayZh.accountQuota],
    ['insufficient_token_quota', 'key-quota', RELAY_KEYS_URL, relayZh.keyQuota],
    ['access_denied', 'permission', RELAY_KEYS_URL, relayZh.keyPermission],
  ])('shows a safe user-initiated remedy for %s only on the original relay turn', (code, rejection, url, label) => {
    const openExternalUrl = vi.fn(async () => true)
    vi.stubGlobal('dshDesktop', { openExternalUrl })
    const failure = { code: 'AUTH', status: 403, message: '403: {"code":"' + code + '","message":"private details"}' }
    const row = event(7, 'assistant/attempt', { turn: 2, stream: [
      { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure } } },
    ] })
    expect(readRelayInterruption([header(1, 'other'), row], 2, 9)).toBeUndefined()
    const reply = readRelayInterruption([header(1, relay), row], 2, 9)
    expect(reply).toEqual({ text: '', rejection })
    render(<RelayReplyPanel {...reply!} t={key => relayZh[key]} />)
    expect(screen.getByText(label)).toBeTruthy()
    expect(document.body.textContent).not.toContain('private details')
    expect(document.body.textContent).not.toContain(relayZh.interruptedUnknown)
    expect(openExternalUrl).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button'))
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(url)
  })

  it('reports uncertain delivery without exposing thinking or tools when no text arrived', () => {
    const silent = event(7, 'assistant/attempt', { turn: 2, stream: [stream[0], stream[2], finish] })
    expect(readRelayInterruption([header(1, relay), silent], 2, 9)).toEqual({ text: '' })
    render(<RelayReplyPanel text="" t={(key: RelayLocaleKey) => relayZh[key]} />)
    expect(screen.getByText(relayZh.interruptedUnknown)).toBeTruthy()
    expect(document.querySelector('details')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('warns only for uncertain delivery when the failed attempt contains no visible text', () => {
    const notice = (failure: object) => readRelayInterruption([header(1, relay), event(7, 'assistant/attempt', {
      turn: 2, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure } } }],
    })], 2, 9)
    for (const status of [408, 499, 502, 504, 520, 522, 524, 598, 599]) {
      expect(notice({ code: status >= 500 ? 'SERVER' : 'PI_AI_ERROR', status })).toEqual({ text: '' })
    }
    expect(notice({ code: 'TRANSPORT', message: 'Connection error.: getaddrinfo ENOTFOUND loopback.invalid' })).toBeUndefined()
    expect(notice({ code: 'SERVER', message: '504 Gateway Timeout' })).toEqual({ text: '' })
    expect(notice({ code: 'SERVER', status: 500, message: 'upstream status code: 504' })).toEqual({ text: '' })
    expect(notice({ code: 'SERVER', message: '500 read response body failed: unexpected EOF' })).toEqual({ text: '' })
    expect(notice({ code: 'SERVER', status: 500, message: 'upstream request id: 504' })).toBeUndefined()
    expect(notice({ code: 'SERVER', status: 503, message: 'upstream status code 504' })).toBeUndefined()
    for (const message of ['上游响应超时，状态码：504', '[502] Bad Gateway', '<title>524 A Timeout Occurred</title>',
      '500 Internal Server Error: unexpected EOF from upstream stream']) {
      expect(notice({ code: 'SERVER', message })).toEqual({ text: '' })
    }
    expect(notice({ code: 'SERVER', message: 'worker returned 524 bytes' })).toBeUndefined()
    for (const status of [429, 500, 503]) expect(notice({ code: 'SERVER', status })).toBeUndefined()
  })

  it('separates reported output from empty retries and keeps visible text from an incomplete tool finish', () => {
    const recover = (...chunks: object[]) => readRelayInterruption([header(1, relay), event(7, 'assistant/attempt', {
      turn: 2, stream: chunks.map(chunk => ({ type: 'chunk', chunk })),
    })], 2, 9)
    const empty = { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } }
    const tool = { type: 'finish', reason: { kind: 'tool-calls' } }
    for (const usage of [{ outputTokens: 7 }, { reasoningTokens: 1 }]) {
      expect(recover({ type: 'usage', usage }, empty)).toEqual({ text: '', reported: true })
    }
    expect(recover({ type: 'usage', usage: { outputTokens: 0 } }, empty)).toBeUndefined()
    expect(recover({ type: 'text-delta', text: 'partial' }, tool)).toEqual({ text: 'partial' })
    expect(recover({ type: 'block-end', block: { type: 'tool-call' } }, tool)).toBeUndefined()
  })

  it.each([relayZh, relayEn])('reveals plain text locally and copies only on explicit action', async locale => {
    const text = 'text\n<img src="https://invalid.local/hidden">'
    const copy = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText: copy } })
    render(<RelayReplyPanel text={text} t={key => locale[key]} />)
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('details')?.open).toBe(false)
    expect(copy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(locale.interruptedView))
    expect(document.querySelector('details')?.open).toBe(true)
    expect(document.querySelector('pre')?.textContent).toBe(text)
    fireEvent.click(screen.getByRole('button', { name: locale.interruptedCopy }))
    await waitFor(() => expect(screen.getByText(locale.interruptedCopied)).toBeTruthy())
    expect(copy).toHaveBeenCalledExactlyOnceWith(text)
  })
})
