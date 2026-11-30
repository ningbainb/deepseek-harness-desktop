import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import type { ToolRegistrationSpec } from '../src/core/host-types.ts'
import { sha256Hex } from '../src/host/workspace-path.ts'
import { withWorkspaceWrite } from '../src/host/workspace-writes.ts'
import { FastOpsController } from '../src/host/tool-registry.ts'

const original = 'oldCall(1)\n'
const name = 'sample.ts'
const revision = sha256Hex(original)
const tools = [
  { name: 'fast_edit_batch', args: { path: name, expectedRevision: revision, edits: [{ oldText: 'oldCall', newText: 'newCall' }] } },
  { name: 'fast_replace', args: { include: [name], oldText: 'oldCall', newText: 'newCall' } },
  { name: 'fast_ast_rewrite', args: { pattern: 'oldCall($A)', replacement: 'newCall($A)', expectedRevisions: { [name]: revision } } },
]
const cleanup: Array<() => void> = []
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose() })

function workspace() {
  const path = mkdtempSync(join(tmpdir(), 'dsh-fast-auth-'))
  writeFileSync(join(path, name), original)
  cleanup.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function fixture() {
  const root = workspace()
  const ctx = new Context() as Context & Record<string, any>
  const registered = new Map<string, ToolRegistrationSpec['execute']>()
  ctx.tools = { register: (tool: ToolRegistrationSpec) => { registered.set(tool.name, tool.execute) } }
  const session = { id: 'session', header: { cwd: root } }
  const agent = { session, workspace: { path: root } }
  const policy = { mode: 'workspace-write', workspaceRoot: root, sessionId: session.id }
  ctx.sandboxPolicy = { resolve: vi.fn(() => policy) }
  cleanup.push(new FastOpsController({ ctx, getSettings: defaultSettings }).mount())
  return { root, ctx, agent, policy, registered }
}

it.each(tools)('$name previews read-only work and applies the same change only with session write permission', async tool => {
  const { root, ctx, agent, policy, registered } = fixture()
  const run = registered.get(tool.name)!
  policy.mode = 'read-only'
  ctx.shell = { sandboxMode: 'danger-full-access' }
  const preview = tool.name === 'fast_edit_batch' ? { ...tool.args, dryRun: true } : tool.args
  const apply = tool.name === 'fast_edit_batch' ? tool.args : { ...tool.args, dryRun: false }
  expect(await run(preview, { agent })).toMatchObject({ ok: true, dryRun: true })
  expect(await run(apply, { agent })).toMatchObject({ ok: false, error: 'workspace-read-only' })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
  policy.mode = 'workspace-write'
  expect(await run(apply, { agent })).toMatchObject({ ok: true, dryRun: false })
  expect(ctx.sandboxPolicy.resolve).toHaveBeenCalledWith({ session: agent.session })
  expect(readFileSync(join(root, name), 'utf8')).toBe('newCall(1)\n')
})

it.each(tools)('$name uses the current session workspace and rejects unbound or changed ownership', async tool => {
  const { root, ctx, agent, policy, registered } = fixture()
  const other = workspace()
  ctx.workspaceRegistry = { list: () => [{ id: 'other', path: other }] }
  const apply = { ...tool.args, dryRun: false }
  const run = registered.get(tool.name)!
  expect(await run(apply, {})).toMatchObject({ ok: false, error: 'workspace-unavailable' })
  expect(await run(apply, { agent: { workspace: { path: other } } })).toMatchObject({ ok: false, error: 'workspace-unavailable' })
  ctx.workingDirectory = { ensure: async () => root, get: () => root }
  agent.workspace.path = other
  const scope = { source: 'remote', principalId: 'paired-user' }
  ctx.userScope = { currentScope: () => scope, canAccess: vi.fn(() => ({ allowed: false })) }
  expect(await run(apply, { agent })).toMatchObject({ ok: false })
  expect(ctx.userScope.canAccess).toHaveBeenCalledWith(scope, { kind: 'session', sessionId: agent.session.id })
  ctx.userScope.canAccess = () => ({ allowed: true })
  policy.workspaceRoot = other
  expect(await run(apply, { agent })).toMatchObject({ ok: false, error: 'workspace-unavailable' })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
  policy.workspaceRoot = root
  expect(await run(apply, { agent })).toMatchObject({ ok: true, dryRun: false })
  expect(readFileSync(join(root, name), 'utf8')).toBe('newCall(1)\n')
  expect(readFileSync(join(other, name), 'utf8')).toBe(original)
})

it.each(tools)('$name rechecks the session policy after waiting to publish', async tool => {
  const { root, ctx, agent, policy, registered } = fixture()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const admitted = Promise.withResolvers<void>()
  ctx.sandboxPolicy.resolve = vi.fn(() => { admitted.resolve(); return policy })
  const held = withWorkspaceWrite([join(root, name)], () => { started.resolve(); return release.promise })
  await started.promise
  const pending = Promise.resolve(registered.get(tool.name)!({ ...tool.args, dryRun: false }, { agent }))
  try {
    // A tool which never consults policy remains observable without a timeout.
    await Promise.race([admitted.promise, new Promise<void>(resolve => setImmediate(resolve))])
    expect(ctx.sandboxPolicy.resolve).toHaveBeenCalledWith({ session: agent.session })
    policy.mode = 'read-only'
  } finally { release.resolve(); await held }
  expect(await pending).toMatchObject({ ok: false, error: 'workspace-read-only' })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
})

it('keeps a newly matching file outside the confirmed AST write set', async () => {
  const { root, ctx, agent, registered } = fixture()
  ctx.workspaceCheckpoints = { beforeWorkspaceWrite: async () => { writeFileSync(join(root, 'new.ts'), original) } }
  const result = await registered.get('fast_ast_rewrite')!({ ...tools[2].args, dryRun: false }, { agent })
  expect(result).toMatchObject({ ok: true, written: [name] })
  expect(readFileSync(join(root, 'new.ts'), 'utf8')).toBe(original)
})

it('uses the legacy session permission state when the Host only exposes that preset interface', async () => {
  const { root, ctx, agent, registered } = fixture()
  ctx.sandboxPolicy = undefined
  let sandbox = 'read-only'
  const permissionState = vi.fn(() => ({ sandbox }))
  ctx.permissionPresets = { permissionState }
  ctx.shell = { sandboxMode: 'danger-full-access' }
  const run = registered.get('fast_edit_batch')!
  expect(await run(tools[0].args, { agent })).toMatchObject({ ok: false, error: 'workspace-read-only' })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
  sandbox = 'workspace-write'
  expect(await run(tools[0].args, { agent })).toMatchObject({ ok: true })
  expect(permissionState).toHaveBeenCalledWith(agent.session)
})

it.each(tools)('$name cancels a pending write when the SDK aborts the tool', async tool => {
  const { root, ctx, agent, policy, registered } = fixture()
  const admitted = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  ctx.sandboxPolicy.resolve = () => { admitted.resolve(); return policy }
  const held = withWorkspaceWrite([join(root, name)], () => release.promise)
  const controller = new AbortController()
  const pending = Promise.resolve(registered.get(tool.name)!({ ...tool.args, dryRun: false }, { agent, signal: controller.signal }))
  try {
    await admitted.promise
    controller.abort()
  } finally { release.resolve(); await held }
  const outcome = await pending.catch((error: Error) => ({ ok: false, error: error.name }))
  expect(outcome).toMatchObject({ ok: false, error: expect.stringMatching(/^(cancelled|AbortError)$/u) })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
})

it('requires a bound session directory and a usable policy on a confining filesystem', async () => {
  const { root, ctx, agent: { session }, registered } = fixture()
  const run = registered.get('fast_replace')!
  const args = { ...tools[1].args, dryRun: false }
  ctx.sandboxPolicy = undefined
  expect(await run(args, { agent: { session: { id: session.id }, cwd: root } }))
    .toMatchObject({ ok: false, error: 'workspace-unavailable' })
  ctx.fs = { sandboxMode: 'workspace-write' }
  expect(await run(args, { agent: { session } })).toMatchObject({ ok: false, error: 'workspace-read-only' })
  ctx.fs = undefined
  ctx.permissionPresets = { current: () => 'review', resolve: () => ({ sandbox: 'read-only' }) }
  expect(await run(args, { agent: { session } })).toMatchObject({ ok: false, error: 'workspace-read-only' })
  ctx.permissionPresets = { current: () => 'standard', resolve: () => ({ sandbox: 'workspace-write' }) }
  expect(await run(args, { agent: { session } })).toMatchObject({ ok: true, filesChanged: 1 })
})

it.each(['workspace', 'policy', 'remote device'] as const)('stops if the active %s changes inside a checkpoint', async authority => {
  const { root, ctx, agent, registered } = fixture()
  let currentRoot: string | undefined = root
  let currentScope: { source: string; principalId: string; deviceId: string } | undefined =
    { source: 'remote', principalId: 'owner', deviceId: 'device' }
  ctx.workingDirectory = { ensure: async () => root, get: () => currentRoot }
  ctx.userScope = { currentScope: () => currentScope, canAccess: () => ({ allowed: true }) }
  ctx.workspaceCheckpoints = { beforeWorkspaceWrite: async () => {
    if (authority === 'workspace') currentRoot = undefined
    if (authority === 'policy') ctx.sandboxPolicy = undefined
    if (authority === 'remote device') currentScope = { source: 'remote', principalId: 'owner', deviceId: 'other' }
  } }
  const result = await registered.get('fast_ast_rewrite')!({ ...tools[2].args, dryRun: false }, { agent })
  expect(result).toMatchObject({ ok: false })
  expect(readFileSync(join(root, name), 'utf8')).toBe(original)
})
