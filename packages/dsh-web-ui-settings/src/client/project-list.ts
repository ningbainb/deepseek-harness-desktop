import type { Context } from './settings-sdk-adapter.ts'

type WorkspaceSnapshot = ReturnType<Context['workspaces']['list']['getSnapshot']>
type SessionSnapshot = ReturnType<Context['sessions']['list']['getSnapshot']>
type Project = WorkspaceSnapshot['items'][number]
type Session = SessionSnapshot['byId'][keyof SessionSnapshot['byId']]

export const RECENT_PROJECT_LIMIT = 5

/** Compare complete directories, preserving Windows roots and POSIX filename case. */
export function normalizeProjectPath(path: string): string {
  const slashes = path.startsWith('/') && !path.startsWith('//') ? path
    : path.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\/(?=[a-z]:\/)/i, '')
  const drive = /^[a-z]:\//i.test(slashes)
  const unc = /^\/\/[^/]/.test(slashes)
  const root = drive ? slashes.slice(0, 3) : unc ? '//' : slashes.startsWith('/') ? '/' : ''
  const parts: string[] = []
  for (const segment of slashes.slice(root.length).split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..' && root) {
      if (parts.length > (unc ? 2 : 0)) parts.pop()
    } else parts.push(segment)
  }
  const normalized = root + parts.join('/')
  return drive || unc ? normalized.toLowerCase() : normalized
}

/** Rank the SDK's own records without reordering the registry or storing a second history. */
export function recentProjects(workspaces: WorkspaceSnapshot, sessions: SessionSnapshot | undefined, limit = RECENT_PROJECT_LIMIT): Project[] {
  if (workspaces.items.length <= limit) return [...workspaces.items]
  const archived = new Set(workspaces.archivedSessionIds)
  const ranked = workspaces.items.map(project => {
    let active = false
    let latest = 0
    for (const id of project.sessionIds ?? []) {
      const row = sessions?.byId[id]
      if (!row || archived.has(id) || row.origin === 'subagent') continue
      if (row.retainedBy?.mainView) active = true
      latest = Math.max(latest, row.updatedAt)
    }
    return { project, active, time: latest || Date.parse(project.updatedAt) || Date.parse(project.createdAt) || 0 }
  })
  return ranked.sort((a, b) => Number(b.active) - Number(a.active) || b.time - a.time)
    .slice(0, limit).map(item => item.project)
}

/** The SDK keeps the original cwd when a session switches checkouts. */
export function matchesProjectFolder(row: Session | undefined, folder: string) {
  const values = row?.projectionValues
  const projected = values && 'workingDirectory' in values ? values.workingDirectory : undefined
  const cwd = typeof projected === 'string' ? projected : row?.cwd
  return !cwd || cwd === folder || normalizeProjectPath(cwd) === normalizeProjectPath(folder)
}

/** Return an existing conversation, undefined for SDK blank reuse, or null
 * while a newly created blank is waiting for its directory metadata. */
export function projectSession(project: Project, workspaces: WorkspaceSnapshot, sessions: SessionSnapshot | undefined) {
  if (!sessions || sessions.phase !== 'ready') return null
  const archived = new Set(workspaces.archivedSessionIds)
  const listed = new Set(sessions.ids)
  let latest: Session | undefined
  let equivalentBlank: Session | undefined
  let hasBlank = false
  let pending = false
  for (const id of project.sessionIds ?? []) {
    const row = sessions.byId[id]
    if (!row || !listed.has(id) || archived.has(id) || row.origin === 'subagent' || row.origin === 'side') continue
    if (!matchesProjectFolder(row, project.path)) continue
    // connectWorkspace names a blank only on an exact cwd match. Passing a
    // placeholder or alternate spelling through it can create another blank.
    if (row.blank && row.cwd !== project.path) {
      if (!row.cwd) pending = true
      else if (row.retainedBy?.mainView) return id
      else equivalentBlank ??= row
      continue
    }
    if (row.retainedBy?.mainView) return row.blank ? undefined : id
    if (row.blank) hasBlank = true
    else if (!latest || row.updatedAt > latest.updatedAt) latest = row
  }
  return hasBlank ? undefined : latest?.id ?? equivalentBlank?.id ?? (pending ? null : undefined)
}
