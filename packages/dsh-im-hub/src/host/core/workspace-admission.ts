import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { AccessScope, UserScopeService, WorkspaceId } from '@ningbainb/dsh-user-scope'
import { getHostService, type WorkspaceRegistryLike } from '../../core/host-types.ts'
import { workspaceDirectory } from '../workspace-directory.ts'

export class ImWorkspaceUnavailableError extends Error {
  constructor() {
    super('没有可用的已登记工作区。请在桌面端检查工作区和访问权限。')
  }
}

type WorkspaceScope = Pick<UserScopeService, 'currentScope' | 'desktopScope' | 'canAccess' | 'ready' | 'run'>

export function getWorkspaceScope(ctx: Context): WorkspaceScope {
  const service = getHostService<WorkspaceScope>(ctx, 'userScope')
  if (!service?.canAccess || !service.run) throw new ImWorkspaceUnavailableError()
  return service
}

function canonicalDirectory(path: string): string | undefined {
  if (!isAbsolute(path)) return undefined
  try {
    const resolved = realpathSync.native(path)
    return statSync(resolved).isDirectory() ? resolved : undefined
  } catch {
    return undefined
  }
}

export function admitWorkspace(ctx: Context, requested?: string): {
  path: string
  scope: AccessScope
  service: WorkspaceScope
} {
  const service = getWorkspaceScope(ctx)
  const desktop = service.desktopScope?.()
  const scope = service.currentScope?.() ?? desktop
  if (!scope || scope.source !== 'desktop' || scope.principalId !== desktop?.principalId) {
    throw new ImWorkspaceUnavailableError()
  }

  const registry = getHostService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  const requestedPath = requested ? canonicalDirectory(requested) : undefined
  if (requested && !requestedPath) throw new ImWorkspaceUnavailableError()
  for (const workspace of registry?.list?.() ?? []) {
    // The official registry supplies the workspace identity across plugin scopes.
    const workspaceId = workspace.id as WorkspaceId
    if (!service.canAccess(scope, { kind: 'workspace', workspaceId }).allowed) continue
    const root = workspaceDirectory(registry, workspace)
    if (!root) continue
    const path = canonicalDirectory(root)
    if (path && relative(path, resolve(root)) === '' && (!requestedPath || relative(path, requestedPath) === '')) return { path, scope, service }
  }
  throw new ImWorkspaceUnavailableError()
}
