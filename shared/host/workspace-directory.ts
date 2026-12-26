import { isAbsolute } from 'node:path'

export interface WorkspaceLocation {
  readonly defaultEnvironmentId?: string
  readonly path?: string
}

export interface WorkspaceDirectories {
  readonly environments?: { mainDirectory(id: string): string }
}

/**
 * Resolve the primary directory at the moment of use. DSH 0.4 stores that
 * authority on the environment. Neither a stale path nor another resource
 * can authorize access when the environment has been removed or changed.
 */
export function workspaceDirectory(
  registry: WorkspaceDirectories | undefined,
  workspace: WorkspaceLocation | undefined,
): string | undefined {
  if (!workspace) return undefined
  try {
    const path = 'defaultEnvironmentId' in workspace
      ? workspace.defaultEnvironmentId && registry?.environments?.mainDirectory(workspace.defaultEnvironmentId)
      : workspace.path
    return typeof path === 'string' && isAbsolute(path) ? path : undefined
  } catch {
    return undefined
  }
}
