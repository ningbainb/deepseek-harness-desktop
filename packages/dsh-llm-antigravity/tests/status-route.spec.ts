import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { defaults, statusPath } from '../src/config.ts'

type WebRoute = Parameters<Context['webServer']['register']>[0]

it('gates reads and refreshes on the registered local owner status route', async () => {
  const routes = new Map<string, WebRoute>()
  const ctx = {
    effect: (install: () => unknown) => install(),
    on() {},
    llm: { registerAdapter() {}, registerConfigurableProviders() {} },
    settings: { configure() {} },
    webServer: { register: (route: WebRoute) => routes.set(route.path, route) },
  }
  apply(ctx as unknown as Context, { ...defaults, enabled: false })
  const route = routes.get(statusPath)!
  expect(route.kind).toBe('exact')

  async function send(method: string, principal: string | undefined, headers: Record<string, string>, address = '127.0.0.1') {
    let status = 0
    let body = ''
    const request = { method, headers, socket: { remoteAddress: address } } as IncomingMessage
    const response = {
      writeHead(code: number) { status = code; return this },
      end(text = '') { body = text },
    } as unknown as ServerResponse
    const peer = principal === undefined ? undefined : { principal: { kind: principal } }
    await route.handler(request, response, peer as Parameters<WebRoute['handler']>[2])
    return { status, body }
  }
  const headers = { 'x-dsh-antigravity': '1' }
  for (const method of ['GET', 'POST']) {
    for (const principal of [undefined, 'guest']) expect((await send(method, principal, headers)).status).toBe(403)
    expect((await send(method, 'owner', {})).status).toBe(403)
    expect((await send(method, 'owner', { ...headers, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await send(method, 'owner', headers, '192.0.2.9')).status).toBe(403)
    const result = await send(method, 'owner', headers)
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toMatchObject({ state: 'disabled', models: [] })
  }
  expect((await send('DELETE', 'owner', headers)).status).toBe(405)
})
