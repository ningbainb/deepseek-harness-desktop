import { expect, it, vi } from 'vitest'
import { LlmError, type Context } from './session-sdk-fixture.ts'
import { installRelayDiagnostics } from '../src/relay-diagnostics.ts'

function fixture() {
  const handlers = new Map()
  let stop!: () => void
  const ctx = {
    on(name: string, handle: unknown) { handlers.set(name, handle) },
    effect(setup: () => () => void) { stop = setup() },
  } as unknown as Context
  const group = {}
  const history = installRelayDiagnostics(ctx, request => request.purpose ? undefined : group)
  const request = { provider: 'project-relay', model: 'private model', sessionId: 'private session',
    messages: [{ content: 'private prompt' }] }
  const send = (headers = new Headers(), metadata = request) => handlers.get('llm-pi-ai/request-headers')(metadata, headers, () => headers) as Headers
  const stream = (next: () => AsyncIterable<unknown>, input: object = request) => handlers.get('llm/stream')(input, next) as AsyncIterable<unknown>
  const read = async (next: () => AsyncIterable<unknown>, input: object = request) => {
    const chunks = []
    for await (const chunk of stream(next, input)) chunks.push(chunk)
    return chunks
  }
  const rotate = (ref: string) => handlers.get('credentials/reference-updated')?.(ref)
  return { history, send, read, stream, request, rotate, stop: () => stop() }
}

const finish = { type: 'finish', reason: { kind: 'stop' } }
const delta = { type: 'text-delta', text: 'private answer' }
const fail = (failure: object) => ({ type: 'finish', reason: { kind: 'error', failure } })

it('ties each retry to its first request and reports only timing, fixed categories and safe IDs', async () => {
  const f = fixture()
  const ids: string[] = []
  const rid = '20261227101812345678AbcDef'
  const quota = fail({ code: 'AUTH', status: 403, message: 'Insufficient user quota (request id: ' + rid + ') private body',
    requestId: 'sk-private-key', traceId: 'private trace' })
  for (const result of [quota, finish]) {
    const next = vi.fn(async function* () {
      await Promise.resolve()
      ids.push(f.send().get('x-client-request-id')!)
      yield result
    })
    expect(await f.read(next)).toEqual([result])
    expect(next).toHaveBeenCalledOnce()
  }
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/u)
  expect(ids[0]).not.toBe(ids[1])
  expect(f.history.read()).toMatchObject([
    { id: ids[1], firstId: ids[0], attempt: 2, result: 'completed', durationMs: expect.any(Number), attached: true },
    { id: ids[0], attempt: 1, result: 'account-quota', status: 403, upstreamId: rid, attached: true },
  ])
  expect(JSON.stringify(f.history.read())).not.toMatch(/private|sk-|prompt|messages|sessionId/u)
  f.stop()
})

it('isolates concurrent streams with identical route metadata and does not overwrite another header', async () => {
  const f = fixture()
  const ids = new Map()
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const run = (n: number) => f.read(async function* () {
    if (!n) await gate
    ids.set(n, f.send().get('x-client-request-id'))
    if (n) resume()
    yield delta
    yield n ? finish : fail({ code: 'TRANSPORT', message: 'private failure' })
  }, { ...f.request, purpose: 'compaction' })
  expect(await Promise.all([run(0), run(1)])).toHaveLength(2)
  const [second, first] = f.history.read()
  expect(second).toMatchObject({ id: ids.get(1), result: 'completed', purpose: 'compaction', firstOutputMs: expect.any(Number) })
  expect(first).toMatchObject({ id: ids.get(0), result: 'interrupted', purpose: 'compaction' })
  expect(ids.get(0)).not.toBe(ids.get(1))
  const headers = new Headers({ 'X-Client-Request-Id': 'private-other' })
  await f.read(async function* () { f.send(headers); yield finish })
  expect(headers.get('x-client-request-id')).toBe('private-other')
  expect(f.history.read()[0]!.attached).toBe(false)
  expect(JSON.stringify(f.history.read())).not.toContain('private')
  f.stop()
})

it('does not instrument another provider or change thrown errors, aborted iterations or early returns', async () => {
  const f = fixture()
  const custom = { ...f.request, provider: 'other' }
  const original = async function* () {
    expect(f.send(new Headers(), custom).has('x-client-request-id')).toBe(false)
    yield finish
  }
  await f.read(original, custom)
  expect(f.history.read()).toHaveLength(0)
  const error = new LlmError('private error', 'TIMEOUT')
  await expect(f.read(async function* () { f.send(); throw error })).rejects.toBe(error)
  expect(f.history.read()[0]).toMatchObject({ result: 'timeout' })
  const cleanup = vi.fn()
  const controller = new AbortController()
  for await (const _ of f.stream(async function* () {
    try { f.send(); yield delta } finally { cleanup() }
  }, { ...f.request, signal: controller.signal })) { controller.abort(); break }
  expect(cleanup).toHaveBeenCalledOnce()
  expect(f.history.read()[0]).toMatchObject({ result: 'cancelled' })
  const locked = Response.redirect('https://fixture.invalid').headers
  expect(await f.read(async function* () { f.send(locked); yield finish })).toEqual([finish])
  expect(f.history.read()[0]!.attached).toBe(false)
  f.stop()
})

it('drops attempts on credential rotation even when no settings window is mounted', async () => {
  const f = fixture()
  await f.read(async function* () { f.send(); yield finish })
  f.rotate('OTHER_CREDENTIAL')
  expect(f.history.read()).toHaveLength(1)
  f.rotate('PROJECT_RELAY_API_KEY')
  expect(f.history.read()).toHaveLength(0)
  f.stop()
})

it('drops late results across a credential change, expires old items and bounds retained history', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    const read = () => f.read(async function* () { f.send(); yield finish })
    await f.read(async function* () {
      f.send()
      expect(f.history.read()[0]!.result).toBe('running')
      f.history.clear()
      yield finish
    })
    expect(f.history.read()).toHaveLength(0)
    for (let n = 0; n < 50; n++) await read()
    expect(f.history.read()).toHaveLength(32)
    expect(f.history.read()[0]!.attempt).toBe(50)
    vi.advanceTimersByTime(31 * 60_000)
    expect(f.history.read()).toHaveLength(0)
    await read()
    f.stop()
    expect(f.history.read()).toHaveLength(0)
  } finally { vi.useRealTimers() }
})
