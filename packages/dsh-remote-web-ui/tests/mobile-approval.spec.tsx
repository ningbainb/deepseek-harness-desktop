// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ActivityView } from '../src/mobile/views/ActivityView.tsx'
import type { WorkbenchSnapshot } from '../src/workbench/types.ts'

const snapshot: WorkbenchSnapshot = {
  host: { id: 'this-host', name: 'Workbench', kind: 'local', platform: 'win32', capabilities: ['approvals'] },
  cursor: 'c1', more: false, rows: [{
    eventId: 'request-7', eventType: 'approval/request', hostId: 'this-host', sessionId: 's',
    requestId: 'request-7', status: 'approval', title: 'Review tool', timestamp: 1,
  }],
}
const detail = (reviewId: string) => ({ sessionId: 's', arguments: '{"path":"test"}', toolName: 'Read', reviewId })
const ok = (value: unknown) => ({ ok: true as const, value })
const missing = { ok: false as const, error: { code: 'not-found', message: 'resource is unavailable' } }
type Result = ReturnType<typeof ok> | typeof missing
type Route = (payload: Record<string, unknown>, signal?: AbortSignal) => Result | Promise<Result>

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function show(routes: { review: Route; decide?: Route; follow?: Route }) {
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const { method, payload, rpcId } = JSON.parse(String(options.body))
    const signal = options.signal ?? undefined
    let result: Result
    if (method === 'workbench.read' && !payload.cursor) result = ok(snapshot)
    else if (method === 'workbench.read') result = await (routes.follow?.(payload, signal) ?? new Promise<Result>((_, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })
    }))
    else if (method === 'workbench.detail') result = await routes.review(payload, signal)
    else if (method === 'workbench.decide' && routes.decide) result = await routes.decide(payload, signal)
    else throw Error('Unexpected method ' + method)
    return Response.json({ type: 'server-response', rpcId, result })
  })
  return render(<ActivityView back={() => {}} open={async () => true} />)
}
const button = (name: string) => screen.findByRole('button', { name })
const review = async () => fireEvent.click(await button('Review request'))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('drops stale approvals and reloads the list when the mobile long poll stops responding', async () => {
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms > 25_000 && !deadline.signal.aborted ? deadline.signal : new AbortController().signal)
  const follow = vi.fn<Route>((_, signal) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('connection lost')), { once: true })
  }))
  try {
    show({ review: () => ok(detail('r1')), follow })
    await review()
    await button('Allow once')
    await waitFor(() => expect(follow).toHaveBeenCalledOnce())
    await act(async () => deadline.abort())
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    await screen.findByRole('button', { name: 'Review request' }, { timeout: 2500 })
  } finally {
    timeout.mockRestore()
  }
})

it('keeps the full arguments and both explicit choices together in the reviewed tool region', async () => {
  const args = JSON.stringify({ path: 'reports/' + 'x'.repeat(160) }, null, 2)
  const decide = vi.fn<Route>()
  show({ review: () => ok({ ...detail('r1'), arguments: args }), decide })
  await review()
  const region = await screen.findByRole('region', { name: 'Read' })
  expect(region.querySelector('pre')?.textContent).toBe(args)
  expect(within(region).getByRole('button', { name: 'Allow once' })).toBeTruthy()
  expect(within(region).getByRole('button', { name: 'Reject' })).toBeTruthy()
  expect(decide).not.toHaveBeenCalled()
})

it('allows another detail read after a temporary transport failure', async () => {
  const load = vi.fn<Route>().mockRejectedValueOnce(Error('offline')).mockResolvedValue(ok(detail('r2')))
  show({ review: load })
  await review()
  await screen.findByRole('status')
  await review()
  expect(await screen.findByText('{"path":"test"}')).toBeTruthy()
  expect(await button('Allow once')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(2)
})

it('rechecks a completed decision after its response stalls without submitting again', async () => {
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms === 30_000 ? deadline.signal : new AbortController().signal)
  let closed = false
  const load = vi.fn<Route>(() => closed ? missing : ok(detail('r1')))
  const decide = vi.fn<Route>((_, signal) => {
    closed = true
    return new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('missing receipt')), { once: true })
    })
  })
  try {
    show({ review: load, decide })
    await review()
    const allow = await button('Allow once')
    act(() => { fireEvent.click(allow); fireEvent.click(allow) })
    expect(closed).toBe(true)
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    await act(async () => deadline.abort())
    expect(await screen.findByText('Request closed or full arguments unavailable')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
    expect(decide).toHaveBeenCalledOnce()
  } finally {
    timeout.mockRestore()
  }
})

it('requires fresh reviewed arguments and a new explicit decision after a missing receipt', async () => {
  const second = deferred<Result>()
  const load = vi.fn<Route>().mockResolvedValueOnce(ok(detail('r1'))).mockReturnValueOnce(second.promise)
  const decide = vi.fn<Route>().mockRejectedValueOnce(Error('connection lost')).mockResolvedValueOnce(ok(true))
  show({ review: load, decide })
  await review()
  fireEvent.click(await button('Allow once'))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  expect(decide).toHaveBeenCalledTimes(1)
  await act(async () => second.resolve(ok({ ...detail('r2'), arguments: '{"path":"updated"}' })))
  expect(await screen.findByText('{"path":"updated"}')).toBeTruthy()
  expect(decide).toHaveBeenCalledTimes(1)
  fireEvent.click(await button('Reject'))
  expect(await screen.findByText('Rejection confirmed')).toBeTruthy()
  expect(decide.mock.calls.map(([payload]) => payload)).toEqual([
    { requestId: 'request-7', decision: 'allowed-once', reviewId: 'r1' },
    { requestId: 'request-7', decision: 'rejected', reviewId: 'r2' },
  ])
})

it('treats a closed or hidden request as unavailable after an uncertain decision', async () => {
  const load = vi.fn<Route>().mockResolvedValueOnce(ok(detail('r1'))).mockResolvedValueOnce(missing)
  const decide = vi.fn<Route>().mockResolvedValueOnce(ok(null))
  show({ review: load, decide })
  await review()
  fireEvent.click(await button('Allow once'))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(await screen.findByText('Request closed or full arguments unavailable')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  expect(decide).toHaveBeenCalledTimes(1)
})

it('only retries the read when the decision and reconciliation both lose their responses', async () => {
  const load = vi.fn<Route>().mockResolvedValueOnce(ok(detail('r1')))
    .mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(missing)
  const decide = vi.fn<Route>().mockRejectedValueOnce(Error('offline'))
  show({ review: load, decide })
  await review()
  fireEvent.click(await button('Reject'))
  expect(await screen.findByText('Decision unconfirmed. Review the request again.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
  await review()
  expect(await screen.findByText('Request closed or full arguments unavailable')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(3)
  expect(decide).toHaveBeenCalledTimes(1)
})

it('cancels a pending detail read when a new authoritative list drops the request', async () => {
  const pending = deferred<Result>()
  const changed = deferred<Result>()
  const load = vi.fn<Route>().mockReturnValue(pending.promise)
  const decide = vi.fn<Route>()
  show({ review: load, decide, follow: () => changed.promise })
  await review()
  const signal = load.mock.calls[0]?.[1]
  expect(signal?.aborted).toBe(false)
  await act(async () => changed.resolve(ok({ ...snapshot, cursor: 'c2', rows: [] })))
  await waitFor(() => expect(signal?.aborted).toBe(true))
  await act(async () => pending.resolve(ok(detail('obsolete'))))
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  expect(decide).not.toHaveBeenCalled()
})
