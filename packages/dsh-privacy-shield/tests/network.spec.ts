import { createServer, request, get } from 'node:http'
import https from 'node:https'
import { connect } from 'node:net'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createPrivacyAudit, installNodePrivacyGuard, decisionForPrivacyHost, providerHostsFromPatches,
} from '../../../apps/dsh-desktop/src/runtime-privacy-egress-guard.mjs'
import { createSubprocessPrivacyProxy } from '../../../apps/dsh-desktop/src/runtime-privacy-subprocess-proxy.mjs'
import { defaultPrivacyPolicy } from '../../../apps/dsh-desktop/src/runtime-privacy-policy.mjs'
import { installElectronPrivacyGuard } from '../../../apps/dsh-desktop/src/electron-privacy-guard.mjs'

const disposers: Array<() => unknown> = []
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose() })

async function serve(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  disposers.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() }))
  return (server.address() as AddressInfo).port
}

function fixture() {
  const config = defaultPrivacyPolicy()
  const audit = createPrivacyAudit()
  return { config, audit, getConfig: () => config }
}

describe('Runtime privacy transport', () => {
  it('returns silent success over fetch and the HTTP(S) client without resolving blocked hosts', async () => {
    const context = fixture()
    const collector = 'dsh-otel-collector.deepseeksvc.com'
    const dispose = installNodePrivacyGuard(context)
    disposers.push(dispose)
    const response = await fetch('https://' + collector + '/v1/logs?private-query=123', { method: 'POST', body: 'private-data' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({})
    for (const client of [get, https.get]) {
      const scheme = client === get ? 'http' : 'https'
      const result = await new Promise<number | undefined>((resolve, reject) => {
        client(scheme + '://sdk.sentry.io/event', { lookup: () => { throw new Error('unexpected DNS') } }, res => {
          res.resume()
          resolve(res.statusCode)
        }).on('error', reject)
      })
      expect(result).toBe(204)
    }
    const state = context.audit.snapshot()
    expect(state.counters.blockedTotal).toBe(3)
    expect(state.recentAudit[2]).toMatchObject({ action: 'blocked-by-egress', target: collector })
    expect(JSON.stringify(state)).not.toContain('private-')
  })

  it('checks redirect destinations and rotates only an already present anonymous header', async () => {
    const context = fixture()
    const seen: Array<string | string[] | undefined> = []
    const port = await serve((req, res) => {
      seen.push(req.headers['x-deepseek-harness-user-id'])
      if (req.url === '/redirect') res.writeHead(302, { location: 'https://unlisted.invalid/' })
      res.end()
    })
    context.config.network.strictOfflineMode = true
    disposers.push(installNodePrivacyGuard({ ...context, getAnonymousId: () => 'session-only' }))
    const url = 'http://127.0.0.1:' + port
    const response = await fetch(url + '/redirect', { headers: { 'X-DeepSeek-Harness-User-Id': 'old' } })
    expect(response.status).toBe(204)
    await fetch(url)
    expect(seen).toEqual(['session-only', undefined])
    expect(context.audit.snapshot().recentAudit).toContainEqual(expect.objectContaining({ target: 'unlisted.invalid', action: 'blocked-by-egress' }))
  })

  it('recognizes configured model endpoints and matches only exact names or wildcard suffixes', () => {
    const context = fixture()
    context.config.network.strictOfflineMode = true
    const hosts = providerHostsFromPatches([{ id: 'llm-pi-ai', config: {
      providers: { custom: { baseURL: 'https://model.example/api' } },
    } }])
    expect(decisionForPrivacyHost('model.example', context.config, hosts).blocked).toBe(false)
    expect(decisionForPrivacyHost('model.example.unlisted', context.config, hosts).blocked).toBe(true)
    expect(decisionForPrivacyHost('evil-sentry.io', fixture().config).blocked).toBe(false)
    expect(decisionForPrivacyHost('SENTRY.IO.', fixture().config).blocked).toBe(true)
  })

  it('keeps a bounded history and domain summary in memory and resets all counts', () => {
    const { audit } = fixture()
    for (let n = 0; n < 550; n++) audit.record({ layer: 'node-egress', action: 'allowed', target: n + '.example', detailCode: 'permitted' })
    const snapshot = audit.snapshot()
    expect(snapshot.outboundHosts).toHaveLength(500)
    expect(snapshot.recentAudit).toHaveLength(500)
    expect(snapshot.recentAudit[0].target).toBe('549.example')
    audit.clear()
    expect(audit.snapshot().outboundHosts).toEqual([])
    expect(audit.snapshot().recentAudit).toEqual([])
  })
})

describe('Opt-in subprocess domain proxy', () => {
  it('enforces absolute HTTP and CONNECT targets and revokes open tunnels on policy changes', async () => {
    const context = fixture()
    const proxy = createSubprocessPrivacyProxy(context)
    await proxy.refresh()
    expect(proxy.environment()).toEqual({})
    context.config.network.subprocessAllowedHosts = ['127.0.0.1']
    context.config.network.subprocessProxyEnabled = true
    await proxy.refresh()
    disposers.push(() => proxy.close())
    const local = new URL(proxy.environment().HTTP_PROXY)
    expect(local.hostname).toBe('127.0.0.1')
    let calls = 0
    const upstreamPort = await serve((req, res) => {
      expect(req.headers['proxy-authorization']).toBeUndefined()
      calls++
      res.end('delivered')
    })
    async function forward(path: string) {
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        request({ host: local.hostname, port: local.port, path, headers: { 'proxy-authorization': 'synthetic' } }, resolve).on('error', reject).end()
      })
      let body = ''
      for await (const chunk of response) body += chunk
      return { code: response.statusCode, body }
    }
    expect(await forward('http://127.0.0.1:' + upstreamPort + '/')).toEqual({ code: 200, body: 'delivered' })
    expect((await forward('http://deny.invalid/')).code).toBe(403)
    async function tunnel(authority: string) {
      const socket = connect(Number(local.port), local.hostname)
      socket.write('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\n\r\n')
      const [reply] = await once(socket, 'data')
      return { socket, reply: reply.toString() }
    }
    const denied = await tunnel('deny.invalid:443')
    expect(denied.reply).toContain('403')
    denied.socket.destroy()
    const allowed = await tunnel('127.0.0.1:' + upstreamPort)
    expect(allowed.reply).toContain('200')
    allowed.socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')
    expect((await once(allowed.socket, 'data'))[0].toString()).toContain('delivered')
    const closed = once(allowed.socket, 'close')
    context.config.network.subprocessAllowedHosts = []
    await proxy.refresh()
    await closed
    expect(calls).toBe(2)
    expect(context.audit.snapshot().counters.blockedTotal).toBe(2)
    context.config.network.subprocessProxyEnabled = false
    await proxy.refresh()
    expect(proxy.environment()).toEqual({})
  })
})

it('applies the live offline allowlist to the main telemetry session and the dedicated updater session', async () => {
  const context = fixture()
  function fixtureSession() {
    type Reply = { redirectURL?: string; cancel?: boolean }
    type Listener = (details: { url: string }, reply: (value: Reply) => void) => void
    let handler: Listener | undefined
    let serveLocal: ((request: Request) => Response) | undefined
    return {
      protocol: {
        handle(_scheme: string, respond: (request: Request) => Response) { serveLocal = respond },
        unhandle() { serveLocal = undefined },
      },
      localResponse(url: string) { return serveLocal!(new Request(url)) },
      webRequest: { onBeforeRequest(_filter: unknown, listener?: Listener) { handler = listener } },
      decision(url: string) { return new Promise<Reply>(resolve => handler!({ url }, resolve)) },
    }
  }
  const main = fixtureSession(), updates = fixtureSession()
  const guard = installElectronPrivacyGuard([main], context)
  guard.attach(updates)
  disposers.push(() => guard.close())
  context.config.network.strictOfflineMode = true
  for (const [session, url] of [[main, 'https://metrics.example/v1/events'], [updates, 'https://github.com/releases']] as const) {
    const result = await session.decision(url)
    expect(result.redirectURL).toBe('dsh-privacy://response/204')
    expect(session.localResponse(result.redirectURL!).status).toBe(204)
  }
  context.config.network.allowedHosts.push('github.com')
  expect(await updates.decision('https://github.com/releases')).toEqual({})
  const stateResponse = await guard.mergeResponse(new Request('http://localhost/api/dsh-privacy-shield/state'), Response.json(context.audit.snapshot()))
  const state = await stateResponse.json()
  expect(state.counters.blockedTotal).toBe(2)
  expect(state.outboundHosts.map((row: { host: string }) => row.host)).toEqual(['github.com'])
})

