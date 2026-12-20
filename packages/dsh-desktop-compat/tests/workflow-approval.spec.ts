import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import * as transport from '../src/web-change-watch-transport.ts'
import {
  PILOT_WORKFLOWS_PATH, PILOT_WORKFLOWS_APPROVE_PATH, PILOT_WORKFLOWS_SYNC_PATH, registerPilotWorkflowRuntime,
  type PilotWorkflowSpec, type WorkflowTriggerCoordinator,
} from '../src/workflow-triggers.ts'

const workflow: PilotWorkflowSpec = {
  id: 'task:review', title: 'Review', prompt: 'Review build',
  trigger: { kind: 'task-state', sourceTaskId: 'build', onTaskState: 'done' },
  approval: { mode: 'before-run' }, enabled: true, budget: { maxRequests: 1 },
  recovery: { maxRetries: 0, backoffSeconds: 1, onFailure: 'pause' },
  runsCount: 0, consecutiveFailures: 0,
}

function setup(initial?: PilotWorkflowSpec[]) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-approval-'))
  const file = join(home, 'pilot-workflows.json')
  if (initial) writeFileSync(file, JSON.stringify(initial))
  vi.stubEnv('DSH_HOME', home)
  const ctx = new Context()
  type Route = { path: string; handler: (request: unknown, response: unknown, peer?: unknown) => unknown }
  const routes = new Map<string, Route>()
  const followup = vi.fn()
  const handle = { agent: { followup, whenIdle: async () => {} }, dispose: vi.fn(async () => {}) }
  const create = vi.fn(async () => handle)
  ctx.provide('tools' as never, { register: () => () => {} } as never)
  ctx.provide('workspaceRegistry' as never, { list: () => [{ path: home }] } as never)
  ctx.provide('webServer' as never, { register(route: Route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } as never)
  ctx.provide('agents' as never, { create } as never)
  ctx.provide('agentDefaultModel' as never, { currentSelection: () => ({ provider: 'fake', model: 'fake' }) } as never)
  const dispose = registerPilotWorkflowRuntime(ctx)
  const coordinator = ctx.get('workflowTriggerCoordinator' as never, false) as WorkflowTriggerCoordinator
  coordinator.register(workflow)
  const request = async (body?: object, path = body ? PILOT_WORKFLOWS_APPROVE_PATH : PILOT_WORKFLOWS_PATH) => {
    const route = routes.get(path)!
    const response = { writeHead: vi.fn(), end: vi.fn() }
    await route.handler({
      method: body ? 'POST' : 'GET',
      headers: { host: '127.0.0.1:1234', ...(body ? { 'content-type': 'application/json' } : {}) },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield JSON.stringify(body) },
    }, response, { principal: { kind: 'owner' } })
    return { status: response.writeHead.mock.calls[0][0], json: JSON.parse(response.end.mock.calls[0][0]) }
  }
  const pending = async () => (await request()).json.pendingApprovals as { approvalId: string }[]
  const trigger = async () => {
    coordinator.dispatchEvent({ kind: 'task-state', taskId: 'build', taskState: 'done', at: 1 })
    const [item] = await pending()
    expect(item.approvalId).toEqual(expect.any(String))
    return item.approvalId
  }
  const decide = async (approvalId?: string, decision = 'approve') =>
    (await request({ workflowId: workflow.id, approvalId, decision })).status
  return {
    trigger, decide, pending, coordinator, create, handle, home, file,
    sync: (body: object) => request(body, PILOT_WORKFLOWS_SYNC_PATH),
    states: async () => Object.fromEntries((await request()).json.workflows.map(
      (item: PilotWorkflowSpec & { monitorState?: string }) => [item.id, item.monitorState])),
    close() { dispose(); rmSync(home, { force: true, recursive: true }) },
  }
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('consumes only the displayed trigger once, even for identical timestamps and concurrent decisions', async () => {
  const runtime = setup()
  try {
    const { decide, trigger, pending, create, handle } = runtime
    const first = await trigger()
    const second = await trigger()
    expect(second).not.toBe(first)
    expect(await decide(first)).toBe(409)
    expect(await decide(first, 'deny')).toBe(409)
    expect(await decide()).toBe(409)
    expect(await decide(second, 'invalid')).toBe(400)
    expect(await pending()).toMatchObject([{ approvalId: second }])
    expect(await decide(second, 'deny')).toBe(200)
    expect(await decide(second)).toBe(404)
    expect(create).not.toHaveBeenCalled()
    const third = await trigger()
    expect((await Promise.all([decide(third), decide(third)])).sort()).toEqual([200, 404])
    expect(create).toHaveBeenCalledTimes(1)
    expect(handle.agent.followup).toHaveBeenCalledTimes(1)
    expect(await pending()).toEqual([])
  } finally { runtime.close() }
})

it('revokes pending and admitted approvals when a rule is changed or deleted before delivery', async () => {
  const runtime = setup()
  try {
    const { decide, trigger, pending, coordinator, create, handle } = runtime
    const first = await trigger()
    coordinator.register({ ...workflow, prompt: 'Changed' })
    expect(await pending()).toEqual([])
    expect(await decide(first)).toBe(404)
    let release!: () => void
    create.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(handle) }))
    expect(await decide(await trigger())).toBe(200)
    coordinator.remove(workflow.id)
    coordinator.register(workflow)
    release()
    await vi.waitFor(() => expect(handle.dispose).toHaveBeenCalledOnce())
    expect(handle.agent.followup).not.toHaveBeenCalled()
    expect(coordinator.list()[0].runsCount).toBe(0)
  } finally { runtime.close() }
})

it('reports live monitors without persisting status or starting extra checks on GET', async () => {
  let finish!: () => void
  const fetch = vi.fn(async (url: string) => {
    if (url.includes('/failed')) throw new Error('offline')
    await new Promise<void>(resolve => { finish = resolve })
    return { html: '<main>First check</main>', url }
  })
  vi.spyOn(transport, 'createWebChangeTransport').mockReturnValue({ fetch })
  const runtime = setup()
  try {
    const { home, coordinator, states, file } = runtime
    mkdirSync(join(home, 'inbox'))
    coordinator.register({ ...workflow, id: 'folder', trigger: { kind: 'folder-change', folderPath: 'inbox' } })
    coordinator.register({ ...workflow, id: 'missing', trigger: { kind: 'folder-change', folderPath: 'missing' } })
    coordinator.register({ ...workflow, id: 'clock', trigger: { kind: 'cron', cron: '0 9 * * *' } })
    coordinator.register({ ...workflow, id: 'off', enabled: false })
    coordinator.register({ ...workflow, id: 'page', trigger: { kind: 'web-change', url: 'https://example.com/check' } })
    coordinator.register({ ...workflow, id: 'failed', trigger: { kind: 'web-change', url: 'https://example.com/failed' } })
    await Promise.resolve()
    expect(await states()).toEqual({
      'task:review': 'listening', folder: 'watching', missing: 'unavailable', clock: 'board',
      off: 'paused', page: 'checking', failed: 'unavailable',
    })
    finish()
    await vi.waitFor(async () => expect((await states()).page).toBe('watching'))
    expect(fetch).toHaveBeenCalledTimes(2)
    const edited: PilotWorkflowSpec = { ...workflow, id: 'page', trigger: { kind: 'web-change', url: 'https://example.com/check#section' } }
    coordinator.register(edited)
    coordinator.register(edited)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect((await states()).page).toBe('checking')
    finish()
    expect(readFileSync(file, 'utf8')).not.toContain('monitorState')
  } finally { runtime.close() }
})

it('declines a 65th registration without truncating the store or cancelling approval on a retry', async () => {
  const runtime = setup([workflow, ...Array.from({ length: 63 }, (_, i) => ({ ...workflow, id: 'wf-' + i, enabled: false }))])
  try {
    const { trigger, pending, sync, file, coordinator } = runtime
    const approvalId = await trigger()
    const input = { id: workflow.id, title: workflow.title, prompt: workflow.prompt, workflow }
    expect(await sync(input)).toEqual({ status: 200, json: { ok: true, synced: true, id: workflow.id } })
    expect(await pending()).toMatchObject([{ approvalId }])
    const before = readFileSync(file, 'utf8')
    expect(await sync({ ...input, id: 'task:extra' })).toEqual({ status: 409, json: { ok: false, error: 'workflow-limit' } })
    expect(coordinator.list()).toHaveLength(64)
    expect(readFileSync(file, 'utf8')).toBe(before)
  } finally { runtime.close() }
})

it('does not arm failed writes and immediately revokes paused or removed rules before a durable retry', async () => {
  const runtime = setup()
  try {
    const { trigger, pending, sync, file, states, home } = runtime
    await trigger()
    renameSync(file, file + '.original')
    mkdirSync(file)
    const failure = { status: 500, json: { ok: false, error: 'workflow-save-failed' } }
    expect(await sync({ id: 'new', workflow })).toEqual(failure)
    expect(await states()).toEqual({ 'task:review': 'listening' })
    expect(await sync({ id: workflow.id, workflow, enabled: false })).toEqual(failure)
    expect(await states()).toEqual({ 'task:review': 'paused' })
    expect(await pending()).toEqual([])
    const remove = { id: workflow.id, remove: true }
    expect(await sync(remove)).toEqual(failure)
    expect(await states()).toEqual({})
    expect(await sync(remove)).toEqual(failure)
    expect(readdirSync(home).some(name => name.endsWith('.tmp'))).toBe(false)
    rmdirSync(file)
    renameSync(file + '.original', file)
    expect(await sync(remove)).toEqual({ status: 200, json: { ok: true, removed: false } })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  } finally { runtime.close() }
})
