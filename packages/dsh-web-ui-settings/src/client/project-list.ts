import type { Context } from './settings-sdk-adapter.ts'

type WorkspaceSnapshot = ReturnType<Context['workspaces']['list']['getSnapshot']>
type SessionSnapshot = ReturnType<Context['sessions']['list']['getSnapshot']>
type Project = WorkspaceSnapshot['items'][number]
type Session = SessionSnapshot['byId'][keyof SessionSnapshot['byId']]

export const RECENT_PROJECT_LIMIT = 5

export type ProjectServices = Pick<Context, 'workspaces' | 'sessions' | 'uiWorkspace'> & Partial<Pick<Context, 'get'>>
type Statuses = ReturnType<Context['uiSession']['sessionStatus']['getSnapshot']>
export const IDLE_PROJECT_DAYS = 30

/** The environment may already have moved while the workspace row still names its old root. */
export function projectFolders(services: ProjectServices, items = services.workspaces.list.getSnapshot().items) {
  const paths = new Map(services.workspaces.environments?.getSnapshot().map(env => [env.environmentId, env.resources[0]?.path]))
  return items.map(item => {
    const path = paths.get(item.defaultEnvironmentId)
    return path && path !== item.path ? { ...item, path } : item
  })
}

export function currentProject(services: ProjectServices, target: Project) {
  return projectFolders(services).find(item => item.workspaceId === target.workspaceId
    && item.defaultEnvironmentId === target.defaultEnvironmentId
    && normalizeProjectPath(item.path) === normalizeProjectPath(target.path))
}

/** Project picker and quick search must resolve the same exact checkout, including after connection. */
export async function openProject(services: ProjectServices, target: Project, active: () => boolean) {
  const project = currentProject(services, target)
  if (!project) return 'changed'
  const registry = services.workspaces.list.getSnapshot()
  if (!active() || registry.phase !== 'ready' || registry.state === 'error') return 'unavailable'
  const candidate = projectSession(project, registry, services.sessions.list.getSnapshot())
  if (candidate === null) return 'unavailable'
  const id = candidate ?? await services.uiWorkspace.connectWorkspace(project.workspaceId)
  if (!active() || !currentProject(services, target)) return 'changed'
  const fresh = services.workspaces.list.getSnapshot()
  const catalog = services.sessions.list.getSnapshot()
  if (fresh.phase !== 'ready' || fresh.state === 'error' || catalog.phase !== 'ready') return 'unavailable'
  const row = catalog.byId[id]
  if (fresh.archivedSessionIds.includes(id)
    || fresh.items.some(item => item.workspaceId !== project.workspaceId && item.sessionIds?.includes(id))
    || (row && (!catalog.ids.includes(id) || !isConversation(row, id)))
    || !matchesProjectFolder(row, project.path)) return 'changed'
  services.uiWorkspace.openSession(id)
  return 'opened'
}

export type WorkspaceSession = { row: Session; project: Project }

function isConversation(row: Session, id: Session['id']) {
  return row.id === id && row.origin !== 'subagent' && row.origin !== 'side'
}

function identifiableProject({ workspaceId: id }: Project) {
  return typeof id === 'string' && !!id.trim() && id.length <= 256 && id !== 'shared' && id !== 'legacy'
}

/** Resolve only conversations with one live owner. Never acquire another Session to populate a list. */
export function workspaceSessions(services: ProjectServices) {
  const catalog = services.sessions.list.getSnapshot()
  const registry = services.workspaces.list.getSnapshot()
  if (catalog.phase !== 'ready' || registry.phase !== 'ready' || registry.state !== 'idle') return
  const projects = projectFolders(services, registry.items)
  const sessions = new Map<Session['id'], WorkspaceSession>()
  const excluded = new Set(registry.archivedSessionIds)
  const listed = new Set(catalog.ids)
  const owners = new Set<Session['id']>()
  for (const project of projects) {
    const known = identifiableProject(project)
    for (const id of project.sessionIds ?? []) {
      if (owners.has(id)) {
        sessions.delete(id)
        continue
      }
      owners.add(id)
      const row = catalog.byId[id]
      if (!known || !listed.has(id) || excluded.has(id) || !row || !isConversation(row, id)
        || !matchesProjectFolder(row, project.path)) continue
      sessions.set(id, { project, row })
    }
  }
  const main = Object.values(catalog.byId).filter(row => row.retainedBy?.mainView)
  return { projects: projects.filter(identifiableProject), sessions, main: main.length === 1 ? sessions.get(main[0].id) : undefined, catalog }
}

export function projectMatches(item: Project, terms: string[]) {
  const value = [item.title, item.path].join(' ').normalize('NFKC').toLowerCase().replaceAll('\\', '/')
  return terms.every(term => value.includes(term))
}

/** Use the same exceptions for the sidebar and the inactive-project filter. */
export function protectedProjects(registry: WorkspaceSnapshot, catalog: SessionSnapshot, statuses?: Statuses) {
  const pinned = new Set(registry.pinnedSessionIds)
  const needsAttention = (id: Session['id']) => {
    const status = statuses?.get(id)
    return status?.pendingInteraction || status?.running || catalog.byId[id]?.running
  }
  return new Set(registry.items.filter(project => project.sessionIds?.some(id =>
    pinned.has(id) || catalog.byId[id]?.retainedBy.mainView || needsAttention(id)
    || catalog.projectionsBySession?.[id]?.values.subagentCatalog?.some(child => needsAttention(child.id))))
    .map(project => project.workspaceId))
}

type Visit = { id: Session['id']; owner: Project['workspaceId']; environment: Project['defaultEnvironmentId']; at: number }
export const visitKey = 'dsh.workspace.visits.v1'
const maxVisits = 64

/** Session identities only. Titles, paths, chat, draft and view state stay with their SDK owners. */
export function readVisits(): Visit[] {
  try {
    const all = JSON.parse(localStorage.getItem(visitKey) ?? '[]')
    if (Array.isArray(all)) return all.slice(0, maxVisits).flatMap(item =>
      typeof item?.id === 'string' && typeof item.owner === 'string'
        && (item.environment === undefined || typeof item.environment === 'string')
        && Number.isSafeInteger(item.at) && item.at > 0 && item.at <= Date.now()
        ? [{ id: item.id, owner: item.owner, environment: item.environment, at: item.at }] : [])
  } catch { /* Browsing still works with storage disabled. */ }
  return []
}

export function recordVisit(visits: Visit[], { row, project }: WorkspaceSession) {
  const next = { id: row.id, owner: project.workspaceId, environment: project.defaultEnvironmentId, at: Date.now() }
  const prepend = (list: Visit[]) => [next, ...list.filter(item => item.id !== row.id)].slice(0, maxVisits)
  try {
    // Another window may have written a visit before its storage event arrived.
    const updated = prepend(readVisits())
    localStorage.setItem(visitKey, JSON.stringify(updated))
    return updated
  } catch { return prepend(visits) }
}

export function sameVisit(visit: Visit, project: Project) {
  return visit.owner === project.workspaceId && visit.environment === project.defaultEnvironmentId && project.sessionIds.includes(visit.id)
}

export function idleProjects(registry: WorkspaceSnapshot, catalog: SessionSnapshot, statuses?: Statuses, visits: Visit[] = [], now = Date.now()) {
  if (registry.phase !== 'ready' || catalog.phase !== 'ready') return []
  const protectedIds = protectedProjects(registry, catalog, statuses)
  const cutoff = now - IDLE_PROJECT_DAYS * 86400_000
  return registry.items.filter(project => {
    if (protectedIds.has(project.workspaceId) || visits.some(visit => visit.at > cutoff && sameVisit(visit, project))) return false
    let latest = Math.max(Date.parse(project.createdAt) || 0, Date.parse(project.updatedAt) || 0)
    for (const id of project.sessionIds ?? []) latest = Math.max(latest, catalog.byId[id]?.updatedAt ?? 0)
    return latest > 0 && latest <= cutoff
  })
}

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
    if (!row || !listed.has(id) || archived.has(id) || !isConversation(row, id)) continue
    if (!matchesProjectFolder(row, project.path)) continue
    // connectWorkspace names a blank only on an exact cwd match. Passing a
    // placeholder or alternate spelling through it can create another blank.
    if (row.blank && !row.cwd) { pending = true; continue }
    if (row.retainedBy?.mainView) return id
    if (row.blank && row.cwd !== project.path) equivalentBlank ??= row
    else if (row.blank) hasBlank = true
    else if (!latest || row.updatedAt > latest.updatedAt) latest = row
  }
  return hasBlank ? undefined : latest?.id ?? equivalentBlank?.id ?? (pending ? null : undefined)
}
