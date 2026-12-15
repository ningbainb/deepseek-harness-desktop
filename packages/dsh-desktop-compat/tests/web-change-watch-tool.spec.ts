import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, symbols } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRegistry, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { registerWebChangeWatcher, WEB_CHANGE_WATCH_TOOL } from '../src/web-change-watch-tool.ts'

const roots: string[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it.each(['service', 'explicit'])('mounts the %s Host scheduler, binds consent to an eligible owner, and tears down the tick', async (wiring) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-change-watch-tool-'))
  roots.push(root)
  vi.stubEnv('DSH_HOME', root)
  vi.stubEnv('DSH_PROFILE', 'test-wave4')
  const desktopScope = { principalId: 'alice', source: 'desktop' }
  const currentScope = vi.fn(() => desktopScope)
  const fetch = vi.fn(async (url: string) => ({ url, html: '<main>synthetic response</main>' }))
  const request = vi.fn(async (): Promise<string> => 'allowed-once')
  let tick: (() => void) | undefined
  const unsubscribe = vi.fn(() => { tick = undefined })
  const services = {
    userScope: {
      availabilityState: () => 'ready', localPrincipal: () => ({ id: 'alice' }), currentScope,
      desktopScope: () => desktopScope, canAccess: () => ({ allowed: true }),
    },
    publicWebWatchFetch: { fetch },
    taskBoardHostTicks: { subscribe: (callback: () => void) => { tick = callback; return unsubscribe } },
    approval: { request },
  }
  const runtime = new Context()
  const traceable = <T extends object>(service: T) => ({ ...service, [symbols.tracker]: { property: 'ctx' } })
  for (const [key, service] of Object.entries(services)) runtime.provide(key as never, traceable(service))
  let tool!: ToolDefinition
  let source!: Pick<ToolRegistry, 'get' | 'getAll'>
  const agent = { id: 'session', session: { id: 'session' } }
  runtime.provide('agents', { get: () => agent } as never)
  const unregister = vi.fn()
  const ctx = {
    get: (key: keyof typeof services) => runtime.get(key as never, false),
    tools: { include: (registry: typeof source) => { source = registry; tool = source.getAll()[0]!; return unregister } },
  } as unknown as Context
  const dispose = registerWebChangeWatcher(ctx, wiring === 'explicit' ? { fetcher: services.publicWebWatchFetch, ticks: services.taskBoardHostTicks } : undefined)
  disposers.push(dispose)
  expect(tool.name).toBe(WEB_CHANGE_WATCH_TOOL)
  expect(source.get(WEB_CHANGE_WATCH_TOOL, agent)).toBe(tool)
  expect(source.getAll({ ...agent })).toEqual([])
  currentScope.mockReturnValueOnce({ ...desktopScope, source: 'remote' })
  expect(source.getAll(agent)).toEqual([])
  const execution = { agent, callId: 'fixture', signal: new AbortController().signal } as unknown as ToolRunContext
  const url = 'https://status.example.test/current'
  const create = { action: 'create', url }
  currentScope.mockReturnValueOnce({ ...desktopScope, source: 'remote' })
  await expect(tool.execute(create, execution)).rejects.toThrow('authorized Desktop owner session')
  expect(request).not.toHaveBeenCalled()
  request.mockResolvedValueOnce('allowed-always')
  await expect(tool.execute(create, execution)).rejects.toThrow('not approved')
  expect(fetch).not.toHaveBeenCalled()

  request.mockImplementationOnce(async () => {
    runtime.set('approval' as never, traceable({ request }))
    return 'allowed-once'
  })
  await expect(tool.execute(create, execution)).rejects.toThrow('not approved')

  const { rule } = await tool.execute(create, execution) as { rule: { id: string } }
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ toolName: WEB_CHANGE_WATCH_TOOL,
    reason: expect.stringContaining(`Check ${url} every 60 minutes`) }))
  expect(fetch).not.toHaveBeenCalled()
  tick?.()
  await vi.waitFor(async () => {
    await expect(tool.execute({ action: 'list' }, execution)).resolves.toMatchObject({ rules: [{ id: rule.id, baselineReady: true }] })
  })
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.any(AbortSignal))
  expect(await tool.execute({ action: 'history', id: rule.id }, execution)).toMatchObject({ changes: [] })
  request.mockResolvedValueOnce('rejected')
  await expect(tool.execute({ action: 'remove', id: rule.id }, execution)).rejects.toThrow('not approved')
  await expect(tool.execute({ action: 'remove', id: rule.id }, execution)).resolves.toEqual({ removed: true })

  disposers.pop()?.()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(unregister).toHaveBeenCalledOnce()
  expect(tick).toBeUndefined()
})
