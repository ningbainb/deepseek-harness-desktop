import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { workspaceDirectory, type WorkspaceDirectories, type WorkspaceLocation } from './workspace-directory.ts'

/** Scheduled work and session imports must still have a live directory at dispatch. */
export async function availableWorkspaceDirectory(
  registry: WorkspaceDirectories,
  workspace: (WorkspaceLocation & { status?(): Promise<string> }) | undefined,
): Promise<string | undefined> {
  if (!workspace) return
  const root = workspaceDirectory(registry, workspace)
  if (!root) return
  try {
    if (workspace.status) {
      if (await workspace.status() !== 'ok') return
    } else {
      const canonical = await realpath(root)
      if (relative(root, canonical) !== '' || !(await stat(canonical)).isDirectory()) return
    }
    if (root === workspaceDirectory(registry, workspace)) return root
  } catch { return }
}

/** DSH 0.4 checks session ownership, but allows attaching sessions from other
 * directories. Desktop imports must also keep their original project boundary. */
export async function attachProjectSession<Id extends string>(
  registry: WorkspaceDirectories,
  workspace: WorkspaceLocation & { attachSession(id: Id): Promise<void> },
  id: Id,
  cwd: string | undefined,
): Promise<void> {
  if (!cwd) throw new Error('Imported session has no cwd')
  if (!isAbsolute(cwd)) throw new Error('Session cwd does not resolve to an absolute directory')
  const canonical = await realpath(cwd).catch(() => undefined)
  const directory = await availableWorkspaceDirectory(registry, workspace)
  if (!canonical || !directory) throw new Error('Session cwd or workspace does not resolve to a live directory')
  if (relative(directory, canonical) !== '') throw new Error('Session cwd resolves to a different project directory')
  await workspace.attachSession(id)
}
