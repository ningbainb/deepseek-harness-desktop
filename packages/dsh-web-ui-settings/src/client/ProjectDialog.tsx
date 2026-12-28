import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from './settings-sdk-adapter.ts'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import css from './desktop-interactions.module.css'
import { reportFeatureEvent } from './feature-telemetry.ts'
import {
  currentProject, idleProjects, IDLE_PROJECT_DAYS, normalizeProjectPath, openProject, projectFolders, projectMatches,
  readVisits, recentProjects, RECENT_PROJECT_LIMIT, visitKey, type ProjectServices,
} from './project-list.ts'

export { normalizeProjectPath }

export type { ProjectServices }
export const projectCopy = {
  zh: { showRecent: '只看最近', showAll: '全部项目', recentShort: '最近', allShort: '全部', chooseTitle: '选择工作区', existingGroup: '已有项目', title: '创建项目', name: '项目名称', folder: '源文件夹', pick: '点击选择项目文件夹', hint: '将此文件夹作为项目的工作目录', change: '更换', remove: '移除', cancel: '取消', close: '关闭', busy: '正在创建…', picking: '正在选择…', failed: '项目操作失败，请重试。', exists: '该文件夹已属于项目', open: '打开已有项目' },
  en: { showRecent: 'Show recent only', showAll: 'All projects', recentShort: 'Less', allShort: 'All', chooseTitle: 'Choose workspace', existingGroup: 'Existing projects', title: 'Create project', name: 'Project name', folder: 'Source folder', pick: 'Choose a project folder', hint: 'Use this folder as the project working directory', change: 'Change', remove: 'Remove', cancel: 'Cancel', close: 'Close', busy: 'Creating…', picking: 'Choosing…', failed: 'Project operation failed. Please retry.', exists: 'This folder already belongs to a project', open: 'Open existing project' },
}

const projectSearchCopy = {
  zh: { loading: '正在加载项目和会话…', idle: '闲置项目', idleHint: IDLE_PROJECT_DAYS + ' 天内无活动', search: '搜索项目名称或路径', empty: '没有匹配的项目', changed: '项目已移动或移除，请重新选择。', enter: '按 Enter 打开', recent: '最近使用', unavailable: '项目列表暂不可用，请稍后重试。' },
  en: { loading: 'Loading projects and conversations…', idle: 'Inactive', idleHint: 'No activity for ' + IDLE_PROJECT_DAYS + ' days', search: 'Search projects by name or path', empty: 'No matching projects', changed: 'Project moved or removed. Choose again.', enter: 'Enter to open', recent: 'Recent projects', unavailable: 'Projects are temporarily unavailable. Please retry.' },
}

export function ProjectDialog({ services, onClose, language = 'zh', pickFolder, chooseExisting = false }: { services: ProjectServices; onClose: () => void; language?: 'zh' | 'en'; chooseExisting?: boolean; pickFolder?: () => Promise<string | null | undefined> }) {
  const t = projectCopy[language]
  const copy = projectSearchCopy[language]
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<'recent' | 'all' | 'idle'>('recent')
  const registry = services.workspaces.list
  const snapshot = useSyncExternalStore(listener => registry.subscribe(listener), () => registry.getSnapshot())
  const sessions = services.sessions.list
  const catalog = useSyncExternalStore(listener => sessions.subscribe(listener), () => sessions.getSnapshot())
  // The picker also runs on clients without the optional status provider.
  const status = services.get?.('uiSession:sessionStatus', false) as Context['uiSession']['sessionStatus'] | undefined
  const statuses = useSyncExternalStore(listener => status?.subscribe(listener) ?? (() => {}), () => status?.getSnapshot())
  const projects = chooseExisting ? projectFolders(services, snapshot.items) : []
  const largeList = projects.length > RECENT_PROJECT_LIMIT
  const registryView = { ...snapshot, items: projects }
  const [visits, setVisits] = useState(readVisits)
  useEffect(() => {
    if (!chooseExisting) return
    const sync = ({ key }: StorageEvent) => { if (key === null || key === visitKey) setVisits(readVisits()) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [chooseExisting])
  const idle = chooseExisting ? idleProjects(registryView, catalog, statuses, visits) : []
  const showIdle = group === 'idle' && idle.length > 0
  const showAll = group === 'all' || (!largeList && !showIdle)
  const terms = query.normalize('NFKC').toLowerCase().replaceAll('\\', '/').trim().split(/\s+/)
  const results = query.trim() ? projects.filter(item => projectMatches(item, terms))
    : showIdle ? idle : showAll ? projects : recentProjects(registryView, catalog)
  const search = useRef<HTMLInputElement>(null)
  const matches = useRef<HTMLDivElement>(null)
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const edited = useRef(false)
  const mounted = useRef(true)
  const lock = useRef(false)
  const dialog = useRef<HTMLDivElement>(null)
  // Retain creation identity across rename/connect failures; never rename an unrelated duplicate.
  const created = useRef<Awaited<ReturnType<ProjectServices['workspaces']['create']>>>(undefined)
  const [duplicate, setDuplicate] = useState<NonNullable<typeof created.current>>()
  const uniqueHit = query.trim() && results.length === 1 ? results[0] : undefined
  const open = duplicate ?? (!path && !name.trim() ? uniqueHit : undefined)
  const pending = snapshot.phase === 'pending' || catalog.phase === 'pending'
  const blocked = snapshot.state === 'error' ? copy.unavailable : pending ? copy.loading : ''
  const notice = error || ((open || path) && blocked)
  const changeSearch = (value: string) => {
    setQuery(value)
    // Never open a previous selection now hidden by the search. Keep any
    // manually entered name and a pending creation that still needs a retry.
    if (duplicate && !created.current) {
      setDuplicate(undefined); setPath('')
      if (!edited.current) setName('')
    }
    if (matches.current) matches.current.scrollTop = 0
  }
  const registeredFolder = (folder: string) => {
    const key = normalizeProjectPath(folder)
    return projectFolders(services).find(item => normalizeProjectPath(item.path) === key)
  }
  const selectGroup = (next: typeof group) => {
    setGroup(next)
    changeSearch('')
  }
  const moved = () => {
    setDuplicate(undefined); setPath(''); created.current = undefined
    setError(copy.changed)
  }
  useEffect(() => {
    mounted.current = true
    const prior = document.activeElement as HTMLElement | null
    dialog.current?.querySelector('input')?.focus()
    return () => { mounted.current = false; if (prior?.isConnected) prior.focus({ preventScroll: true }) }
  }, [])
  const pick = async () => {
    if (lock.current) return
    lock.current = true; setPicking(true); setError('')
    try {
      const selected = await (pickFolder ? pickFolder() : services.uiWorkspace.pickDirectory())
      if (!mounted.current || !selected) return
      setPath(selected); created.current = undefined
      if (!edited.current) setName(selected.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || selected)
      setDuplicate(registeredFolder(selected))
    } catch (reason) { if (mounted.current) setError(`${t.failed} ${reason instanceof Error ? reason.message : ''}`) }
    finally { lock.current = false; if (mounted.current) setPicking(false) }
  }
  const submit = async (existing = duplicate) => {
    if (lock.current || picking || blocked || (!existing && (!path || !name.trim()))) return
    lock.current = true; setBusy(true); setError('')
    const detail = existing ? 'connect' : 'create'
    let attempted = false
    try {
      const before = registry.getSnapshot()
      if (before.phase === 'pending' || before.state === 'error' || services.sessions.list.getSnapshot().phase === 'pending') {
        setError(copy.unavailable)
        return
      }
      const selected = existing ?? created.current
      let workspace = selected && currentProject(services, selected)
      if (selected && !workspace) return moved()
      if (!workspace) {
        // Refresh the duplicate check just before admission.
        const known = registeredFolder(path)
        if (known) { setDuplicate(known); return }
        const registeredIds = new Set(before.items.map(item => item.workspaceId))
        reportFeatureEvent({ feature: 'project', outcome: 'started', detail }); attempted = true
        workspace = await services.workspaces.create({ path })
        if (!mounted.current) return
        // create() also resolves registered directories through filesystem aliases.
        // The browser SDK returns the workspace without the Host's created flag.
        if (registeredIds.has(workspace.workspaceId) || workspace.sessionIds?.length) {
          existing = workspace
          setDuplicate(workspace)
          setPath(workspace.path)
        } else created.current = workspace
      }
      if (!attempted) { reportFeatureEvent({ feature: 'project', outcome: 'started', detail }); attempted = true }
      if (!existing && workspace.title !== name.trim()) await services.workspaces.rename(workspace.workspaceId, name.trim())
      if (!mounted.current) return
      const result = await openProject(services, workspace, () => mounted.current)
      if (!mounted.current) return
      if (result === 'changed') return moved()
      if (result === 'unavailable') { setError(copy.unavailable); return }
      reportFeatureEvent({ feature: 'project', outcome: 'succeeded', detail })
      onClose()
    } catch (reason) {
      if (attempted) reportFeatureEvent({ feature: 'project', outcome: 'failed', detail })
      if (mounted.current) setError(`${t.failed} ${reason instanceof Error ? reason.message : ''}`)
    }
    finally { lock.current = false; if (mounted.current) setBusy(false) }
  }
  return <div className={css.overlay} data-dsh-project-dialog onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      if (lock.current) return
      if (query && (event.target === search.current || matches.current?.contains(event.target as Node))) {
        changeSearch(''); search.current?.focus()
      } else onClose()
    }
    if (event.key === 'Tab') {
      const nodes = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
      const index = nodes.indexOf(document.activeElement as HTMLElement)
      if (event.shiftKey && index <= 0) { event.preventDefault(); nodes.at(-1)?.focus() }
      else if (!event.shiftKey && index === nodes.length - 1) { event.preventDefault(); nodes[0]?.focus() }
    }
  }}>
    <div ref={dialog} className={css.dialog} data-has-projects={projects.length > 0 || undefined} role="dialog" aria-modal="true" aria-labelledby="dsh-project-title">
      <header><h2 id="dsh-project-title">{chooseExisting ? t.chooseTitle : t.title}</h2><button type="button" className={css.close} aria-label={t.close} disabled={busy || picking} onClick={onClose}>×</button></header>
      {chooseExisting && <section aria-label={t.existingGroup}>
        {(projects.length > 1 || query) && <div className={css.field}>
          <input ref={search} type="search" data-dsh-project-search="" value={query} disabled={busy || picking}
            aria-label={copy.search} placeholder={copy.search} onChange={event => changeSearch(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
              event.preventDefault(); event.stopPropagation()
              if (event.key === 'Enter' && uniqueHit) void submit(uniqueHit)
              else matches.current?.querySelector<HTMLButtonElement>(event.key === 'ArrowUp' ? 'button:last-child' : 'button')?.focus()
            }} />
        </div>}
        {(largeList || idle.length > 0) && <div className={css.projectFilter}>
          <span>{query.trim() ? t.existingGroup + ' (' + results.length + ')' : showIdle ? copy.idleHint : showAll ? t.showAll : copy.recent}</span>
          {!query.trim() && idle.length > 0 && <button type="button" disabled={busy || picking} title={copy.idleHint}
            aria-pressed={showIdle} aria-controls="dsh-project-results" data-dsh-idle-projects=""
            onClick={() => selectGroup(showIdle ? 'recent' : 'idle')}>{copy.idle + ' (' + idle.length + ')'}</button>}
          {!query.trim() && (largeList || showIdle) && <button type="button" disabled={busy || picking} aria-expanded={showAll} aria-controls="dsh-project-results"
            onClick={() => selectGroup(showAll ? 'recent' : 'all')}>{showAll ? t.showRecent : t.showAll + ' (' + projects.length + ')'}</button>}
        </div>}
        <div id="dsh-project-results" ref={matches} className={css.existing} onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault(); event.stopPropagation()
          const row = event.target as HTMLElement
          const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
          if (next instanceof HTMLButtonElement) next.focus()
          else search.current?.focus()
        }}>
        {!results.length && query && <small role="status">{copy.empty}</small>}
        {results.map(item => <button key={item.workspaceId} type="button" disabled={busy || picking}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault(); event.stopPropagation()
            void submit(item)
          }}
          aria-pressed={duplicate?.workspaceId === item.workspaceId} onClick={() => {
            setPath(item.path); setName(item.title || item.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || item.path)
            edited.current = false; setDuplicate(item); created.current = undefined; setError('')
          }}><strong>{item.title || item.path}</strong><small>{item.path}</small>
            {uniqueHit && <small>{copy.enter}</small>}
          </button>)}
        </div>
      </section>}
      <form onSubmit={event => { event.preventDefault(); void submit(open) }}>
        <label className={css.field}>{t.name}<input value={name} maxLength={160} disabled={busy} onChange={event => { edited.current = true; setName(event.target.value) }} placeholder={t.name} /></label>
        <div className={css.field}>{t.folder}</div>
        <button type="button" className={css.folder} data-picked={!!path || undefined} disabled={busy || picking} onClick={() => void pick()} title={path || t.pick}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></svg>
          <strong>{picking ? t.picking : path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path : t.pick}</strong>
          <span>{path || t.hint}</span>
        </button>
        {path && <div className={css.folderActions}><button type="button" disabled={busy || picking} onClick={() => void pick()}>{t.change}</button><button type="button" disabled={busy || picking} onClick={() => { setPath(''); setDuplicate(undefined); created.current = undefined }}>{t.remove}</button></div>}
        {duplicate && <p role="status">{t.exists}：{duplicate.title || duplicate.path}</p>}
        {notice && <p role="alert" className={error || snapshot.state === 'error' ? css.error : undefined}>{notice}</p>}
        <footer><button type="button" disabled={busy || picking} onClick={onClose}>{t.cancel}</button><button className={css.primary} type="submit" disabled={busy || picking || !!blocked || (!open && (!name.trim() || !path))}>{busy ? t.busy : open ? t.open : t.title}</button></footer>
      </form>
    </div>
  </div>
}
