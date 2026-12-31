import type { Context } from '@deepseek-ai/cordis'
import { isAbsolute, relative } from 'node:path'
import {
  getHostService,
  type AgentLike,
  type AgentSessionLike,
  type ToolRegistrationSpec,
  type UserScopeServiceLike,
  type WorkingDirectoryServiceLike,
} from '../core/host-types.ts'
import type { WorkspaceWriteCheck } from './workspace-writes.ts'

interface SandboxPolicy {
  resolve(request: { session: AgentSessionLike }): { mode: string; workspaceRoot: string }
}

function agentDirectory(agent: AgentLike) {
  return agent.session?.header?.cwd || agent.workspace?.path || agent.cwd
}

async function resolveAgentWorkspace(ctx: Context, agent: AgentLike, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    const sessionAllowed = localWorkspaceCheck(ctx, agent)
    if (!sessionAllowed()) return undefined
    const directory = getHostService<WorkingDirectoryServiceLike>(ctx, 'workingDirectory')
    const root = directory ? await directory.ensure(agent, signal) : agentDirectory(agent)
    signal?.throwIfAborted()
    if (typeof root !== 'string' || !isAbsolute(root) || !sessionAllowed()) return undefined
    return { root, sessionAllowed }
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

export async function resolveCodeWorkspace(ctx: Context, agent?: AgentLike, signal?: AbortSignal) {
  return agent ? (await resolveAgentWorkspace(ctx, agent, signal))?.root : undefined
}

function localWorkspaceCheck(ctx: Context, agent: AgentLike) {
  const users = () => getHostService<UserScopeServiceLike>(ctx, 'userScope')
  const { source, principalId, deviceId } = users()?.currentScope?.() ?? {}
  const session = agent.session
  const sessionId = session?.id
  return () => {
    // ensure() still returns a local path when the session targets an execution host.
    if (agent.session && getHostService<WorkingDirectoryServiceLike>(ctx, 'workingDirectory')?.host?.(agent.session)) return false
    const service = users()
    const active = service?.currentScope?.()
    if (source === 'remote' && (active?.source !== 'remote'
      || active.principalId !== principalId || active.deviceId !== deviceId)) return false
    return active?.source !== 'remote' || Boolean(sessionId && agent.session === session && agent.session?.id === sessionId
      && service?.canAccess?.(active, { kind: 'session', sessionId }).allowed)
  }
}

function sameDirectory(root: string, current: string | undefined) {
  return typeof current === 'string' && isAbsolute(current) && relative(root, current) === ''
}

function writePolicyError(ctx: Context, session: AgentSessionLike, root: string, hadPolicy: boolean) {
  const policy = getHostService<SandboxPolicy>(ctx, 'sandboxPolicy')
  if (policy) {
    const { mode, workspaceRoot } = policy.resolve({ session })
    if (mode !== 'workspace-write' && mode !== 'danger-full-access') return 'workspace-read-only'
    return sameDirectory(root, workspaceRoot) ? undefined : 'workspace-unavailable'
  }
  // The official tool-fs requires a policy resolver on a confining filesystem.
  if (hadPolicy || getHostService<{ sandboxMode?: string }>(ctx, 'fs')?.sandboxMode !== undefined) return 'workspace-read-only'
  const presets = getHostService<{
    current?(session: AgentSessionLike): string
    resolve?(name: string): { sandbox: string }
    permissionState?(session: AgentSessionLike): { sandbox?: string } | undefined
  }>(ctx, 'permissionPresets')
  const sessionMode = presets?.current && presets.resolve ? presets.resolve(presets.current(session)).sandbox
    : presets?.permissionState?.(session)?.sandbox
  const mode = sessionMode ?? getHostService<{ sandboxMode?: string }>(ctx, 'shell')?.sandboxMode
  return mode === undefined || mode === 'workspace-write' || mode === 'danger-full-access' ? undefined : 'workspace-read-only'
}

export async function withEditWorkspace(
  ctx: Context,
  exec: Parameters<ToolRegistrationSpec['execute']>[1],
  preview: boolean,
  run: (root: string, agent: AgentLike, checkWrite: WorkspaceWriteCheck) => Promise<unknown>,
) {
  const agent = exec?.agent
  const session = agent?.session
  const unavailable = { ok: false, error: 'workspace-unavailable' }
  if (!agent || (!preview && !session?.id)) return unavailable
  const hadPolicy = Boolean(getHostService<SandboxPolicy>(ctx, 'sandboxPolicy'))
  const hadDirectory = Boolean(getHostService<WorkingDirectoryServiceLike>(ctx, 'workingDirectory'))
  const workspace = await resolveAgentWorkspace(ctx, agent, exec?.signal)
  if (!workspace) return unavailable
  const { root, sessionAllowed } = workspace

  const checkWrite: WorkspaceWriteCheck = purpose => {
    if (purpose !== 'rollback' && exec?.signal?.aborted) return 'cancelled'
    try {
      if (!session || session !== agent.session || !sessionAllowed()) return 'workspace-unavailable'
      const directory = getHostService<WorkingDirectoryServiceLike>(ctx, 'workingDirectory')
      if (hadDirectory && !directory) return 'workspace-unavailable'
      const current = directory
        ? directory.get ? directory.get(session) : root
        : session.header?.cwd || agent.workspace?.path
      if (!sameDirectory(root, current)) return 'workspace-unavailable'
      return writePolicyError(ctx, session, root, hadPolicy)
    } catch { return 'workspace-read-only' }
  }
  const error = preview ? undefined : checkWrite()
  return error ? { ok: false, error } : run(root, agent, checkWrite)
}
