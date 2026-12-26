import { afterEach, expect, it, vi } from 'vitest'
import { announceRelayModels, postRelay } from '../src/client/relay-client.ts'
import { RELAY_CONNECT_CANCEL_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_STATUS_PATH, RELAY_WALLET_URL } from '../src/relay-protocol.ts'
import { deferred } from './deferred.ts'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each(['fetch', 'body'])('settles a timed out %s even when the transport ignores the abort signal', async stage => {
  vi.useFakeTimers()
  const pending = deferred<Response>()
  const settleRelayBrowser = vi.fn(async () => true)
  vi.stubGlobal('dshDesktop', { settleRelayBrowser })
  vi.stubGlobal('fetch', vi.fn(async () => stage === 'fetch' ? pending.promise : {
    ok: true, json: async () => (await pending.promise).json(),
  }))
  const failed = vi.fn()
  const result = postRelay(RELAY_CONNECT_CANCEL_PATH).catch(failed)
  await vi.advanceTimersByTimeAsync(60_000)
  pending.resolve(Response.json({ ok: true, connection: { phase: 'cancelled' } }))
  expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'unreachable' }))
  await result
  expect(settleRelayBrowser).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not start a previously aborted request', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true, configured: true }))
  vi.stubGlobal('fetch', fetch)
  await expect(postRelay(RELAY_STATUS_PATH, {}, AbortSignal.abort())).rejects.toMatchObject({ code: 'unreachable' })
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  [RELAY_STATUS_PATH, { ok: true, writable: true }],
  [RELAY_CONNECT_STATUS_PATH, { ok: true }],
  [RELAY_CONNECT_STATUS_PATH, { ok: true, connection: { phase: 'invalid' } }],
  [RELAY_CONNECT_STATUS_PATH, { ok: true, connection: { phase: 'pending', url: RELAY_WALLET_URL } }],
  [RELAY_CONNECT_STATUS_PATH, { ok: true, connection: { phase: 'pending', url: 'https://example.invalid/dsh-desktop-connect.html' } }],
] as const)('rejects malformed success replies before a browser handoff for %s', async (path, body) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
  await expect(postRelay(path)).rejects.toMatchObject({ code: 'malformed-response' })
})

it('bounds stalled response bodies and cleans up the timeout', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(async (_input, options) => ({ ok: true, status: 200,
    json: async () => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }),
  })))
  const result = postRelay(RELAY_STATUS_PATH)
  const failure = expect(result).rejects.toMatchObject({ code: 'unreachable' })
  await vi.advanceTimersByTimeAsync(60_000)
  await failure
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves readonly error classification without displaying response internals', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 403 })))
  await expect(postRelay(RELAY_STATUS_PATH)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rejects malformed JSON and clears the timeout after an ordinary reply', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid-json')))
  await expect(postRelay(RELAY_STATUS_PATH)).rejects.toMatchObject({ code: 'malformed-response' })
  expect(vi.getTimerCount()).toBe(0)
})

it('gives the originating desktop the receipt only for completed browser authorization', () => {
  const settleRelayBrowser = vi.fn(async () => true)
  vi.stubGlobal('dshDesktopTransport', { settleRelayBrowser })
  announceRelayModels()
  announceRelayModels('browser')
  expect(settleRelayBrowser).not.toHaveBeenCalled()
  announceRelayModels('browser', 'local-receipt')
  expect(settleRelayBrowser).toHaveBeenCalledExactlyOnceWith('local-receipt')
})

it('clears a pending window return only after the Host acknowledges cancellation', async () => {
  const settleRelayBrowser = vi.fn(async () => false)
  vi.stubGlobal('dshDesktop', { settleRelayBrowser })
  const post = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, connection: { phase: 'connecting' } }))
    .mockResolvedValueOnce(Response.json({ ok: true, connection: { phase: 'cancelled' } }))
  vi.stubGlobal('fetch', post)
  await postRelay(RELAY_CONNECT_CANCEL_PATH)
  expect(settleRelayBrowser).not.toHaveBeenCalled()
  await postRelay(RELAY_CONNECT_CANCEL_PATH)
  expect(settleRelayBrowser).toHaveBeenCalledExactlyOnceWith(undefined)
})
