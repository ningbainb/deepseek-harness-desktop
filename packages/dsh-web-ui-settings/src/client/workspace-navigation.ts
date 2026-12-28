import { listDockDestinations, openDesktopSurface, type DesktopDockDestination } from '@ningbainb/dsh-desktop-client'
import {
  openProject, projectMatches, readVisits, recordVisit, sameVisit, visitKey, workspaceSessions,
  type ProjectServices, type WorkspaceSession,
} from './project-list.ts'

type SessionId = WorkspaceSession['row']['id']
export const conversationKey = 'dsh.conversation.'
type Choice = {
  kind: 'project' | 'session' | 'draft' | 'restore' | 'feature'
  id: string
  title: string
  detail: string
  open(active?: () => boolean): Promise<boolean>
}

// The SDK owns this document and restores it on open. Read presence only, never
// the editor HTML or a transcript. Unknown formats cannot be offered as drafts.
export function storedDraft(id: SessionId) {
  try {
    const item = localStorage.getItem(conversationKey + id)
    if (!item) return false
    const draft = JSON.parse(item)?.draft
    if (typeof draft === 'string') return /\S/u.test(draft)
    return typeof draft?.text === 'string' && Array.isArray(draft.references) && /\S/u.test(draft.text)
  } catch { return false }
}

export function workspaceNavigation(ctx: ProjectServices, drafts: ReadonlyMap<SessionId, { key: number }>, english = () => false) {
  let visits = readVisits()
  let opening = false
  let disposed = false
  let generation = 0
  const saved = new Map<SessionId, boolean>()
  let features: readonly DesktopDockDestination[] = []
  let loading: Promise<void> | undefined
  function prepare() {
    return loading ??= listDockDestinations().then(items => { features = items }).catch(() => { loading = undefined })
  }

  function visit(id: SessionId) {
    if (disposed) return
    const selected = workspaceSessions(ctx)?.main
    if (!selected || selected.row.id !== id) return
    visits = recordVisit(visits, selected)
    generation++
    saved.clear()
    return true
  }

  const hasDraft = (id: SessionId) => drafts.has(id) || storedDraft(id)

  function find(query: string, workspace: string, draftsOnly: boolean): Choice[] {
    if (disposed) return []
    const index = workspaceSessions(ctx)
    if (!index) return []
    const normalized = query.normalize('NFKC').trim().toLowerCase().replaceAll('\\', '/')
    const terms = normalized.split(/\s+/u)
    const included = (id: string) => !workspace || workspace === id
    const choices: Choice[] = []
    const epoch = generation
    const origin = index.main?.row.id
    const owner = index.main?.project.workspaceId
    const environment = index.main?.project.defaultEnvironmentId
    const path = index.main?.project.path
    function current() {
      if (disposed || generation !== epoch) return
      const fresh = workspaceSessions(ctx)
      const selected = fresh?.main
      if (selected?.row.id === origin && selected?.project.workspaceId === owner
        && selected?.project.defaultEnvironmentId === environment && selected?.project.path === path) return fresh
    }

    function sessionChoice(kind: 'draft' | 'session' | 'restore', { row, project }: WorkspaceSession) {
      const { id } = row
      const { workspaceId, defaultEnvironmentId, path } = project
      const key = drafts.get(id)?.key
      const title = row.title?.trim()
      choices.push({
        kind, id, title: title && title !== id ? title.slice(0, 160) : '', detail: project.title || path,
        async open(valid = () => true) {
          if (opening || !valid()) return false
          const fresh = current()?.sessions.get(id)
          if (!fresh || fresh.project.workspaceId !== workspaceId || fresh.project.path !== path
            || fresh.project.defaultEnvironmentId !== defaultEnvironmentId) return false
          if (kind === 'draft' && (drafts.get(id)?.key !== key || (key === undefined && !storedDraft(id)))) return false
          if (kind === 'restore' && fresh.row.blank && !hasDraft(id)) return false
          ctx.uiWorkspace.openSession(id)
          return true
        },
      })
    }

    if (draftsOnly) {
      // Check only authorized session keys, lazily, while the user is in the drawer.
      // Keep one boolean per key for this search, never a second copy of the document.
      const remaining = new Map(index.sessions)
      for (const id of [...drafts.keys()].reverse()) {
        const item = remaining.get(id)
        if (item && included(item.project.workspaceId)) sessionChoice('draft', item)
        remaining.delete(id)
      }
      for (const [id, item] of remaining) {
        if (!included(item.project.workspaceId) || id === origin) continue
        if (!saved.has(id)) saved.set(id, storedDraft(id))
        if (saved.get(id)) sessionChoice('draft', item)
      }
      return choices.filter(item => {
        const label = (item.title + ' ' + item.detail).normalize('NFKC').toLowerCase().replaceAll('\\', '/')
        return terms.every(term => label.includes(term))
      })
    }

    if (!normalized) {
      for (const visit of visits) {
        const item = index.sessions.get(visit.id)
        if (!item || item.row.id === origin || !included(item.project.workspaceId) || !sameVisit(visit, item.project)) continue
        if (item.row.blank && !hasDraft(visit.id)) continue
        sessionChoice('restore', item)
        break
      }
      return choices
    }

    for (const project of index.projects) {
      if (!included(project.workspaceId) || !projectMatches(project, terms)) continue
      const snapshot = { ...project }
      choices.push({
        kind: 'project', id: project.workspaceId, title: project.title || project.path, detail: project.path,
        async open(valid = () => true) {
          if (opening || !valid()) return false
          opening = true
          try { return await openProject(ctx, snapshot, () => valid() && !!current()) === 'opened' }
          finally { opening = false }
        },
      })
    }
    for (const item of index.sessions.values()) {
      const title = item.row.title?.trim().normalize('NFKC').toLowerCase()
      if (included(item.project.workspaceId) && title && terms.every(term => title.includes(term))) sessionChoice('session', item)
    }
    if (!workspace) for (const item of features) {
      const label = [item.title, item.english, item.aliases].join(' ').normalize('NFKC').toLowerCase()
      if (!terms.every(term => label.includes(term))) continue
      choices.push({
        kind: 'feature', id: item.key, title: english() ? item.english : item.title, detail: '',
        async open(valid = () => true) {
          if (opening || disposed || !valid()) return false
          opening = true
          try { return await openDesktopSurface('extensions', { destination: item.key }) }
          finally { opening = false }
        },
      })
    }
    const rank = ({ title }: Choice) => {
      const value = title.normalize('NFKC').toLowerCase()
      return value === normalized ? 0 : value.startsWith(normalized) ? 1 : 2
    }
    return choices.sort((a, b) => rank(a) - rank(b)).slice(0, 12)
  }

  return {
    find, visit, prepare,
    storageChanged(key: string | null) {
      if (key === null || key === visitKey) visits = readVisits()
      if (key === null) saved.clear()
      else if (key.startsWith(conversationKey)) saved.delete(key.slice(conversationKey.length) as SessionId)
      else if (key !== visitKey) return false
      return true
    },
    clear() { saved.clear() },
    dispose() { disposed = true; saved.clear() },
  }
}
