import { useLayoutEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from './settings-sdk-adapter.ts'
import { recentProjects, RECENT_PROJECT_LIMIT } from './project-list.ts'
import css from './desktop-interactions.module.css'

type ScopeProps = PropsLocale<'desktop-project'> & PropsRuntime<'sidebar.workspaces.header.action'>

const preference = 'dsh.sidebar.allProjects'
const workspaceRow = '[role="treeitem"][data-row-key^="workspace:"]'

/** Leave the SDK's group order, expansion, search and drag handlers intact.
 * The header action owns only the visibility of complete top-level groups. */
export function WorkspaceListScope({ useWorkspaces, useSessions, useSessionStatus, t }: ScopeProps) {
  const registry = useWorkspaces(state => state)
  const catalog = useSessions(state => state)
  const statuses = useSessionStatus(state => state)
  const [all, setAll] = useState(() => {
    try { return localStorage.getItem(preference) === '1' } catch { return false }
  })
  const [available, setAvailable] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const enabled = registry.phase === 'ready' && catalog.phase === 'ready' && registry.items.length > RECENT_PROJECT_LIMIT

  useLayoutEffect(() => {
    const area = button.current?.closest('[data-slot="sidebar.workspaces"]')?.querySelector('[data-sidebar-list-area]')
    if (!area || !enabled) return
    const visible = new Set(recentProjects(registry, catalog).map(row => row.workspaceId))
    const pinned = new Set(registry.pinnedSessionIds)
    const needsAttention = (id: typeof catalog.ids[number]) => {
      const status = statuses.get(id)
      return status?.pendingInteraction || (status?.running ?? catalog.byId[id]?.running)
    }
    const fold = new Set<string>()
    for (const project of registry.items) {
      if (!visible.has(project.workspaceId) && !project.sessionIds?.some(id =>
        pinned.has(id) || catalog.byId[id]?.retainedBy.mainView || needsAttention(id)
        || catalog.projectionsBySession[id]?.values.subagentCatalog?.some(child => needsAttention(child.id)))) {
        fold.add('workspace:' + project.workspaceId)
      }
    }

    const owned = new Set<Element>()
    const clear = () => {
      for (const group of owned) group.removeAttribute('data-dsh-project-folded')
      owned.clear()
    }
    const refresh = () => {
      observer.disconnect()
      clear()
      const tree = area.querySelector('[role="tree"]')
      // Watch group additions and list swaps only, never streaming row contents.
      for (let node: Element | null = tree ?? area; node; node = node.parentElement) {
        observer.observe(node, { childList: true })
        if (node === area) break
      }
      const groups = new Map<string, Element>()
      for (const group of tree?.children ?? []) {
        const key = group.querySelector(workspaceRow)?.getAttribute('data-row-key')
        if (key) groups.set(key, group)
      }
      // A nested or filtered tree may represent several projects in one
      // group. Only apply a filter when every registry item has its own row.
      const ready = fold.size > 0 && registry.items.every(item => groups.has('workspace:' + item.workspaceId))
      setAvailable(ready)
      if (!ready || all) return
      for (const key of fold) {
        const group = groups.get(key)!
        group.setAttribute('data-dsh-project-folded', '')
        owned.add(group)
      }
    }
    const observer = new MutationObserver(refresh)
    refresh()
    return () => { observer.disconnect(); clear() }
  }, [enabled, registry, catalog, statuses, all])

  if (!enabled) return null
  const label = all ? t('showRecent') : t('showAll') + ' (' + registry.items.length + ')'
  return <button type="button" ref={button} hidden={!available} className={css.projectScope} data-dsh-project-scope=""
    aria-expanded={all} aria-label={label} title={label} onClick={() => {
      setAll(!all)
      try { localStorage.setItem(preference, all ? '0' : '1') } catch { /* This window still works without storage. */ }
    }}>{all ? t('recentShort') : t('allShort')}</button>
}
