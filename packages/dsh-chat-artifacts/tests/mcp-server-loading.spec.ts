import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { mountMcpApps } from '../src/host/mcp-app-servers.ts'

const loads = vi.hoisted(() => ({ client: 0, stdio: 0 }))
vi.mock('@modelcontextprotocol/client', async original => {
  loads.client++
  return original()
})
vi.mock('@modelcontextprotocol/client/stdio', async original => {
  loads.stdio++
  return original()
})

it('loads transports only for configured servers and reconnects on a fresh mount', async () => {
  const stop: (() => void)[] = []
  const tools = new Set<string>()
  const warn = vi.fn()
  const context = {
    logger: { warn }, get: () => undefined,
    inject: (_keys: string[], install: (ctx: unknown) => void) => install(context),
    effect: (install: () => () => void) => { stop.push(install()) },
    webServer: { register: () => () => {} }, systemPrompt: { context: () => () => {} },
    tools: { getAll: () => [...tools].map(name => ({ name })), register(tool: { name: string }) {
      tools.add(tool.name)
      return () => tools.delete(tool.name)
    } },
  }
  const mount = (servers: unknown) => mountMcpApps(context as unknown as Context, servers)
  const dispose = () => { for (const fn of stop.splice(0).reverse()) fn() }
  try {
    mount({})
    mount({ broken: { transport: 'invalid' } })
    expect(loads).toEqual({ client: 0, stdio: 0 })
    dispose()

    tools.add('mcp__occupied__existing')
    mount({ occupied: { transport: 'streamable-http', url: 'http://untrusted.invalid' } })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not connect'), 'occupied'))
    expect(loads).toEqual({ client: 0, stdio: 0 })
    dispose()
    expect([...tools]).toEqual(['mcp__occupied__existing'])
    tools.delete('mcp__occupied__existing')

    mount({ reader: { transport: 'streamable-http', url: 'http://untrusted.invalid' } })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not connect'), 'reader'))
    expect(loads).toEqual({ client: 1, stdio: 0 })
    expect(tools.size).toBe(0)
    dispose()

    const fixture = fileURLToPath(new URL('../../../apps/dsh-desktop/test/fixtures/mcp-app-counter.mjs', import.meta.url))
    mount({ reader: { transport: 'stdio', command: process.execPath, args: [fixture] } })
    await vi.waitFor(() => expect(tools.has('mcp__reader__show_counter')).toBe(true), { timeout: 5000 })
    expect(loads).toEqual({ client: 1, stdio: 1 })
  } finally { dispose() }
  expect(tools.size).toBe(0)
})
