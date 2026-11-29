/**
 * The /m data channel: every allowlisted unary method must answer with the
 * transport envelope the phone's callUnary requires
 * ({ type: 'server-response', rpcId, result }) — regressions here surface as
 * a dead "加载中…" mobile surface.
 */
import { createServer, request as httpRequest } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { makeMobileApiRoutes } from '../src/mobile-api.ts'
import type { MobileApiProxy } from '../src/mobile-contract.ts'

interface TestServer {
  port: number
  close: () => Promise<void>
}

const cookieName = 'dsh_pair'

/** A pairing service stub that recognizes every cookie value. */
const service = {
  config: { cookieName },
  hasDevice: () => true,
  principalForDevice: () => 'principal-device-1',
  touchDevice: () => true,
  onDeviceRevoked: () => () => {},
} as never

const userScope = {
  principalForDevice: () => 'principal-device-1',
  touchDevice: () => true,
  canAccess: () => ({ allowed: true, reason: 'allowed' }),
  visibleSessions: () => [{ sessionId: 's-test' }],
  registerSession: async () => {},
  run: (_scope: unknown, callback: () => unknown) => callback(),
} as never

/** The resolved mobile composer preference (tests flip it per case). */
const mobileEnterToSend = () => true

/** An ApiProxy stub answering each method with the internal response shape. */
const apiProxy = {
  workspace: {
    list: async () => ({ rpcId: 'r', result: { ok: true, value: { items: [], archivedSessionIds: [] } } }),
  },
  sessions: {
    list: async () => ({ rpcId: 'r', result: { ok: true, value: { items: [] } } }),
    create: async () => ({ rpcId: 'r', result: { ok: true, value: { sessionId: 's-created' } } }),
    history: async () => ({ rpcId: 'r', result: { ok: true, value: { items: [] } } }),
    search: async () => ({ rpcId: 'r', result: { ok: true, value: { items: [] } } }),
    prompt: async () => ({ rpcId: 'r', result: { ok: true, value: { queued: true } } }),
    models: async () => ({ rpcId: 'r', result: { ok: true, value: { current: { provider: 'fx', model: 'fx-1' } } } }),
    selectModel: async () => ({ rpcId: 'r', result: { ok: true, value: { ok: true } } }),
    rename: async () => ({ rpcId: 'r', result: { ok: true, value: { ok: true } } }),
  },
  events: { mux: () => (async function* () {})() },
} as unknown as MobileApiProxy

async function serve(routes: WebRoute[]): Promise<TestServer> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://x').pathname
    const exact = routes.find(r => r.kind === 'exact' && r.path === pathname)
    const route = exact ?? routes.find(r => r.kind === 'prefix' && pathname.startsWith(r.path))
    if (route === undefined) {
      response.writeHead(404)
      response.end()
      return
    }
    void route.handler(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error === undefined || error === null) resolve()
        else reject(error)
      })
    }),
  }
}

async function call(port: number, method: string, payload: unknown = {}): Promise<{ status: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const body = JSON.stringify({ type: 'client-request', rpcId: 'probe-1', method, payload })
    const req = httpRequest({
      host: '127.0.0.1', port, path: `/m/api/${method}`, method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `${cookieName}=device-1`, 'content-length': Buffer.byteLength(body) },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk) => { chunks.push(chunk as Buffer) })
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('mobile api envelope', () => {
  it('wraps every allowlisted unary method in the server-response envelope', async () => {
    const server = await serve(makeMobileApiRoutes({ service, apiProxy, userScope, mobileEnterToSend }))
    try {
      for (const [method, payload] of [
        ['workspace.list', {}],
        ['session.create', { workspaceId: 'ws-test' }],
        ['session.list', {}],
        ['session.history', { sessionId: 's-test' }],
        ['session.prompt', { sessionId: 's-test', content: 'hello' }],
        ['session.models', { sessionId: 's-test' }],
        ['session.selectModel', { sessionId: 's-test', provider: 'fx', model: 'fx-1' }],
        ['session.rename', { sessionId: 's-test', title: 'hello' }],
      ] as const) {
        const { status, body } = await call(server.port, method, payload)
        expect(status).toBe(200)
        const envelope = JSON.parse(body) as { type?: string; rpcId?: string; result?: { ok?: boolean } }
        expect(envelope.type, method).toBe('server-response')
        expect(envelope.rpcId, method).toBe('probe-1')
        expect(envelope.result?.ok, method).toBe(true)
      }
    } finally {
      await server.close()
    }
  })

  it('returns only the workbench provider result and requires a reviewed device decision', async () => {
    const decisions: string[] = []
    const host = { id: 'local-a', kind: 'local' as const, name: 'local', platform: 'win32', capabilities: [] }
    const server = await serve(makeMobileApiRoutes({ service, apiProxy, userScope, mobileEnterToSend, workbench: () => ({
      snapshot: async () => ({ rows: [], cursor: 'v1', more: false, host }), wait: async () => null,
      detail: () => undefined, decide: (_id, _value, proof) => { decisions.push(proof); return proof === 'reviewed' },
    }) }))
    try {
      const read = JSON.parse((await call(server.port, 'workbench.read')).body)
      expect(read.result.value.host.id).toBe(host.id)
      const act = { requestId: 'occurrence', decision: 'allowed-once' }
      expect(JSON.parse((await call(server.port, 'workbench.decide', act)).body).result.ok).toBe(false)
      expect(JSON.parse((await call(server.port, 'workbench.decide', { ...act, deviceId: 'other', reviewId: 'reviewed' })).body).result.ok).toBe(false)
      expect(decisions).toEqual([])
      expect(JSON.parse((await call(server.port, 'workbench.decide', { ...act, reviewId: 'reviewed' })).body).result.ok).toBe(true)
    } finally { await server.close() }
  })

  it('does not expose unscoped session.search', async () => {
    const server = await serve(makeMobileApiRoutes({ service, apiProxy, userScope, mobileEnterToSend }))
    try {
      const result = await call(server.port, 'session.search', { query: 'secret' })
      expect(result.status).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject({
        type: 'server-response',
        rpcId: 'probe-1',
        result: { ok: false, error: { code: 'forbidden' } },
      })
    } finally {
      await server.close()
    }
  })

  it('answers mobile.preferences locally from the plugin config', async () => {
    let mobileEnterToSend = true
    const server = await serve(makeMobileApiRoutes({
      service,
      apiProxy,
      userScope,
      mobileEnterToSend: () => mobileEnterToSend,
    }))
    try {
      const first = await call(server.port, 'mobile.preferences')
      expect(first.status).toBe(200)
      expect(JSON.parse(first.body)).toEqual({
        type: 'server-response',
        rpcId: 'probe-1',
        result: { ok: true, value: { mobileEnterToSend: true } },
      })

      mobileEnterToSend = false
      const second = await call(server.port, 'mobile.preferences')
      expect(second.status).toBe(200)
      expect(JSON.parse(second.body)).toEqual({
        type: 'server-response',
        rpcId: 'probe-1',
        result: { ok: true, value: { mobileEnterToSend: false } },
      })
    } finally {
      await server.close()
    }
  })

  it('heartbeat keep-alive reuses the single SSE connection (no new socket)', async () => {
    const blockingProxy = {
      ...apiProxy,
      events: { mux: () => (async function* () { while (true) { await new Promise(() => {}) } })() },
    } as unknown as MobileApiProxy
    const routes = makeMobileApiRoutes({ service, apiProxy: blockingProxy, userScope, mobileEnterToSend, eventsHeartbeatMs: 25 })
    let connections = 0
    const server = createServer((request, response) => {
      const pathname = new URL(request.url ?? '/', 'http://x').pathname
      const exact = routes.find(r => r.kind === 'exact' && r.path === pathname)
      const route = exact ?? routes.find(r => r.kind === 'prefix' && pathname.startsWith(r.path))
      if (route === undefined) {
        response.writeHead(404)
        response.end()
        return
      }
      void route.handler(request, response)
    })
    server.on('connection', () => { connections += 1 })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as AddressInfo

    let sseData = ''
    let resolveDone: (() => void) | undefined
    const done = new Promise<void>(resolve => { resolveDone = resolve })
    const req = httpRequest({
      host: '127.0.0.1', port: address.port, path: '/m/api/events.mux', method: 'GET',
      headers: { cookie: 'dsh_pair=device-1' },
    }, (response) => {
      response.on('data', (chunk) => {
        sseData += (chunk as Buffer).toString('utf8')
        // Two keep-alive pings prove the heartbeat is writing to this stream.
        if ((sseData.match(/: ping/g) ?? []).length >= 2) resolveDone?.()
      })
    })
    req.on('error', () => { resolveDone?.() })
    req.end()

    await done
    // The heartbeat wrote two pings onto the SAME open SSE connection; no
    // additional socket was opened for keep-alive (reuse of the single stream).
    expect((sseData.match(/: ping/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect(connections).toBe(1)

    req.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('blocks selecting restricted providers such as antigravity-cli from remote mobile sessions', async () => {
    const server = await serve(makeMobileApiRoutes({ service, apiProxy, userScope, mobileEnterToSend }))
    try {
      const { status, body } = await call(server.port, 'session.selectModel', {
        sessionId: 's-test',
        provider: 'antigravity-cli',
        model: 'gemini-pro',
      })
      expect(status).toBe(200)
      expect(JSON.parse(body)).toMatchObject({
        type: 'server-response',
        rpcId: 'probe-1',
        result: {
          ok: false,
          error: { code: 'forbidden', message: 'provider is not permitted on remote mobile sessions' },
        },
      })
    } finally {
      await server.close()
    }
  })
})
