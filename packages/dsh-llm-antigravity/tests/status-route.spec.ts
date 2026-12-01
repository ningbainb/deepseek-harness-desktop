import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import { defaults, statusPath, type Settings } from '../src/config.ts'

type WebRoute = Parameters<Context['webServer']['register']>[0]

function installStatusRoute(settings: Settings, get?: (service: string) => unknown) {
  const routes = new Map<string, WebRoute>()
  const ctx = {
    get,
    effect: (install: () => unknown) => install(),
    emit() {},
    on() {},
    llm: { registerAdapter() {}, registerConfigurableProviders() {} },
    settings: { configure() {} },
    webServer: { register: (route: WebRoute) => routes.set(route.path, route) },
  }
  apply(ctx as unknown as Context, settings)
  const route = routes.get(statusPath)!
  expect(route.kind).toBe('exact')

  return async (method: string, principal: string | undefined, headers: Record<string, string>, address = '127.0.0.1') => {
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
}

it('gates reads and refreshes on the registered local owner status route', async () => {
  const send = installStatusRoute(defaults)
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

it('consults the desktop child environment policy before the installed route probes the CLI', async () => {
  const childEnvironment = vi.fn(() => { throw new Error('test prevents launching an unmocked executable') })
  const get = vi.fn(() => ({ childEnvironment }))
  const send = installStatusRoute({ ...defaults, enabled: true, cliPath: process.execPath }, get)
  const result = await send('POST', 'owner', { 'x-dsh-antigravity': '1' })
  expect(result.status).toBe(200)
  expect(JSON.parse(result.body)).toMatchObject({ state: 'error', authMode: 'oauth-personal', harnessLlmAllowed: false })
  expect(get).toHaveBeenCalledWith('desktopPrivacyShield')
  expect(childEnvironment).toHaveBeenCalledExactlyOnceWith({})
})
