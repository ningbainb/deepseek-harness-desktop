import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferred } from './deferred.ts'
import { credentialKey, credentialRef, type CredentialRef, type CredentialRecordEntry } from '@deepseek-ai/dsh-credentials'
import type { RedactedSecret, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import {
  RELAY_API_PREFIX,
  RELAY_BASE_URL,
  RELAY_CONFIGURE_PATH,
  RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH,
  type RelayConnectResponse,
  RELAY_CREDENTIAL_REF,
  RELAY_DIAGNOSTICS_PATH,
  RELAY_DESKTOP_GROWTH_RESERVE_PATH,
  RELAY_DESKTOP_GROWTH_CANCEL_PATH,
  RELAY_DESKTOP_OVERVIEW_PATH,
  RELAY_DESKTOP_USAGE_PATH,
  RELAY_DESKTOP_PRICES_PATH,
  RELAY_PROVIDER_ID,
  RELAY_PROVIDER_DISPLAY_NAME,
  RELAY_PENDING_MODEL_ID,
  RELAY_REMOVE_PATH,
  RELAY_REFRESH_PATH,
  RELAY_REFRESH_INTERVAL_MS,
  RELAY_STATUS_PATH,
  normalizeRelayModels,
  relayProviderProfile,
} from '../src/relay-protocol.ts'
import { makeRelayRoutes } from '../src/relay-routes.ts'

function fakeSettings() {
  const value: Record<string, unknown> = { providers: {} }
  const writes: Array<{ ns: string; ops: readonly SettingsPathOp[] }> = []
  let nextFailure: Error | undefined
  const seam = {
    writable: true,
    describe: (): Array<{ ns: string; value: unknown; base?: unknown; user?: unknown; secrets?: RedactedSecret[] }> => [{ ns: 'llm-pi-ai', value }],
    mutate: async (ns: string, ops: readonly SettingsPathOp[]): Promise<void> => {
      writes.push({ ns: String(ns), ops })
      if (nextFailure !== undefined) {
        const failure = nextFailure
        nextFailure = undefined
        throw failure
      }
      if (String(ns) !== 'llm-pi-ai') throw new Error('unexpected settings namespace')
      const providers = value.providers as Record<string, unknown>
      for (const op of ops) {
        if (![2, 3].includes(op.path.length) || op.path[0] !== 'providers') throw new Error('unexpected settings path')
        const providerId = op.path[1]
        if (op.path.length === 3) {
          if (op.path[2] !== 'models' || op.op !== 'set') throw new Error('unexpected nested settings path')
          ;(providers[providerId] as Record<string, unknown>).models = op.value
          continue
        }
        if (op.op === 'set') providers[providerId] = op.value
        else delete providers[providerId]
      }
    },
    armFailure: (error: Error): void => { nextFailure = error },
  }
  return { seam, value, writes }
}

function fakeCredentials(ambientKey?: string) {
  let value: string | undefined
  let records: readonly CredentialRecordEntry[] = []
  const seam = {
    listRecords: async () => records,
    resolve: async (_ref: CredentialRef) => value !== undefined ? { value, source: 'file' }
      : ambientKey === undefined ? undefined : { value: ambientKey, source: 'env' },
    describeRecord: async () => ({ configured: false, writable: true }),
    describe: async (_ref: CredentialRef) => ({ configured: value !== undefined || ambientKey !== undefined, writable: true }),
    set: async (_ref: CredentialRef, next: string): Promise<void> => { value = next },
    unset: async (_ref: CredentialRef): Promise<void> => { value = undefined },
  }
  return { seam, value: () => value, setRecords: (next: readonly CredentialRecordEntry[]) => { records = next } }
}

function relayRequest(path: string, body: unknown = {}, options: {
  remoteAddress?: string
  host?: string
  origin?: string
  method?: string
} = {}): IncomingMessage {
  const request = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage
  Object.defineProperties(request, {
    method: { value: options.method ?? 'POST', configurable: true },
    url: { value: path, configurable: true },
    socket: { value: { remoteAddress: options.remoteAddress ?? '127.0.0.1' }, configurable: true },
    headers: {
      value: {
        host: options.host ?? 'localhost:3080',
        origin: options.origin ?? 'http://localhost:3080',
      },
      configurable: true,
    },
  })
  return request
}

function relayResponse(): { response: ServerResponse; status: () => number | undefined; body: () => unknown } {
  let statusCode: number | undefined
  let payload = ''
  const response = {
    writeHead: (status: number) => {
      statusCode = status
      return response
    },
    end: (body?: unknown) => { payload = body === undefined ? '' : String(body) },
  } as unknown as ServerResponse
  return {
    response,
    status: () => statusCode,
    body: () => JSON.parse(payload) as unknown,
  }
}

async function invoke(
  routes: ReturnType<typeof makeRelayRoutes>,
  path: string,
  request: IncomingMessage,
): Promise<{ status: number | undefined; body: unknown }> {
  const route = routes.find(candidate => candidate.kind === 'prefix' && candidate.path === RELAY_API_PREFIX)
  if (route === undefined) throw new Error('relay route was not registered')
  const captured = relayResponse()
  await route.handler(request, captured.response)
  return { status: captured.status(), body: captured.body() }
}

describe('relay model normalization', () => {
  it('keeps unique safe model ids and never trusts malformed entries', () => {
    expect(normalizeRelayModels({ data: [
      { id: 'alpha', name: 'Alpha' },
      { id: 'alpha', name: 'duplicate' },
      { id: 'beta', name: 'bad\nname' },
      { id: 'gamma', name: 'x'.repeat(257) },
      { id: 'bad\nmodel' },
      { name: 'missing id' },
    ] })).toEqual([
      { id: 'alpha', name: 'Alpha' },
      { id: 'beta', name: 'beta' },
      { id: 'gamma', name: 'gamma' },
    ])
  })
})

describe('relay onboarding routes', () => {
  it('only exposes local diagnostics through a guarded POST and forgets them on a credential change', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl = vi.fn(async () => Response.json({ data: [{ id: 'model' }] }))
    const id = '26260f8e-02ab-4bc3-a688-ee79d4558e89'
    const safe = { id, startedAt: Date.now(), attempt: 1, attached: true, purpose: 'chat', result: 'account-quota', status: 403 } as const
    const read = vi.fn(() => [
      { ...safe, message: 'private failure', upstreamId: 'sk-private-key', model: 'private model' },
      { ...safe, id: 'private session' },
    ])
    const clear = vi.fn()
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl, diagnostics: { read, clear } })
    const inspect = (options?: Parameters<typeof relayRequest>[2]) =>
      invoke(routes, RELAY_DIAGNOSTICS_PATH, relayRequest(RELAY_DIAGNOSTICS_PATH, {}, options))
    try {
      expect((await inspect({ method: 'GET' })).status).toBe(405)
      expect((await inspect({ remoteAddress: '203.0.113.9' })).status).toBe(403)
      expect((await inspect({ origin: 'https://outside.invalid' })).status).toBe(403)
      expect(read).not.toHaveBeenCalled()
      expect(await inspect()).toEqual({ status: 200, body: { ok: true, traces: [safe] } })
      expect(fetchImpl).not.toHaveBeenCalled()
      routes.invalidateCredential()
      expect(clear).toHaveBeenCalledOnce()
      read.mockImplementationOnce(() => { throw new Error('private observer error') })
      expect(await inspect()).toEqual({ status: 200, body: { ok: true, traces: [] } })
    } finally { routes.dispose() }
  })

  it('refreshes models with the stored Key and preserves the old list on fetch failure', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    let modelId = 'original'
    let fail = false
    const fetchImpl: typeof fetch = async () => fail
      ? new Response('unavailable', { status: 503 })
      : new Response(JSON.stringify({ data: [{ id: modelId }] }))
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })
    try {
      const configured = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'saved-key' }))
      expect(configured.status).toBe(200)
      const profile = (settings.value.providers as Record<string, Record<string, unknown>>)['project-relay']
      profile.defaultContextWindow = 65_536
      modelId = 'new-model'
      const refreshed = await invoke(routes, RELAY_REFRESH_PATH, relayRequest(RELAY_REFRESH_PATH))
      expect(refreshed.body).toMatchObject({ ok: true, models: [{ id: 'new-model', name: 'new-model' }] })
      expect(JSON.stringify(refreshed.body)).not.toContain('saved-key')
      expect((settings.value.providers as Record<string, Record<string, unknown>>)['project-relay'].defaultContextWindow).toBe(65_536)
      expect(credentials.value()).toBe('saved-key')
      fail = true
      const failed = await invoke(routes, RELAY_REFRESH_PATH, relayRequest(RELAY_REFRESH_PATH))
      expect(failed.status).toBe(502)
      expect((await invoke(routes, RELAY_STATUS_PATH, relayRequest(RELAY_STATUS_PATH))).body)
        .toMatchObject({ configured: true, models: [{ id: 'new-model', name: 'new-model' }] })
    } finally { routes.dispose() }
  })

  it('completes browser authorization through the same credential and provider configuration path', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ data: [{ id: 'browser-model' }] }))
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })
    try {
      const started = await invoke(routes, RELAY_CONNECT_PATH, relayRequest(RELAY_CONNECT_PATH, {}))
      expect(started.status).toBe(200)
      const flow = (started.body as RelayConnectResponse).connection
      const parameters = new URLSearchParams(new URL(flow.url!).hash.slice(1))
      const blocked = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'manual-key' }))
      expect(blocked.status).toBe(409)
      const result = await fetch('http://127.0.0.1:' + parameters.get('port') + '/complete', {
        method: 'POST', headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ state: parameters.get('state')!, apiKey: 'browser-test-key' }),
      })
      expect(result.status).toBe(200)
      const state = await invoke(routes, RELAY_CONNECT_STATUS_PATH, relayRequest(RELAY_CONNECT_STATUS_PATH, {}))
      const returnReceipt = createHash('sha256').update(parameters.get('state')!).digest('hex')
      expect(state.body).toEqual({ ok: true, connection: { phase: 'connected', returnReceipt } })
      const status = await invoke(routes, RELAY_STATUS_PATH, relayRequest(RELAY_STATUS_PATH, {}))
      expect(status.body).toMatchObject({ configured: true, modelCount: 1, models: [{ id: 'browser-model' }] })
      expect(settings.writes).toHaveLength(1)
      expect(JSON.stringify(status.body)).not.toContain('browser-test-key')
    } finally { routes.dispose() }
  })

  it('validates a user Key, stores it via credentials, and writes only the managed provider path', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(String(input)).toBe(RELAY_BASE_URL + '/models')
      expect(init?.method).toBe('GET')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer user-key')
      expect(init?.redirect).toBe('error')
      return new Response(JSON.stringify({ data: [{ id: 'relay-model', name: 'Relay Model' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })

    const result = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: ' user-key ' }))

    expect(result.status).toBe(200)
    expect(result.body).toEqual({ ok: true, modelCount: 1, models: [{ id: 'relay-model', name: 'Relay Model' }] })
    expect(JSON.stringify(result.body)).not.toContain('user-key')
    expect(credentials.value()).toBe('user-key')
    expect(settings.writes).toHaveLength(1)
    expect(settings.writes[0]?.ns).toBe('llm-pi-ai')
    expect(settings.writes[0]?.ops[0]).toMatchObject({ op: 'set', path: ['providers', 'project-relay'] })
    expect(settings.value.providers).toMatchObject({
      'project-relay': {
        displayName: RELAY_PROVIDER_DISPLAY_NAME,
        apiKeyEnv: RELAY_CREDENTIAL_REF,
        api: 'openai-completions',
        baseURL: RELAY_BASE_URL,
      },
    })

    const status = await invoke(routes, RELAY_STATUS_PATH, relayRequest(RELAY_STATUS_PATH))
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ ok: true, configured: true, modelCount: 1 })
    expect(JSON.stringify(status.body)).not.toContain('user-key')
  })

  it('does not save a Key when the relay rejects it', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl: typeof fetch = async () => new Response('', { status: 401 })
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })

    const result = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'rejected-key' }))

    expect(result.status).toBe(502)
    expect(result.body).toEqual({ ok: false, code: 'relay-auth' })
    expect(JSON.stringify(result.body)).not.toContain('rejected-key')
    expect(credentials.value()).toBeUndefined()
    expect(settings.writes).toEqual([])
  })

  it('rejects non-loopback or cross-origin requests before touching the credential seam', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    let fetchCalls = 0
    const fetchImpl: typeof fetch = async () => {
      fetchCalls += 1
      return new Response(JSON.stringify({ data: [{ id: 'should-not-run' }] }), { status: 200 })
    }
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })

    const nonLoopback = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'secret' }, {
      remoteAddress: '192.168.1.20',
    }))
    const crossOrigin = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'secret' }, {
      origin: 'https://attacker.example',
    }))

    expect(nonLoopback).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(crossOrigin).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(fetchCalls).toBe(0)
    expect(credentials.value()).toBeUndefined()
    expect(settings.writes).toEqual([])
  })

  it('removes the managed provider and credential together', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ data: [{ id: 'relay-model' }] }), { status: 200 })
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })

    await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'user-key' }))
    const result = await invoke(routes, RELAY_REMOVE_PATH, relayRequest(RELAY_REMOVE_PATH))

    expect(result).toEqual({ status: 200, body: { ok: true } })
    expect(credentials.value()).toBeUndefined()
    expect(settings.value.providers).toEqual({})
    expect(settings.writes[1]?.ops).toEqual([{ op: 'unset', path: ['providers', 'project-relay'] }])
  })

  it('erases the credential even when removing the provider profile fails', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ data: [{ id: 'relay-model' }] }), { status: 200 })
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl })

    await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'user-key' }))
    settings.seam.armFailure(new Error('settings unavailable'))
    const result = await invoke(routes, RELAY_REMOVE_PATH, relayRequest(RELAY_REMOVE_PATH))

    expect(result).toEqual({ status: 503, body: { ok: false, code: 'settings-save-failed' } })
    expect(credentials.value()).toBeUndefined()
    expect(settings.value.providers).toHaveProperty('project-relay')
  })
})

describe('relay automatic model updates and first default', () => {
  afterEach(() => vi.useRealTimers())

  function setup(defaultSelection: { provider?: string; model?: string } = {}, ambientKey?: string) {
    const settings = fakeSettings()
    const credentials = fakeCredentials(ambientKey)
    const selection = { ...defaultSelection }
    const saveSelection = vi.fn(async (next: { provider: string; model: string }) => { Object.assign(selection, next) })
    const officialAccount = { getState: async (): Promise<{ status: 'signed-out' | 'credential-stored' }> => ({ status: 'signed-out' }) }
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [{ id: 'model-one' }] })))
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl, defaultModel: { currentSelection: () => ({ ...selection }), saveSelection }, officialAccount })
    const call = (path: string, body: unknown = {}) => invoke(routes, path, relayRequest(path, body))
    return { settings, credentials, selection, saveSelection, fetchImpl, routes, call, officialAccount }
  }

  const rate = {
    provider: RELAY_PROVIDER_ID, model: 'model-one', version: 'v1', currency: 'usd',
    inputPerMillion: 1.25, cacheReadPerMillion: 0, cacheWritePerMillion: 2, outputPerMillion: 3,
  }

  it('retries one transient gateway response and commits only the successful model list', async () => {
    const { routes, call, fetchImpl, settings, credentials } = setup()
    const cancel = vi.fn()
    const failed = new Response(new ReadableStream({ cancel }), { status: 502 })
    fetchImpl.mockResolvedValueOnce(failed)
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).body).toMatchObject({
        ok: true, models: [{ id: 'model-one' }],
      })
      expect(cancel).toHaveBeenCalledOnce()
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET'])
      expect(settings.writes).toHaveLength(1)
      expect(credentials.value()).toBe('test-key')
    } finally { routes.dispose() }
  })

  it.each([401, 403, 429, 400])('does not retry HTTP %s or keep its error stream open', async status => {
    const { routes, call, fetchImpl, credentials } = setup()
    const cancel = vi.fn()
    fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status }))
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'bad-key' })).status).toBe(502)
      expect(cancel).toHaveBeenCalledOnce()
      expect(fetchImpl).toHaveBeenCalledOnce()
      expect(credentials.value()).toBeUndefined()
    } finally { routes.dispose() }
  })

  it.each([
    [403, 'insufficient_user_quota', 'relay-account-quota'],
    [403, 'insufficient_token_quota', 'relay-key-quota'],
    [403, 'access_denied', 'relay-permission'],
    [402, 'payment_required', 'relay-account-quota'],
    [429, 'insufficient_user_quota', 'relay-account-quota'],
    [503, 'insufficient_token_quota', 'relay-key-quota'],
  ] as const)('keeps the existing catalog and login after %s %s', async (status, code, expected) => {
    const { routes, call, fetchImpl, credentials } = setup()
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).status).toBe(200)
      fetchImpl.mockClear()
      fetchImpl.mockResolvedValueOnce(Response.json({ error: { code, message: 'private error details' } }, { status }))
      expect(await call(RELAY_REFRESH_PATH)).toEqual({ status: 502, body: { ok: false, code: expected } })
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({
        configured: true, modelCount: 1, sync: { phase: 'failed', error: expected },
      })
      expect(credentials.value()).toBe('test-key')
      expect(fetchImpl).toHaveBeenCalledOnce()
    } finally { routes.dispose() }
  })

  it('recognizes a JSON quota refusal sent as plain text by a gateway', async () => {
    const { routes, call, fetchImpl, credentials } = setup()
    fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'insufficient_user_quota' } }), { status: 403 }))
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).body).toEqual({ ok: false, code: 'relay-account-quota' })
      expect(credentials.value()).toBeUndefined()
    } finally { routes.dispose() }
  })

  it('bounds a hanging JSON error body and still rejects an unverified key', async () => {
    const { routes, call, fetchImpl, credentials } = setup()
    const cancel = vi.fn()
    fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      status: 403, headers: { 'content-type': 'application/json' },
    }))
    try {
      const start = Date.now()
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).body).toEqual({ ok: false, code: 'relay-auth' })
      expect(Date.now() - start).toBeLessThan(2_000)
      expect(cancel).toHaveBeenCalledOnce()
      expect(credentials.value()).toBeUndefined()
    } finally { routes.dispose() }
  })

  it('honors a long Retry-After without another catalog request or a delayed credential write', async () => {
    const { routes, call, fetchImpl, credentials } = setup()
    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'retry-after': '120' } }))
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'key' })).body).toMatchObject({ code: 'relay-server' })
      expect(fetchImpl).toHaveBeenCalledOnce()
      expect(credentials.value()).toBeUndefined()
    } finally { routes.dispose() }
  })

  it.each([true, false])('does not let a late 401 from an old credential disable a new login (notified: %s)', async notified => {
    const { routes, call, fetchImpl, credentials } = setup()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })
      const pending = deferred<Response>()
      fetchImpl.mockReturnValueOnce(pending.promise)
      const first = call(RELAY_REFRESH_PATH)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
      await credentials.seam.set({} as CredentialRef, 'replacement-key')
      if (notified) routes.invalidateCredential()
      pending.resolve(new Response(null, { status: 401 }))
      expect((await first).body).toEqual({ ok: false, code: 'configuration-changed' })
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: true })
    } finally { routes.dispose() }
  })

  it.each([RELAY_CONFIGURE_PATH, RELAY_DESKTOP_PRICES_PATH])(
    'bounds a stalled response stream even when the fetch implementation ignores abort at %s', async path => {
      const { routes, call, fetchImpl, credentials, settings } = setup({}, 'previous-key')
      const cancel = vi.fn()
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const response = new Response(new ReadableStream<Uint8Array>({
        start(stream) { controller = stream; stream.enqueue(new TextEncoder().encode('{"data":[')) },
        cancel,
      }))
      fetchImpl.mockResolvedValueOnce(response)
      try {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const pending = call(path, { apiKey: 'candidate' })
        await vi.advanceTimersByTimeAsync(1)
        expect(response.body?.locked).toBe(true)
        await vi.advanceTimersByTimeAsync(15_000)
        expect(cancel).toHaveBeenCalledOnce()
        const result = await pending
        expect(response.body?.locked).toBe(false)
        expect(result.body).toMatchObject(path === RELAY_CONFIGURE_PATH
          ? { ok: false, code: 'relay-unreachable' }
          : { ok: true, state: 'unconfirmed', prices: [] })
        expect(credentials.value()).toBeUndefined()
        expect(settings.writes).toHaveLength(0)
        expect(fetchImpl).toHaveBeenCalledOnce()
      } finally {
        if (response.body?.locked) controller.close()
        routes.dispose()
      }
    },
  )

  it.each([
    [RELAY_CONFIGURE_PATH, 15_000, { ok: false, code: 'relay-unreachable' }],
    [RELAY_DESKTOP_PRICES_PATH, 8_000, { ok: true, state: 'unconfirmed', prices: [] }],
    [RELAY_DESKTOP_GROWTH_RESERVE_PATH, 8_000, { ok: true, state: 'unconfirmed' }],
  ] as const)('releases %s before the headers arrive even if the transport ignores abort', async (path, deadline, expected) => {
    const { routes, call, fetchImpl, settings, credentials } = setup({}, 'previous-key')
    const upstream = deferred<Response>()
    const cancel = vi.fn()
    const onResult = vi.fn()
    fetchImpl.mockReturnValueOnce(upstream.promise)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = call(path, { apiKey: 'candidate' }).then(onResult)
    try {
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchImpl).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(deadline - 2)
      expect(onResult).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(2)
      expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(onResult).toHaveBeenCalledOnce()
      expect(onResult.mock.calls[0][0].body).toMatchObject(expected)
      expect(fetchImpl).toHaveBeenCalledOnce()
      expect(credentials.value()).toBeUndefined()
      expect(settings.writes).toHaveLength(0)
      if (path === RELAY_CONFIGURE_PATH) {
        expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement' })).status).toBe(200)
        expect(credentials.value()).toBe('replacement')
      }
      upstream.resolve(new Response(new ReadableStream({ cancel })))
      await vi.advanceTimersByTimeAsync(1)
      expect(cancel).toHaveBeenCalledOnce()
      expect(onResult).toHaveBeenCalledOnce()
    } finally {
      upstream.resolve(Response.json({ data: [] }))
      await pending
      routes.dispose()
    }
  })

  it.each([RELAY_CONFIGURE_PATH, RELAY_REMOVE_PATH])('rejects an old %s body after a new account has been saved', async path => {
    const { call, routes, credentials, settings, fetchImpl } = setup()
    const started = deferred<void>()
    const proceed = deferred<void>()
    const request = relayRequest(path)
    Object.defineProperty(request, Symbol.asyncIterator, {
      value: async function * () {
        started.resolve()
        await proceed.promise
        yield JSON.stringify({ apiKey: 'stale' })
      },
    })
    try {
      const old = invoke(routes, path, request)
      await started.promise
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement' })).status).toBe(200)
      proceed.resolve()
      expect(await old).toEqual({ status: 409, body: { ok: false, code: 'configuration-changed' } })
      expect(credentials.value()).toBe('replacement')
      expect(fetchImpl).toHaveBeenCalledOnce()
      expect(settings.writes).toHaveLength(1)
    } finally { proceed.resolve(); routes.dispose() }
  })

  it('does not report a usable account if the catalog rejects it during first-run discovery', async () => {
    const { routes, call, selection, officialAccount, fetchImpl } = setup()
    const started = deferred<void>()
    const proceed = deferred<void>()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'original' })
      selection.model = RELAY_PENDING_MODEL_ID
      officialAccount.getState = async () => {
        started.resolve()
        await proceed.promise
        return { status: 'signed-out' }
      }
      const status = call(RELAY_STATUS_PATH)
      await started.promise
      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }))
      expect((await call(RELAY_REFRESH_PATH)).body).toMatchObject({ ok: false, code: 'relay-auth' })
      proceed.resolve()
      expect((await status).body).toMatchObject({ configured: false, sync: { phase: 'failed', error: 'relay-auth' } })
    } finally { proceed.resolve(); routes.dispose() }
  })

  it('requires successful revalidation to clear a rejection for the current account', async () => {
    const { routes, call, fetchImpl } = setup()
    const upstream = deferred<Response>()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'expired' })
      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }))
      expect((await call(RELAY_REFRESH_PATH)).body).toEqual({ ok: false, code: 'relay-auth' })
      fetchImpl.mockReturnValueOnce(upstream.promise)
      const retry = call(RELAY_REFRESH_PATH)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3))
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: false, sync: { phase: 'refreshing', error: 'relay-auth' } })
      upstream.resolve(new Response(null, { status: 429 }))
      expect((await retry).body).toEqual({ ok: false, code: 'relay-rate-limit' })
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: false, sync: { phase: 'failed', error: 'relay-auth' } })
      expect((await call(RELAY_REFRESH_PATH)).status).toBe(200)
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: true, sync: { phase: 'ready' } })
    } finally { upstream.resolve(new Response(null, { status: 401 })); routes.dispose() }
  })

  it('rejects a status read if the credential changed during the read', async () => {
    const { routes, call, credentials } = setup()
    const started = deferred<void>()
    const proceed = deferred<void>()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'old' })
      const describe = credentials.seam.describe
      credentials.seam.describe = async ref => {
        const snapshot = await describe(ref)
        started.resolve()
        await proceed.promise
        return snapshot
      }
      const pending = call(RELAY_STATUS_PATH)
      await started.promise
      expect((await call(RELAY_REMOVE_PATH)).status).toBe(200)
      proceed.resolve()
      expect(await pending).toEqual({ status: 409, body: { ok: false, code: 'configuration-changed' } })
      expect((await call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: false, credentialConfigured: false })
    } finally { proceed.resolve(); routes.dispose() }
  })

  it('aborts pending discovery on disposal and rejects a late success without storing the key', async () => {
    const { routes, call, fetchImpl, settings, credentials } = setup()
    const pending = deferred<Response>()
    fetchImpl.mockReturnValueOnce(pending.promise)
    const configuring = call(RELAY_CONFIGURE_PATH, { apiKey: 'pending' })
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce())
    routes.dispose()
    pending.resolve(Response.json({ data: [{ id: 'late-model' }] }))
    expect((await configuring).body).toMatchObject({ ok: false })
    expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(credentials.value()).toBeUndefined()
    expect(settings.writes).toHaveLength(0)
  })

  it('does not share cached prices or pending usage if an external key change precedes notification', async () => {
    const { routes, call, credentials, fetchImpl } = setup({}, 'old-key')
    const delayed = deferred<Response>()
    try {
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [rate] }))
      expect((await call(RELAY_DESKTOP_PRICES_PATH)).body).toMatchObject({ prices: [{ version: 'v1' }] })
      fetchImpl.mockReturnValueOnce(delayed.promise)
      const oldUsage = call(RELAY_DESKTOP_USAGE_PATH)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
      await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'new-key')
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [{ ...rate, version: 'v2' }] }))
      expect((await call(RELAY_DESKTOP_PRICES_PATH)).body).toMatchObject({ prices: [{ version: 'v2' }] })
      expect(fetchImpl.mock.calls[1][1]?.signal?.aborted).toBe(true)
      fetchImpl.mockResolvedValueOnce(Response.json({ entries: [], nextCursor: 'new-account' }))
      expect((await call(RELAY_DESKTOP_USAGE_PATH)).body).toMatchObject({ nextCursor: 'new-account' })
      delayed.resolve(Response.json({ entries: [], nextCursor: 'old-account' }))
      expect((await oldUsage).body).toEqual({ ok: true, state: 'unconfirmed', entries: [] })
    } finally { routes.dispose() }
  })

  it.each([RELAY_DESKTOP_GROWTH_RESERVE_PATH, RELAY_DESKTOP_GROWTH_CANCEL_PATH])(
    'blocks incomplete requests and account switches during a slow body at %s', async path => {
      const { routes, call, credentials, fetchImpl } = setup({}, 'old-key')
      try {
        expect((await call(path, null)).status).toBe(400)
        const started = deferred<void>()
        const proceed = deferred<void>()
        const request = relayRequest(path)
        Object.defineProperty(request, Symbol.asyncIterator, {
          value: async function* () {
            started.resolve()
            await proceed.promise
            yield Buffer.from(JSON.stringify({ reservationRef: 'test-reservation', idempotencyKey: 'test-write' }))
          },
        })
        const pending = invoke(routes, path, request)
        await started.promise
        await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'new-key')
        routes.invalidateCredential()
        proceed.resolve()
        expect(await pending).toMatchObject({ status: 409, body: { code: 'configuration-changed' } })
        expect(fetchImpl).not.toHaveBeenCalled()
      } finally { routes.dispose() }
    },
  )

  it('never retries writes on a gateway error or reuses a generated idempotency key for distinct operations', async () => {
    const { routes, call, fetchImpl } = setup({}, 'saved')
    vi.useFakeTimers({ toFake: ['Date'] })
    fetchImpl.mockImplementation(async () => new Response(null, { status: 503 }))
    try {
      const results = await Promise.all([call(RELAY_DESKTOP_GROWTH_RESERVE_PATH), call(RELAY_DESKTOP_GROWTH_RESERVE_PATH)])
      expect(results.map(result => result.body)).toEqual(Array(2).fill({ ok: true, state: 'unconfirmed' }))
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      const keys = fetchImpl.mock.calls.map(([, init]) => new Headers(init?.headers).get('idempotency-key'))
      expect(keys[0]).toBeTruthy()
      expect(keys[0]).not.toBe(keys[1])
    } finally { routes.dispose() }
  })

  it('never substitutes the default budget for an explicitly invalid limit or route', async () => {
    const { routes, call, fetchImpl } = setup({}, 'saved')
    try {
      for (const invalid of [
        { maxRequests: 0 }, { maxRequests: -1 }, { maxRequests: 0.1 }, { maxRequests: '3' },
        { maxCostMinor: '-1' }, { maxCostMinor: 7 }, { currency: '' }, { provider: null },
        { model: '' }, { idempotencyKey: 'not\nvalid' },
      ]) {
        expect((await call(RELAY_DESKTOP_GROWTH_RESERVE_PATH, invalid)).status).toBe(400)
      }
      expect(fetchImpl).not.toHaveBeenCalled()
      fetchImpl.mockResolvedValueOnce(Response.json({ reservationRef: 'approved' }))
      const input = { provider: 'bai', model: 'model-one', maxRequests: 3, maxCostMinor: '100', currency: 'CNY' }
      const result = await call(RELAY_DESKTOP_GROWTH_RESERVE_PATH, { ...input, idempotencyKey: 'one-reservation' })
      expect(result.body).toMatchObject({ state: 'available', reservation: { reservationRef: 'approved' } })
      expect(fetchImpl).toHaveBeenCalledOnce()
      const [, request] = fetchImpl.mock.calls[0]
      expect(new Headers(request?.headers).get('idempotency-key')).toBe('one-reservation')
      expect(JSON.parse(String(request?.body))).toEqual(input)
    } finally { routes.dispose() }
  })

  it('rejects malformed optional service parameters without sending a different usage or cancellation request', async () => {
    const { routes, call, fetchImpl } = setup({}, 'saved')
    try {
      for (const value of ['\ud800', 'a\nb', 4]) {
        expect((await call(RELAY_DESKTOP_USAGE_PATH, { cursor: value })).status).toBe(400)
        expect((await call(RELAY_DESKTOP_GROWTH_CANCEL_PATH, { reservationRef: value })).status).toBe(400)
      }
      expect((await call(RELAY_DESKTOP_GROWTH_CANCEL_PATH, { reservationRef: '..' })).status).toBe(400)
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally { routes.dispose() }
  })

  it('does not expose optional endpoints to an unconfigured ambient credential under strict offline', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials('ambient-key')
    const fetchImpl = vi.fn<typeof fetch>()
    const routes = makeRelayRoutes({ settings: settings.seam, credentials: credentials.seam, fetchImpl,
      privacyPolicy: { network: { strictOfflineMode: true } } })
    try {
      for (const path of [RELAY_DESKTOP_OVERVIEW_PATH, RELAY_DESKTOP_PRICES_PATH, RELAY_DESKTOP_USAGE_PATH,
        RELAY_DESKTOP_GROWTH_RESERVE_PATH, RELAY_DESKTOP_GROWTH_CANCEL_PATH]) {
        const result = await invoke(routes, path, relayRequest(path, { reservationRef: 'not-sent' }))
        expect(result).toMatchObject({ status: 403, body: { ok: false, code: 'offline-mode' } })
      }
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally { routes.dispose() }
  })

  it('coalesces price reads and cancels oversized optional responses before buffering', async () => {
    const { routes, call, fetchImpl } = setup()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })
      const pending = deferred<Response>()
      fetchImpl.mockReturnValueOnce(pending.promise)
      const prices = call(RELAY_DESKTOP_PRICES_PATH)
      const warming = routes.warmPrices()
      await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThan(1))
      pending.resolve(Response.json({ prices: [rate] }))
      await warming
      expect((await prices).body).toMatchObject({ prices: [{ version: 'v1' }] })
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(fetchImpl.mock.calls[1][1]?.redirect).toBe('error')
      const cancel = vi.fn()
      fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)) },
        cancel,
      })))
      expect((await call(RELAY_DESKTOP_USAGE_PATH)).body).toMatchObject({ state: 'unconfirmed' })
      expect(cancel).toHaveBeenCalledOnce()
    } finally { routes.dispose() }
  })

  it('drops usage results and cancels read requests belonging to an old account', async () => {
    const { routes, call, fetchImpl } = setup()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })
      const pending = deferred<Response>()
      fetchImpl.mockReturnValueOnce(pending.promise)
      const usage = call(RELAY_DESKTOP_USAGE_PATH)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'second-key' })
      pending.resolve(Response.json({ entries: [{ entryRef: 'old-account', at: '2026-12-01', status: 'paid', currency: 'USD', amountMinor: '100' }] }))
      expect((await usage).body).toEqual({ ok: true, state: 'unconfirmed', entries: [] })
      expect(fetchImpl.mock.calls[1][1]?.signal?.aborted).toBe(true)
    } finally { routes.dispose() }
  })

  it('prices only the exact route or its unique bai alias and never guesses between versions', async () => {
    const { routes, call, fetchImpl } = setup()
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [
        { ...rate, provider: 'upstream-a' }, { ...rate, provider: 'upstream-b' },
        { ...rate, model: 'alias', provider: 'bai', reasoningPerMillion: 0 },
        { ...rate, model: 'exact', provider: 'bai', outputPerMillion: 99 },
        { ...rate, model: 'exact', reasoningPerMillion: 3 },
        { ...rate, model: 'duplicate' }, { ...rate, model: 'duplicate', version: 'v2' },
        { ...rate, model: 'duplicate', provider: 'bai' },
        { ...rate, model: 'conflict' }, { ...rate, model: 'conflict', version: undefined },
        { ...rate, model: 'invalid-exact', currency: '' }, { ...rate, model: 'invalid-exact', provider: 'bai' },
        { ...rate, model: 'future', effectiveAt: '2999-01-01T00:00:00Z' },
        { ...rate, model: 'partial', cacheReadPerMillion: undefined },
        { ...rate, model: 'rounded', inputPerMillion: 0.0000001 },
        { ...rate, model: 'invalid', reasoningPerMillion: -1 },
        { ...rate, model: 'inexact', reasoningPerMillion: 1.0000001 },
        { ...rate, model: 'separate', reasoningPerMillion: 4.5 },
      ] }))
      await routes.warmPrices()
      const price = (model: string) => routes.lookupModelRequestTariff(RELAY_PROVIDER_ID, model)
      for (const model of ['model-one', 'duplicate', 'conflict', 'invalid-exact', 'future', 'partial', 'rounded', 'invalid', 'inexact']) {
        expect(price(model), model).toBeUndefined()
      }
      expect(routes.lookupModelRequestTariff('upstream-a', 'model-one')).toBeUndefined()
      expect(price('exact')).toEqual({
        provider: RELAY_PROVIDER_ID, model: 'exact', currency: 'USD', uncachedInputPerMillion: '1.25',
        cacheReadPerMillion: '0', cacheWritePerMillion: '2', outputPerMillion: '3',
      })
      expect(price('alias')).toMatchObject({ provider: RELAY_PROVIDER_ID, model: 'alias', reasoningPerMillion: '0' })
      expect(price('separate')).toMatchObject({ reasoningPerMillion: '4.5' })
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    } finally { routes.dispose() }
  })

  it('expires request rates after a minute and coalesces retries even when the service is offline', async () => {
    vi.useFakeTimers()
    const { routes, call, fetchImpl } = setup()
    const read = () => routes.lookupModelRequestTariff(RELAY_PROVIDER_ID, rate.model)
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [rate] }))
      expect(read()).toBeUndefined()
      await routes.warmPrices()
      expect(read()).toEqual(expect.objectContaining({ currency: 'USD' }))
      expect(read()).not.toHaveProperty('reasoningPerMillion')
      vi.advanceTimersByTime(60_000)
      fetchImpl.mockResolvedValueOnce(new Response('', { status: 503 }))
      expect(read()).toBeUndefined()
      expect(read()).toBeUndefined()
      await routes.warmPrices()
      expect(read()).toBeUndefined()
      expect(fetchImpl).toHaveBeenCalledTimes(3)
      vi.advanceTimersByTime(60_000)
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [{ ...rate, currency: 'CNY' }] }))
      await routes.warmPrices()
      expect(read()).toMatchObject({ currency: 'CNY' })
    } finally { routes.dispose() }
  })

  it('isolates balances, prices and late responses across credential changes', async () => {
    const { routes, call, fetchImpl } = setup()
    const read = () => routes.lookupModelRequestTariff(RELAY_PROVIDER_ID, rate.model)
    try {
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })
      fetchImpl.mockResolvedValueOnce(Response.json({ capabilities: ['balance:read'] }))
        .mockResolvedValueOnce(Response.json({ accountRef: 'first', balances: [] }))
        .mockResolvedValueOnce(Response.json({ prices: [rate] }))
      expect((await call(RELAY_DESKTOP_OVERVIEW_PATH)).body).toMatchObject({ accountRef: 'first' })
      await routes.warmPrices()
      expect(read()).toMatchObject({ currency: 'USD' })
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'second-key' })
      fetchImpl.mockResolvedValueOnce(Response.json({ capabilities: ['balance:read'] }))
        .mockResolvedValueOnce(Response.json({ accountRef: 'second', balances: [] }))
      expect((await call(RELAY_DESKTOP_OVERVIEW_PATH)).body).toMatchObject({ accountRef: 'second' })
      let finish!: (response: Response) => void
      fetchImpl.mockImplementationOnce(async () => new Promise<Response>(resolve => { finish = resolve }))
      expect(read()).toBeUndefined()
      const delayed = routes.warmPrices()
      await call(RELAY_CONFIGURE_PATH, { apiKey: 'third-key' })
      fetchImpl.mockResolvedValueOnce(Response.json({ prices: [{ ...rate, currency: 'CNY' }] }))
      await routes.warmPrices()
      finish(Response.json({ prices: [rate] }))
      await delayed
      expect(read()).toMatchObject({ currency: 'CNY' })
      await call(RELAY_REMOVE_PATH)
      expect(read()).toBeUndefined()
    } finally { routes.dispose() }
  })

  it.each([RELAY_REFRESH_PATH, RELAY_CONFIGURE_PATH])('fills discovered Sonnet image input on setup and %s while preserving overrides', async path => {
    const fixture = setup()
    const sonnet = { id: 'claude-sonnet-5-5', name: 'Claude Sonnet' }
    const alias = { id: 'claude-sonnet-5-5-custom', name: 'Claude Sonnet' }
    fixture.fetchImpl.mockImplementation(async () => Response.json({ data: [sonnet, alias] }))
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).status).toBe(200)
      const profile = (fixture.settings.value.providers as Record<string, Record<string, unknown>>)['project-relay']
      expect(profile.defaultInput).toEqual(['text'])
      expect(profile.models).toEqual([{ ...sonnet, input: ['text', 'image'] }, alias])

      const configuredAlias = { ...alias, input: ['text', 'image'], contextWindow: 12_345 }
      profile.models = [{ ...sonnet, reasoning: true }, configuredAlias]
      expect((await fixture.call(path, { apiKey: 'test-key' })).status).toBe(200)
      expect(profile.models).toEqual([{ ...sonnet, reasoning: true, input: ['text', 'image'] }, configuredAlias])

      const manualSonnet = { ...sonnet, input: ['text'] }
      profile.models = [manualSonnet, configuredAlias]
      expect((await fixture.call(path, { apiKey: 'test-key' })).status).toBe(200)
      expect(profile.models).toEqual([manualSonnet, configuredAlias])
    } finally { fixture.routes.dispose() }
  })

  it('never queries bai or opens authorization passively for an unconfigured account', async () => {
    vi.useFakeTimers()
    const fixture = setup()
    try {
      await vi.advanceTimersByTimeAsync(RELAY_REFRESH_INTERVAL_MS * 2)
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ firstRun: true, configured: false })
      expect(fixture.fetchImpl).not.toHaveBeenCalled()
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('chooses a real discovered bai model only for an unconfigured first user', async () => {
    const fixture = setup()
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).status).toBe(200)
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: 'model-one' })
      expect(fixture.saveSelection).toHaveBeenCalledTimes(1)
    } finally { fixture.routes.dispose() }
  })

  it('prefers the discovered deepseek-flash model regardless of catalog order', async () => {
    const fixture = setup()
    fixture.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'other-model' }, { id: 'deepseek-flash' }] })))
    try {
      await fixture.routes.initializeDefault()
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: 'deepseek-flash' })
      expect(fixture.saveSelection).toHaveBeenCalledTimes(2)
    } finally { fixture.routes.dispose() }
  })

  it.each([
    [['other-model', 'deepseek-v4.1-flash'], 'deepseek-v4.1-flash'],
    [['other-model', 'deepseek-v4.1-flash', 'deepseek-flash'], 'deepseek-flash'],
    [['other-model', 'custom/deepseek-v4.1-flash', 'deepseek-v4.1-flash-test'], 'other-model'],
  ] as const)('selects only an advertised Flash ID for initial connection and restart with %j', async (ids, expected) => {
    const models = ids.map(id => ({ id, name: id }))
    const connect = setup()
    const restart = setup({ provider: RELAY_PROVIDER_ID, model: RELAY_PENDING_MODEL_ID }, 'saved')
    connect.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ data: models })))
    Object.assign(restart.settings.value.providers as object, { [RELAY_PROVIDER_ID]: relayProviderProfile(models) })
    try {
      const reply = await connect.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(reply.body).toMatchObject({ ok: true, models })
      await restart.routes.initializeDefault()
      for (const fixture of [connect, restart]) {
        expect(fixture.selection).toEqual({ provider: RELAY_PROVIDER_ID, model: expected })
        expect(fixture.saveSelection).toHaveBeenCalledOnce()
      }
      expect(restart.fetchImpl).not.toHaveBeenCalled()
    } finally { connect.routes.dispose(); restart.routes.dispose() }
  })

  it('uses the exact discovered Flash ID in implicit relay reservations and preserves explicit choices', async () => {
    const { settings, fetchImpl, routes, call } = setup({}, 'saved')
    const models = ['other-model', 'deepseek-v4.1-flash'].map(id => ({ id, name: id }))
    Object.assign(settings.value.providers as object, { [RELAY_PROVIDER_ID]: relayProviderProfile(models) })
    try {
      await call(RELAY_DESKTOP_GROWTH_RESERVE_PATH, {})
      await call(RELAY_DESKTOP_GROWTH_RESERVE_PATH, { model: 'other-model' })
      expect(fetchImpl.mock.calls.map(([, opts]) => JSON.parse(String(opts?.body)).model))
        .toEqual(['deepseek-v4.1-flash', 'other-model'])
    } finally { routes.dispose() }
  })

  it('seeds the first-user bai route without inventing models, credentials or external requests', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    try {
      await fixture.routes.initializeDefault()
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: RELAY_PENDING_MODEL_ID })
      expect(fixture.settings.writes).toHaveLength(0)
      expect(fixture.credentials.value()).toBeUndefined()
      expect(fixture.fetchImpl).not.toHaveBeenCalled()
      await fixture.routes.initializeDefault()
      expect(fixture.saveSelection).toHaveBeenCalledTimes(1)
      const describe = fixture.settings.seam.describe
      fixture.settings.seam.describe = () => [...describe(), { ns: 'agent-default-model', value: { ...fixture.selection }, user: { ...fixture.selection } }]
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ configured: false, firstRun: true, modelCount: 0 })
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: 'model-one' })
    } finally { fixture.routes.dispose() }
  })

  it.each(['official-login', 'saved-default', 'custom-provider', 'readonly'])('does not seed bai for %s', async kind => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    if (kind === 'official-login') fixture.officialAccount.getState = async () => ({ status: 'credential-stored' })
    if (kind === 'saved-default') {
      const describe = fixture.settings.seam.describe
      fixture.settings.seam.describe = () => [...describe(), { ns: 'agent-default-model', value: {}, user: { ...fixture.selection } }]
    }
    if (kind === 'custom-provider') (fixture.settings.value.providers as Record<string, unknown>).custom = { models: [{ id: 'saved-model' }] }
    if (kind === 'readonly') fixture.settings.seam.writable = false
    try {
      await fixture.routes.initializeDefault()
      expect(fixture.saveSelection).not.toHaveBeenCalled()
      expect(fixture.settings.writes).toHaveLength(0)
      expect(fixture.fetchImpl).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('does not install a pending default after credentials change during initial account discovery', async () => {
    const { routes, credentials, officialAccount, saveSelection } = setup()
    officialAccount.getState = async () => {
      await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'replacement-key')
      routes.invalidateCredential()
      return { status: 'signed-out' }
    }
    try {
      await routes.initializeDefault()
      expect(saveSelection).not.toHaveBeenCalled()
    } finally { routes.dispose() }
  })

  it('preserves a default changed while initial account metadata is loading', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    fixture.officialAccount.getState = async () => {
      Object.assign(fixture.selection, { provider: 'custom', model: 'user-choice' })
      return { status: 'signed-out' }
    }
    try {
      await fixture.routes.initializeDefault()
      expect(fixture.saveSelection).not.toHaveBeenCalled()
      expect(fixture.selection).toEqual({ provider: 'custom', model: 'user-choice' })
    } finally { fixture.routes.dispose() }
  })

  it('replaces only the untouched SDK default for a genuinely unauthenticated first user', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: 'model-one' })
    } finally { fixture.routes.dispose() }
  })

  it('preserves the official selection if an official account is already connected', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    fixture.officialAccount.getState = async () => ({ status: 'credential-stored' })
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('distinguishes schema-populated bootstrap profiles from explicit provider configuration', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    const describe = fixture.settings.seam.describe
    fixture.settings.seam.describe = () => describe().map(entry => ({ ...entry,
      value: { ...(entry.value as Record<string, unknown>), providers: {
        ...((entry.value as Record<string, unknown>).providers as Record<string, unknown>),
        'openai-codex': { defaultContextWindow: 128_000, defaultMaxTokens: 16_384, defaultInput: ['text'], streamIdleTimeoutMs: 300_000 },
      } }, base: { providers: { 'openai-codex': {} } }, user: {},
    }))
    try {
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ firstRun: true })
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.selection).toEqual({ provider: 'project-relay', model: 'model-one' })
    } finally { fixture.routes.dispose() }
  })

  it.each([false, true])('honors the official secret-presence sidecar: configured=%s', async configured => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    const describe = fixture.settings.seam.describe
    fixture.settings.seam.describe = () => [...describe(), {
      ns: 'llm-deepseek', value: {}, secrets: [{ path: ['apiKey'], set: configured }],
    }]
    try {
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ firstRun: !configured })
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).toHaveBeenCalledTimes(configured ? 0 : 1)
    } finally { fixture.routes.dispose() }
  })

  it('preserves an explicitly configured bootstrap provider despite schema defaults', async () => {
    const fixture = setup()
    const describe = fixture.settings.seam.describe
    fixture.settings.seam.describe = () => describe().map(entry => ({ ...entry,
      base: { providers: { 'openai-codex': {} } }, user: { providers: { 'openai-codex': { models: [{ id: 'saved-model' }] } } },
    }))
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('preserves existing OAuth provider users even when their bootstrap profile is empty', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    fixture.credentials.setRecords([{ key: credentialKey('llm-pi-ai', 'openai-codex'), kind: 'grant' }])
    try {
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ firstRun: false })
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('preserves an explicit saved official-model choice even without authentication', async () => {
    const fixture = setup({ provider: 'deepseek-official', model: 'deepseek-flash' })
    const describe = fixture.settings.seam.describe
    fixture.settings.seam.describe = () => [...describe(), { ns: 'agent-default-model', value: {}, user: { provider: 'deepseek-official', model: 'deepseek-flash' } }] as ReturnType<typeof describe>
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('preserves existing default selections and third-party providers', async () => {
    const fixture = setup({ provider: 'custom', model: 'custom-model' })
    const custom = { api: 'openai-completions', models: [{ id: 'custom-model' }] }
    ;(fixture.settings.value.providers as Record<string, unknown>).custom = custom
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
      expect(fixture.selection).toEqual({ provider: 'custom', model: 'custom-model' })
      expect((fixture.settings.value.providers as Record<string, unknown>).custom).toEqual(custom)
    } finally { fixture.routes.dispose() }
  })

  it('does not take over users with another provider even if their default is blank', async () => {
    const fixture = setup()
    ;(fixture.settings.value.providers as Record<string, unknown>).custom = { apiKeyEnv: 'OTHER_KEY' }
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      expect(fixture.saveSelection).not.toHaveBeenCalled()
    } finally { fixture.routes.dispose() }
  })

  it('updates only the model list, retains capability overrides and skips unchanged writes', async () => {
    const fixture = setup()
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      const provider = (fixture.settings.value.providers as Record<string, Record<string, unknown>>)['project-relay']!
      provider.customCapability = 'retain-me'
      ;(provider.models as Array<Record<string, unknown>>)[0]!.contextWindow = 99_000
      fixture.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'model-one', name: 'Updated' }, { id: 'model-two' }] })))
      expect((await fixture.call(RELAY_REFRESH_PATH)).status).toBe(200)
      expect(provider.models).toEqual([{ id: 'model-one', name: 'Updated', contextWindow: 99_000 }, { id: 'model-two', name: 'model-two' }])
      expect(provider.customCapability).toBe('retain-me')
      expect(fixture.settings.writes.at(-1)?.ops[0]?.path).toEqual(['providers', 'project-relay', 'models'])
      const writes = fixture.settings.writes.length
      fixture.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'model-one', name: 'Updated' }, { id: 'model-two' }] })))
      await fixture.call(RELAY_REFRESH_PATH)
      expect(fixture.settings.writes).toHaveLength(writes)
      expect(fixture.saveSelection).toHaveBeenCalledTimes(1)
    } finally { fixture.routes.dispose() }
  })

  it.each([401, 429, 500])('retains catalog, credentials and selection after HTTP %s', async status => {
    const fixture = setup()
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      const before = JSON.stringify(fixture.settings.value)
      fixture.fetchImpl.mockResolvedValueOnce(new Response('', { status }))
      expect((await fixture.call(RELAY_REFRESH_PATH)).status).toBe(502)
      expect(JSON.stringify(fixture.settings.value)).toBe(before)
      expect(fixture.credentials.value()).toBe('test-key')
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({ sync: { phase: 'failed' } })
    } finally { fixture.routes.dispose() }
  })

  it('keeps the active connection usable when a replacement key is rejected', async () => {
    const fixture = setup()
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'original-key' })).status).toBe(200)
      const previous = (await fixture.call(RELAY_STATUS_PATH)).body
      fixture.fetchImpl.mockResolvedValueOnce(new Response('', { status: 401 }))
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'mistyped-key' })).body)
        .toEqual({ ok: false, code: 'relay-auth' })
      expect(fixture.credentials.value()).toBe('original-key')
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toEqual(previous)

      fixture.fetchImpl.mockResolvedValueOnce(new Response('', { status: 401 }))
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'original-key' })
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({
        configured: false, sync: { phase: 'failed', error: 'relay-auth' },
      })
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: '   ' })
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({
        configured: false, sync: { phase: 'failed', error: 'relay-auth' },
      })
    } finally { fixture.routes.dispose() }
  })

  it.each(['shutdown', 'external-change'])('does not commit a stale model list after %s during key storage', async interruption => {
    const { routes, credentials, settings, call } = setup()
    const store = credentials.seam.set
    try {
      credentials.seam.set = async (ref, key) => {
        await store(ref, key)
        if (interruption === 'shutdown') routes.dispose()
        else await store(ref, 'other-account')
      }
      const result = await call(RELAY_CONFIGURE_PATH, { apiKey: 'candidate' })
      expect(result.body).toEqual({ ok: false, code: 'configuration-changed' })
      expect(credentials.value()).toBe(interruption === 'shutdown' ? undefined : 'other-account')
      expect(settings.writes).toHaveLength(0)
    } finally { routes.dispose() }
  })

  it('does not announce a ready catalog or change the default after the account changes during settings persistence', async () => {
    const { routes, credentials, settings, call, saveSelection } = setup()
    const mutate = settings.seam.mutate
    try {
      settings.seam.mutate = async (...args) => {
        await mutate(...args)
        await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'new-account')
        routes.invalidateCredential()
      }
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'candidate' })).body).toEqual({ ok: false, code: 'configuration-changed' })
      expect(credentials.value()).toBe('new-account')
      expect(saveSelection).not.toHaveBeenCalled()
    } finally { routes.dispose() }
  })

  it('rejects a refresh when the key changes during a catalog write before the credential event', async () => {
    const { routes, credentials, settings, call, saveSelection, fetchImpl } = setup()
    try {
      expect((await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })).status).toBe(200)
      saveSelection.mockClear()
      const mutate = settings.seam.mutate
      settings.seam.mutate = async (...args) => {
        await mutate(...args)
        await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'second-key')
      }
      fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: 'old-account-only' }] }))
      expect(await call(RELAY_REFRESH_PATH)).toMatchObject({ status: 409, body: { code: 'configuration-changed' } })
      expect(credentials.value()).toBe('second-key')
      expect(saveSelection).not.toHaveBeenCalled()
      settings.seam.mutate = mutate
      expect((await call(RELAY_REFRESH_PATH)).body).toMatchObject({ ok: true, models: [{ id: 'model-one' }] })
      expect(fetchImpl.mock.calls.at(-1)?.[1]?.headers).toMatchObject({ authorization: 'Bearer second-key' })
    } finally { routes.dispose() }
  })

  it.each([true, false])('keeps a superseded account from selecting the first default (notified: %s)', async notified => {
    const { routes, credentials, call, officialAccount, saveSelection } = setup()
    officialAccount.getState = async () => {
      await credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'replacement-key')
      if (notified) routes.invalidateCredential()
      return { status: 'signed-out' }
    }
    try {
      const result = await call(RELAY_CONFIGURE_PATH, { apiKey: 'first-key' })
      expect(result).toMatchObject({ status: 409, body: { code: 'configuration-changed' } })
      expect(saveSelection).not.toHaveBeenCalled()
      expect(credentials.value()).toBe('replacement-key')
    } finally { routes.dispose() }
  })

  it('keeps the existing saved key and catalog usable if saving a replacement catalog fails', async () => {
    const fixture = setup()
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'original-key' })).status).toBe(200)
      const previousStatus = (await fixture.call(RELAY_STATUS_PATH)).body
      const previousSettings = JSON.stringify(fixture.settings.value)
      fixture.fetchImpl.mockImplementation(async () => Response.json({ data: [{ id: 'replacement-model' }] }))
      fixture.settings.seam.armFailure(new Error('cannot save model catalog'))
      const rejected = await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' })
      expect(rejected).toEqual({ status: 503, body: { ok: false, code: 'settings-save-failed' } })
      expect(fixture.credentials.value()).toBe('original-key')
      expect(JSON.stringify(fixture.settings.value)).toBe(previousSettings)
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toEqual(previousStatus)

      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' })).body)
        .toMatchObject({ ok: true, models: [{ id: 'replacement-model' }] })
      expect(fixture.credentials.value()).toBe('replacement-key')
    } finally { fixture.routes.dispose() }
  })

  it.each([undefined, 'ambient-key'])('clears the uncommitted saved key after first setup fails (ambient %s)', async ambientKey => {
    const fixture = setup({}, ambientKey)
    try {
      fixture.settings.seam.armFailure(new Error('cannot save model catalog'))
      const rejected = await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' })
      expect(rejected).toEqual({ status: 503, body: { ok: false, code: 'settings-save-failed' } })
      expect(fixture.credentials.value()).toBeUndefined()
      expect(fixture.settings.value.providers).toEqual({})
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({
        configured: false, profileConfigured: false, credentialConfigured: ambientKey !== undefined,
      })
    } finally { fixture.routes.dispose() }
  })

  it('preserves a newer key saved outside onboarding during a failed catalog write', async () => {
    const fixture = setup()
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'original-key' })).status).toBe(200)
      fixture.settings.seam.mutate = async () => {
        await fixture.credentials.seam.set(credentialRef(RELAY_CREDENTIAL_REF), 'external-key')
        throw new Error('cannot save model catalog')
      }
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' })).body)
        .toEqual({ ok: false, code: 'settings-save-failed' })
      expect(fixture.credentials.value()).toBe('external-key')
    } finally { fixture.routes.dispose() }
  })

  it('reports an unusable configuration when restoring the previous key also fails', async () => {
    const fixture = setup()
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'original-key' })).status).toBe(200)
      const store = fixture.credentials.seam.set
      fixture.credentials.seam.set = async (ref, key) => {
        if (key === 'original-key') throw new Error('cannot restore previous key')
        await store(ref, key)
      }
      fixture.settings.seam.armFailure(new Error('cannot save model catalog'))
      expect(await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' }))
        .toEqual({ status: 503, body: { ok: false, code: 'credential-rollback-failed' } })
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({
        configured: false, sync: { phase: 'failed', error: 'credential-rollback-failed' },
      })
    } finally { fixture.routes.dispose() }
  })

  it('retains custom provider and per-model capabilities when authorization is renewed', async () => {
    const fixture = setup()
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      const provider = (fixture.settings.value.providers as Record<string, Record<string, unknown>>)['project-relay']!
      provider.defaultMaxTokens = 32_768
      ;(provider.models as Array<Record<string, unknown>>)[0]!.contextWindow = 128_000
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'replacement-key' })
      expect(provider.defaultMaxTokens).toBe(32_768)
      expect(provider.models).toEqual([{ id: 'model-one', name: 'model-one', contextWindow: 128_000 }])
      expect(fixture.credentials.value()).toBe('replacement-key')
      expect(fixture.saveSelection).toHaveBeenCalledTimes(1)
      expect(fixture.settings.writes.at(-1)?.ops[0]?.path).toEqual(['providers', 'project-relay', 'models'])
    } finally { fixture.routes.dispose() }
  })

  it('retains the last working model catalog when refresh returns no models', async () => {
    const fixture = setup()
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      const before = JSON.stringify(fixture.settings.value)
      fixture.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })))
      expect((await fixture.call(RELAY_REFRESH_PATH)).body).toEqual({ ok: false, code: 'no-models' })
      expect(JSON.stringify(fixture.settings.value)).toBe(before)
      expect(fixture.credentials.value()).toBe('test-key')
    } finally { fixture.routes.dispose() }
  })

  it('reports default-selection persistence failure without hiding the connected catalog', async () => {
    const fixture = setup()
    fixture.saveSelection.mockRejectedValueOnce(new Error('unavailable profile'))
    try {
      expect((await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })).status).toBe(503)
      expect((await fixture.call(RELAY_STATUS_PATH)).body).toMatchObject({
        profileConfigured: true, credentialConfigured: true, sync: { phase: 'failed', error: 'default-save-failed' },
      })
    } finally { fixture.routes.dispose() }
  })

  it('deduplicates concurrent refreshes and rejects results after credential changes', async () => {
    const fixture = setup()
    try {
      await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
      let complete!: (response: Response) => void
      fixture.fetchImpl.mockImplementationOnce(async () => new Promise(resolve => { complete = resolve }))
      const first = fixture.call(RELAY_REFRESH_PATH)
      const second = fixture.call(RELAY_REFRESH_PATH)
      await vi.waitFor(() => expect(complete).toBeTypeOf('function'))
      await fixture.credentials.seam.set({} as CredentialRef, 'replacement-key')
      complete(new Response(JSON.stringify({ data: [{ id: 'new-model' }] })))
      expect((await first).body).toEqual({ ok: false, code: 'configuration-changed' })
      expect((await second).body).toEqual({ ok: false, code: 'configuration-changed' })
      expect(fixture.fetchImpl).toHaveBeenCalledTimes(2)
      expect(fixture.settings.writes).toHaveLength(1)
    } finally { fixture.routes.dispose() }
  })

  it('refreshes every five minutes and stops after disposal', async () => {
    vi.useFakeTimers()
    const fixture = setup()
    await fixture.call(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' })
    await vi.advanceTimersByTimeAsync(RELAY_REFRESH_INTERVAL_MS)
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(2)
    fixture.routes.dispose()
    await vi.advanceTimersByTimeAsync(RELAY_REFRESH_INTERVAL_MS * 2)
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('records relay-unreachable and safe cause metadata when browser connect fetch fails', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const onConnectError = vi.fn()
    const networkFailure = new TypeError('fetch failed for secret-key-material')
    ;(networkFailure as { cause?: unknown }).cause = Object.assign(new Error('connect ETIMEDOUT'), { name: 'Error', code: 'ETIMEDOUT' })
    const fetchImpl: typeof fetch = async () => { throw networkFailure }
    const routes = makeRelayRoutes({
      settings: settings.seam,
      credentials: credentials.seam,
      fetchImpl,
      onConnectError,
    })
    try {
      const started = await invoke(routes, RELAY_CONNECT_PATH, relayRequest(RELAY_CONNECT_PATH, {}))
      const flow = (started.body as RelayConnectResponse).connection
      const parameters = new URLSearchParams(new URL(flow.url!).hash.slice(1))
      const result = await fetch('http://127.0.0.1:' + parameters.get('port') + '/complete', {
        method: 'POST',
        headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ state: parameters.get('state')!, apiKey: 'browser-secret-key' }),
      })
      expect(result.status).toBe(400)
      const html = await result.text()
      expect(html).toContain('代理设置')
      expect(html).not.toContain('browser-secret-key')
      expect(html).not.toContain('secret-key-material')
      const state = await invoke(routes, RELAY_CONNECT_STATUS_PATH, relayRequest(RELAY_CONNECT_STATUS_PATH, {}))
      expect(state.body).toEqual({ ok: true, connection: { phase: 'failed', errorCode: 'relay-unreachable' } })
      expect(onConnectError).toHaveBeenCalledExactlyOnceWith({
        code: 'relay-unreachable',
        causeName: 'Error',
        causeCode: 'ETIMEDOUT',
      })
    } finally { routes.dispose() }
  })

  it('blocks relay onboarding with offline-mode under strict offline unless allowedHosts permits the relay host', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'model-one' }] })))
    let strictOfflineMode = true
    let allowedHosts: string[] = []
    const onConnectError = vi.fn()
    const routes = makeRelayRoutes({
      settings: settings.seam,
      credentials: credentials.seam,
      fetchImpl,
      get privacyPolicy() { return { network: { strictOfflineMode, allowedHosts } } },
      onConnectError,
    })
    try {
      const manual = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'offline-key' }))
      expect(manual).toEqual({ status: 403, body: { ok: false, code: 'offline-mode' } })
      expect(fetchImpl).not.toHaveBeenCalled()

      const started = await invoke(routes, RELAY_CONNECT_PATH, relayRequest(RELAY_CONNECT_PATH, {}))
      const flow = (started.body as RelayConnectResponse).connection
      const parameters = new URLSearchParams(new URL(flow.url!).hash.slice(1))
      const callback = await fetch('http://127.0.0.1:' + parameters.get('port') + '/complete', {
        method: 'POST',
        headers: { origin: 'https://api.1521003.xyz', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ state: parameters.get('state')!, apiKey: 'offline-key' }),
      })
      expect(callback.status).toBe(400)
      expect(await callback.text()).toContain('严格离线模式')
      const state = await invoke(routes, RELAY_CONNECT_STATUS_PATH, relayRequest(RELAY_CONNECT_STATUS_PATH, {}))
      expect(state.body).toEqual({ ok: true, connection: { phase: 'failed', errorCode: 'offline-mode' } })
      expect(onConnectError).toHaveBeenCalledExactlyOnceWith({ code: 'offline-mode' })

      allowedHosts = ['api.1521003.xyz']
      const permitted = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'allowed-key' }))
      expect(permitted.status).toBe(200)
      expect(fetchImpl).toHaveBeenCalledTimes(1)

      strictOfflineMode = false
    } finally { routes.dispose() }
  })

  it('maps a synthetic 204 response under strict offline mode to offline-mode', async () => {
    const settings = fakeSettings()
    const credentials = fakeCredentials()
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }))
    const routes = makeRelayRoutes({
      settings: settings.seam,
      credentials: credentials.seam,
      fetchImpl,
      privacyPolicy: { network: { strictOfflineMode: true, allowedHosts: ['api.1521003.xyz'] } },
    })
    try {
      const result = await invoke(routes, RELAY_CONFIGURE_PATH, relayRequest(RELAY_CONFIGURE_PATH, { apiKey: 'test-key' }))
      expect(result).toEqual({ status: 403, body: { ok: false, code: 'offline-mode' } })
    } finally { routes.dispose() }
  })
})
