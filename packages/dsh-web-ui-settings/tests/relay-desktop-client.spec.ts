// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { RELAY_DESKTOP_CACHE_TTL_MS, RelayDesktopV1Client } from '../src/relay-desktop-client.ts'

const key = 'synthetic-desktop-key'
const ref = 'reserved-1'
const operation = 'synthetic-operation'
const budget = { provider: 'project-relay', model: 'example', maxRequests: 1, idempotencyKey: operation }
const unconfirmed = { ok: true, state: 'unconfirmed' }

function fixture(body: unknown, status = 200) {
  const send = vi.fn<typeof fetch>(async () => Response.json(body, { status }))
  const client = new RelayDesktopV1Client(send)
  return { send, client, cancel: () => client.cancelGrowthReservation(key, ref, operation) }
}

it.each([
  { cancelled: true },
  { status: 'cancelled', reservationRef: ref },
  { status: 'canceled', acceptedCount: 1 },
  { state: 'cancelled', reservationRef: ref },
  { state: 'available', canceled: true },
  { ok: true, cancelled: true, error: null, reservationRef: ref },
])('accepts an explicit cancellation receipt without repeating the write %j', async receipt => {
  const test = fixture(receipt)
  expect(await test.cancel()).toEqual({ ok: true, state: 'available', cancelled: true })
  expect(test.send).toHaveBeenCalledOnce()
  const [url, options] = test.send.mock.calls[0]!
  expect(String(url)).toMatch(/\/growth\/reservations\/reserved-1\/cancel$/)
  expect(options?.method).toBe('POST')
  expect(new Headers(options?.headers).get('idempotency-key')).toBe(operation)
})

it.each([
  {}, { ok: true }, { cancelled: false }, { cancelled: 'true' }, { status: 'pending' },
  { cancelled: true, status: 'active' }, { cancelled: false, status: 'cancelled' },
  { cancelled: true, state: 'pending' }, { state: 'active', status: 'cancelled' },
  { ok: 'false', cancelled: true }, { success: 0, cancelled: true },
  { ok: false, cancelled: true }, { success: false, status: 'cancelled' },
  { error: 'synthetic-private-details', cancelled: true },
  { cancelled: true, reservationRef: 'other-reservation' },
])('keeps a missing, conflicting or rejected cancellation unconfirmed %j', async receipt => {
  const test = fixture(receipt)
  expect(await test.cancel()).toEqual({ ...unconfirmed, cancelled: false })
  expect(test.send).toHaveBeenCalledOnce()
})

it.each([404, 405, 501, 503])('does not retry or acknowledge a failed HTTP %d cancellation', async status => {
  const test = fixture({ cancelled: true }, status)
  expect(await test.cancel()).toEqual({ ok: true, state: status === 503 ? 'unconfirmed' : 'unavailable', cancelled: false })
  expect(test.send).toHaveBeenCalledOnce()
})

it('accepts an existing reservation reference without requiring optional metadata', async () => {
  const { client, send } = fixture({ reservationRef: ref })
  expect(await client.reserveGrowthBudget(key, budget)).toMatchObject({ state: 'available', reservation: { reservationRef: ref } })
  expect(send).toHaveBeenCalledOnce()
})

it.each(['declined', 'cancelled', 'expired'])('never presents an unusable budget when reservation status is %s', async status => {
  const { client, send } = fixture({ reservationRef: ref, status })
  expect(await client.reserveGrowthBudget(key, budget)).toEqual(unconfirmed)
  expect(send).toHaveBeenCalledOnce()
})

it.each([
  { ok: false }, { success: false }, { status: 'rejected' }, { error: { message: 'synthetic-private-details' } },
])('rejects a desktop error envelope even when it carries success fields %j', async failure => {
  const { client, send } = fixture({ ...failure, capabilities: ['balance:read'], prices: [], entries: [], reservationRef: ref })
  expect(await client.reserveGrowthBudget(key, budget)).toEqual(unconfirmed)
  expect(await client.fetchPrices(key)).toEqual({ ...unconfirmed, prices: [] })
  expect(await client.fetchUsage(key)).toEqual({ ...unconfirmed, entries: [] })
  expect(await client.fetchOverview(key)).toEqual(unconfirmed)
  expect(send).toHaveBeenCalledTimes(4)
})

it('distinguishes unexpected bodies from a valid empty price list or empty usage page', async () => {
  const { client, send } = fixture({ message: 'synthetic-private-details' })
  expect(await client.fetchPrices(key)).toEqual({ ...unconfirmed, prices: [] })
  expect(await client.fetchUsage(key, 'cursor')).toEqual({ ...unconfirmed, entries: [] })
  send.mockResolvedValueOnce(Response.json({ prices: [] })).mockResolvedValueOnce(Response.json({ entries: [] }))
  expect(await client.fetchPrices(key)).toMatchObject({ state: 'available', prices: [] })
  expect(await client.fetchUsage(key)).toMatchObject({ state: 'available', entries: [] })
  expect(send).toHaveBeenCalledTimes(4)
})

it('does not report a fresh overview when the advertised balance read fails', async () => {
  const { client, send } = fixture({ ok: false, error: 'synthetic-private-details' })
  send.mockResolvedValueOnce(Response.json({ capabilities: ['balance:read'] }))
  expect(await client.fetchOverview(key)).toEqual(unconfirmed)
  expect(send).toHaveBeenCalledTimes(2)
})

it('keeps the last successful rates and balances explicitly stale after a rejected refresh', async () => {
  vi.useFakeTimers()
  try {
    const { client, send } = fixture({ ok: false, message: 'synthetic-private-details' })
    const capability = { capabilities: ['balance:read'] }
    const rate = { provider: 'bai', model: 'example', version: 'v1', currency: 'USD', inputPerMillion: 1 }
    send.mockResolvedValueOnce(Response.json({ prices: [rate] }))
      .mockResolvedValueOnce(Response.json(capability))
      .mockResolvedValueOnce(Response.json({ currencies: [{ currency: 'USD', available: '100' }] }))
    const prices = await client.fetchPrices(key)
    const overview = await client.fetchOverview(key)
    expect(prices.prices).toHaveLength(1)
    expect(overview.balances).toHaveLength(1)
    vi.advanceTimersByTime(RELAY_DESKTOP_CACHE_TTL_MS + 1)
    expect(await client.fetchPrices(key)).toEqual({ ...prices, stale: true })
    expect(client.lookupTariff('project-relay', 'example')).toBeUndefined()
    send.mockResolvedValueOnce(Response.json(capability))
    expect(await client.fetchOverview(key)).toEqual({ ...overview, stale: true })
    expect(send).toHaveBeenCalledTimes(6)
  } finally { vi.useRealTimers() }
})
