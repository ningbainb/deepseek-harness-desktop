import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  ROUTE_PREFIX,
  SECRET_MASK,
  SETTINGS_FILE,
  apply,
  defaultSettings,
  signWebhookPayload,
} from '../src/index.ts'
import type { ApprovalOutcome, WebRouteRequestLike, WebRouteResponseLike, WebRouteSpec } from '../src/core/host-types.ts'

async function dispatchRoute(
  handler: WebRouteSpec['handler'],
  options: {
    method?: string
    url: string
    headers?: Record<string, string>
    remoteAddress?: string
    peerKind?: string
    body?: string
  },
): Promise<{ status: number; body: string; json: () => Record<string, unknown> }> {
  let status = 500
  let body = ''
  const req: WebRouteRequestLike = {
    method: options.method ?? 'GET',
    url: options.url,
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (options.body) yield options.body
    },
  }
  const res: WebRouteResponseLike = {
    writeHead: (code) => { status = code },
    end: (chunk = '') => { body = chunk },
  }
  await handler(req, res, { principal: { kind: options.peerKind ?? 'owner' } })
  return {
    status,
    body,
    json: () => JSON.parse(body) as Record<string, unknown>,
  }
}

describe('dsh-im-hub HTTP routes and end-to-end dispatch', () => {
  it('keeps the active channel settings and original file when reloading or updating a damaged document', async () => {
    const home = await mkdtemp(join(tmpdir(), 'im-hub-reload-'))
    let handler!: WebRouteSpec['handler']
    const ctx = {
      effect: (cb: () => unknown) => cb(),
      on: () => () => {},
      get: (name: string) => name === 'webServer'
        ? { register: (spec: WebRouteSpec) => { handler = spec.handler } }
        : undefined,
    } as unknown as Context
    const initial = defaultSettings()
    initial.enabled = true
    initial.channels.webhook.enabled = true
    initial.channels.webhook.signingSecret = 'active-secret'
    const hub = apply(ctx, { home, initialSettings: initial })
    const request = { url: `${ROUTE_PREFIX}/settings`, headers: { 'x-dsh-im-hub': '1' } }
    const path = join(home, SETTINGS_FILE)
    const corrupt = 'private-secret-from-disk!'
    try {
      await writeFile(path, JSON.stringify({ ...initial, enabled: false }))
      const read = await dispatchRoute(handler, request)
      expect(read.status).toBe(200)
      expect(read.json()).toMatchObject({ settings: { enabled: false } })
      expect(read.body).not.toContain(initial.channels.webhook.signingSecret)
      expect(hub.getSettings()).toEqual(initial)
      expect(hub.getStateSnapshot().channels.webhook.state).toBe('webhook-ready')

      await writeFile(path, corrupt)
      for (const method of ['GET', 'POST']) {
        const response = await dispatchRoute(handler, { ...request, method, body: '{}' })
        expect(response.status).toBe(500)
        expect(response.body).not.toContain('private-secret')
        expect(hub.getSettings()).toEqual(initial)
        expect(hub.getStateSnapshot().channels.webhook.state).toBe('webhook-ready')
        expect(await readFile(path, 'utf8')).toBe(corrupt)
      }
      await writeFile(path, JSON.stringify(initial))
      const saved = await dispatchRoute(handler, { ...request, method: 'POST', body: '{"busyMode":"steer"}' })
      expect(saved.status).toBe(200)
      expect(hub.getSettings()).toEqual({ ...initial, busyMode: 'steer' })
      expect(saved.body).not.toContain(initial.channels.webhook.signingSecret)
    } finally {
      await hub.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('enforces desktop loopback owner auth on admin routes and allows signed external webhooks', async () => {
    const home = await mkdtemp(join(await realpath(tmpdir()), 'im-hub-routes-'))
    const outboundCalls: Array<{ url: string; body: string }> = []
    let registeredRoute: WebRouteSpec | undefined
    const registeredRoutes: WebRouteSpec[] = []
    let scopeSource = 'desktop'
    let workbench: unknown

    const fakeCtx = {
      effect: (cb: () => () => void) => { cb() },
      on: () => () => {},
      get: (name: string) => {
        if (name === 'agentWorkbench') return workbench
        if (name === 'webServer') {
          return {
            register: (spec: WebRouteSpec) => {
              registeredRoutes.push(spec)
              registeredRoute = spec
              return () => {}
            },
          }
        }
        if (name === 'userScope') {
          return {
            desktopScope: () => ({ principalId: 'owner-1' }),
            currentScope: () => ({ source: scopeSource, principalId: 'owner-1' }),
            canAccess: () => ({ allowed: true }),
            run: (_scope: object, callback: () => unknown) => callback(),
          }
        }
        if (name === 'workspaceRegistry') return { list: () => [{ id: 'workspace-1', path: home }] }
        return undefined
      },
    } as unknown as Context

    const nowMs = 1_700_000_000_000
    const initial = defaultSettings()
    initial.enabled = true
    initial.channels.webhook.enabled = true
    initial.channels.webhook.signingSecret = 'secret-xyz'
    initial.channels.webhook.outboundUrl = 'https://callback.example/im'
    initial.channels.webhook.access.allowUsers = ['u-allow']

    try {
      const hub = apply(fakeCtx, {
        home,
        initialSettings: initial,
        nowMs: () => nowMs,
        turnRunner: async (msg) => `Echo: ${msg.text}`,
        fetchImpl: async (url, init) => {
          outboundCalls.push({ url: String(url), body: String(init?.body ?? '') })
          return new Response('ok', { status: 200 })
        },
      })

      expect(registeredRoute).toBeDefined()
      expect(registeredRoutes.find((r) => r.path === `${ROUTE_PREFIX}/webhook/wecom`)?.auth).toBe('anonymous')
      expect(registeredRoutes.find((r) => r.path === `${ROUTE_PREFIX}/webhook/generic`)?.auth).toBe('anonymous')
      expect(registeredRoutes.find((r) => r.path === ROUTE_PREFIX)?.auth).toBe('required')
      const handler = registeredRoute!.handler

      // Rejects missing custom header / cross-site / remote scope
      expect((await dispatchRoute(handler, { url: `${ROUTE_PREFIX}/state`, headers: {} })).status).toBe(403)
      expect((await dispatchRoute(handler, {
        url: `${ROUTE_PREFIX}/state`,
        headers: { 'x-dsh-im-hub': '1', 'sec-fetch-site': 'cross-site' },
      })).status).toBe(403)
      scopeSource = 'remote'
      expect((await dispatchRoute(handler, {
        url: `${ROUTE_PREFIX}/state`,
        headers: { 'x-dsh-im-hub': '1' },
      })).status).toBe(403)
      scopeSource = 'desktop'

      // Desktop owner reads redacted state
      const stateRes = await dispatchRoute(handler, {
        url: `${ROUTE_PREFIX}/state`,
        headers: { 'x-dsh-im-hub': '1' },
      })
      expect(stateRes.status).toBe(200)
      const stateJson = stateRes.json()
      expect((stateJson.settings as typeof initial).channels.webhook.signingSecret).toBe(SECRET_MASK)

      const agent = { id: 'agent', followup: vi.fn(), whenIdle: vi.fn() }
      const conversationKey = 'webhook:conv-ext'
      vi.spyOn(hub.harnessBridge, 'getBindingByAgentId').mockReturnValue({
        agent, agentId: agent.id, conversationKey, sessionId: 'session', workspacePath: home, lastActivity: nowMs,
      })
      const startApproval = () => hub.approvalBridge.handleRequest({ agent, toolName: 'test' }, () => new Promise(() => {}))
      const submit = (id: string) => dispatchRoute(handler, {
        method: 'POST', url: `${ROUTE_PREFIX}/approvals/decision`,
        headers: { 'x-dsh-im-hub': '1' }, body: JSON.stringify({ id, decision: 'rejected' }),
      })
      const standalone = startApproval()
      const [first] = hub.approvalBridge.pendingForConversation(conversationKey)
      const submitted = await submit(first.id)
      expect(submitted.status).toBe(202)
      expect(submitted.json()).toEqual({ accepted: false, status: 'submitted' })
      expect(await standalone).toBe('rejected')
      const repeated = await submit(first.id)
      expect(repeated.status).toBe(409)
      expect(repeated.json()).toEqual({ accepted: false, status: 'unavailable' })

      let observe!: (outcome: ApprovalOutcome) => void
      workbench = { approvals: {
        observe(_req: object, listener: typeof observe) { observe = listener; return () => {} },
        claim(_req: object, decision: ApprovalOutcome) { observe(decision); return true },
        confirm: async () => true,
      } }
      const withHost = startApproval()
      const [second] = hub.approvalBridge.pendingForConversation(conversationKey)
      const confirmed = await submit(second.id)
      expect(confirmed.status).toBe(200)
      expect(confirmed.json()).toEqual({ accepted: true, status: 'confirmed' })
      expect(await withHost).toBe('rejected')

      const lostClaim = vi.fn(() => { throw new Error('Host acknowledgement lost') })
      workbench = { approvals: { observe: () => () => {}, claim: lostClaim } }
      const uncertain = startApproval()
      const [third] = hub.approvalBridge.pendingForConversation(conversationKey)
      const unconfirmed = await submit(third.id)
      expect(unconfirmed.status).toBe(202)
      expect(unconfirmed.json()).toEqual({ accepted: false, status: 'unconfirmed' })
      expect((await submit(third.id)).json()).toEqual(unconfirmed.json())
      expect(lostClaim).toHaveBeenCalledTimes(1)
      hub.approvalBridge.cancelConversation(conversationKey)
      expect(await uncertain).toBe('cancelled')

      // Test channel via admin endpoint
      const testRes = await dispatchRoute(handler, {
        method: 'POST',
        url: `${ROUTE_PREFIX}/channel/test`,
        headers: { 'x-dsh-im-hub': '1' },
        body: JSON.stringify({ channel: 'webhook' }),
      })
      expect(testRes.status).toBe(200)
      expect(testRes.json().ok).toBe(true)

      // Signed external webhook from non-loopback IP drives turnRunner and sends reply!
      const ts = String(Math.floor(nowMs / 1000))
      const rawBody = JSON.stringify({
        messageId: 'm-100',
        conversationId: 'conv-ext',
        senderId: 'u-allow',
        text: 'hello hub',
      })
      const webhookRes = await dispatchRoute(handler, {
        method: 'POST',
        url: `${ROUTE_PREFIX}/webhook/generic`,
        remoteAddress: '203.0.113.50',
        headers: {
          'x-im-hub-timestamp': ts,
          'x-im-hub-signature': signWebhookPayload('secret-xyz', ts, rawBody),
        },
        body: rawBody,
      })
      expect(webhookRes.status).toBe(202)
      await vi.waitFor(() => {
        expect(outboundCalls.some((c) => c.body.includes('Echo: hello hub'))).toBe(true)
      })

      await hub.dispose()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
