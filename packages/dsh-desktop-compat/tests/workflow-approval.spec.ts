import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import {
  PILOT_WORKFLOWS_PATH, PILOT_WORKFLOWS_APPROVE_PATH, registerPilotWorkflowRuntime,
  type PilotWorkflowSpec, type WorkflowTriggerCoordinator,
} from '../src/workflow-triggers.ts'

const workflow: PilotWorkflowSpec = {
  id: 'task:review', title: 'Review', prompt: 'Review build',
  trigger: { kind: 'task-state', sourceTaskId: 'build', onTaskState: 'done' },
  approval: { mode: 'before-run' }, enabled: true, budget: { maxRequests: 1 },
  recovery: { maxRetries: 0, backoffSeconds: 1, onFailure: 'pause' },
  runsCount: 0, consecutiveFailures: 0,
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-approval-'))
  vi.stubEnv('DSH_HOME', home)
  const ctx = new Context()
  type Route = { path: string; handler: (request: unknown, response: unknown) => unknown }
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
  const request = async (body?: object) => {
    const route = routes.get(body ? PILOT_WORKFLOWS_APPROVE_PATH : PILOT_WORKFLOWS_PATH)!
    const response = { writeHead: vi.fn(), end: vi.fn() }
    await route.handler({
      method: body ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield JSON.stringify(body) },
    }, response)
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
    trigger, decide, pending, coordinator, create, handle,
    close() { dispose(); rmSync(home, { force: true, recursive: true }) },
  }
}

afterEach(() => vi.unstubAllEnvs())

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
