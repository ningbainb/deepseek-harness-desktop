import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { postLocalSearch, type IndexStatus, type KnowledgeMatch, type SessionMatch } from './local-search-api.ts'
import type { MemoryLocaleKey } from './locales.ts'
import styles from './memory.module.css'

type Translate = (key: MemoryLocaleKey) => string

let dialogOpen = false
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setDialogOpen(next: boolean): void {
  if (dialogOpen === next) return
  if (next && typeof document !== 'undefined'
    && Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'))
      .some(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')) return
  dialogOpen = next
  for (const listener of listeners) listener()
}

export function openQuickSearch(): void {
  setDialogOpen(true)
}

export function toggleQuickSearch(): void {
  setDialogOpen(!dialogOpen)
}

function SearchGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

function KnowledgeExcerpt({ t, hit }: { t: Translate; hit: KnowledgeMatch }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const source = [hit.path, ...(hit.headings?.length ? hit.headings : [hit.title])]
    .filter((part, index, parts) => part && part !== parts[index - 1]).join(' / ')
  useEffect(() => {
    if (copyState !== 'copied') return
    const timer = setTimeout(() => setCopyState('idle'), 1800)
    return () => clearTimeout(timer)
  }, [copyState])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hit.excerpt + '\n\n' + source)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }
  return (
    <li className={styles.knowledgeExcerpt}>
      <div className={styles.citationRow}>
        <strong>{source}</strong>
        <button type="button" className={styles.button} onClick={() => void copy()} aria-live="polite">
          {t(copyState === 'copied' ? 'search.copied' : 'search.copyCitation')}
        </button>
      </div>
      <p className={styles.quickHitExcerpt}>{hit.excerpt}</p>
      {copyState === 'failed' && <span className={styles.error} role="alert">{t('search.copyError')}</span>}
    </li>
  )
}

// This component is keyed by workspace and query so that a scope change
// immediately removes old excerpts, even before the next request starts.
function KnowledgeResults({ t, workspaceId, query }: { t: Translate; workspaceId: string; query: string }) {
  const [hits, setHits] = useState<KnowledgeMatch[] | null>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      void postLocalSearch<{ hits: KnowledgeMatch[] }>('knowledge', { workspaceId, query, limit: 8 }, signal)
        .then(result => { if (!signal.aborted) setHits(result.hits) })
        .catch(() => { if (!signal.aborted) setHits(null) })
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [workspaceId, query])
  if (hits === null) return <p className={styles.error} role="alert">{t('search.knowledgeError')}</p>
  if (!hits) return <p className={styles.muted} role="status">{t('search.kbSectionTitle')} · {t('settings.loading')}</p>
  if (!hits.length) return <p className={styles.muted}>{t('search.knowledgeEmpty')}</p>
  return (
    <details className={styles.knowledgeGroup} open>
      <summary>{t('search.kbSectionTitle')} · {hits.length}</summary>
      <ul className={styles.searchHits} aria-label={t('search.kbSectionTitle')}>
        {hits.map(hit => <KnowledgeExcerpt key={hit.id} hit={hit} t={t} />)}
      </ul>
    </details>
  )
}

type Destination = {
  kind: 'project' | 'session' | 'feature' | 'draft' | 'restore'
  id: string
  title: string
  detail: string
  open(active: () => boolean): Promise<boolean>
}

function HistoryHit({ hit, t, session }: { hit: SessionMatch; t: Translate; session?: Destination }) {
  return <>
    <div className={styles.quickHitHead}>
      <strong>{session?.title || hit.title || hit.sessionId}</strong>
      <span className={styles.muted}>{t('search.turn')} {hit.turn}</span>
    </div>
    <p className={styles.quickHitExcerpt}>{hit.excerpt}</p>
    <div className={styles.searchStatus}>
      {session?.detail && <span>{session.detail}</span>}
      {hit.reasons.map(reason => <span key={reason}>{t(('search.reason.' + reason) as MemoryLocaleKey)}</span>)}
    </div>
  </>
}

/** Optional Cordis service. The memory plugin still works without the desktop workspace UI. */
export interface WorkspaceSearch {
  find(query: string, workspaceId: string, draftsOnly: boolean): Destination[]
  getSnapshot(): number
  subscribe(listener: () => void): () => void
}

const noSubscribe = () => () => {}
const noVersion = () => 0
const destinationKeys = {
  project: 'search.project', session: 'search.session', feature: 'search.feature',
  draft: 'search.draft', restore: 'search.restore',
} as const

export function QuickSearchDialog({ t, onOpenSession, getWorkspaceSearch }: {
  t: Translate
  onOpenSession?: (sessionId: string) => void
  getWorkspaceSearch?: () => WorkspaceSearch | undefined
}) {
  const open = useSyncExternalStore(subscribe, () => dialogOpen, () => false)
  if (!open) return null
  return <SearchPanel t={t} onOpenSession={onOpenSession} navigation={getWorkspaceSearch?.()} />
}

function SearchPanel({ t, onOpenSession, navigation }: {
  t: Translate
  onOpenSession?: (sessionId: string) => void
  navigation?: WorkspaceSearch
}) {
  const revision = useSyncExternalStore(navigation?.subscribe ?? noSubscribe, navigation?.getSnapshot ?? noVersion)
  const dialog = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const pending = useRef(false)
  const selection = useRef(0)
  const [query, setQuery] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [drafts, setDrafts] = useState(false)
  const [openError, setOpenError] = useState(false)
  const [status, setStatus] = useState<IndexStatus>()
  const [hits, setHits] = useState<SessionMatch[]>()
  const [progress, setProgress] = useState<'idle' | 'loading' | 'indexing'>('idle')
  const [error, setError] = useState(false)
  const term = query.trim()
  const historyQuery = drafts ? '' : term
  const choices = useMemo(() => navigation?.find(term, workspaceId, drafts) ?? [],
    [navigation, term, workspaceId, drafts, revision])
  // Enrich the existing title button in place. Removing it when history arrives
  // would drop keyboard focus or change the first Enter target.
  const sessions = new Map(choices.filter(item => item.kind === 'session').map(item => [item.id, item]))
  const previews = new Map<string, SessionMatch>()
  const history = hits?.filter(hit => {
    if (!sessions.has(hit.sessionId) || previews.has(hit.sessionId)) return true
    previews.set(hit.sessionId, hit)
    return false
  })

  useEffect(() => {
    const node = dialog.current
    if (!node || node.open) return
    const previous = document.activeElement
    node.showModal()
    inputRef.current?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [])

  function clearResults() {
    selection.current++
    setOpenError(false)
    setHits(undefined)
    if (results.current) results.current.scrollTop = 0
  }

  async function choose(item: Destination | string) {
    if (pending.current) return
    const node = dialog.current
    const token = selection.current
    const active = () => token === selection.current && !!node?.isConnected && node.open && dialogOpen
    if (!active()) return
    pending.current = true
    setOpenError(false)
    try {
      let opened: boolean
      if (typeof item === 'string') {
        onOpenSession?.(item)
        opened = !!onOpenSession
      } else opened = await item.open(active)
      if (!active()) return
      if (opened) setDialogOpen(false)
      else setOpenError(true)
    } catch {
      if (active()) setOpenError(true)
    } finally {
      pending.current = false
    }
  }

  function navigate(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const input = event.target === inputRef.current
    if (event.key === 'Enter' && input && (drafts || term)) {
      event.preventDefault()
      results.current?.querySelector<HTMLButtonElement>('[data-dsh-quick-result]')?.click()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = Array.from(results.current?.querySelectorAll<HTMLButtonElement>('[data-dsh-quick-result]') ?? [])
    const index = rows.indexOf(event.target as HTMLButtonElement)
    if (!rows.length || (!input && index < 0)) return
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? index + 1 : input ? rows.length - 1 : index - 1
    const target = rows[next] ?? inputRef.current
    target?.focus()
  }

  useEffect(() => {
    const controller = new AbortController()
    void postLocalSearch<IndexStatus>('status', { workspaceId: workspaceId || undefined }, controller.signal)
      .then(next => { if (!controller.signal.aborted) setStatus(next) })
      .catch(() => {})
    return () => controller.abort()
  }, [workspaceId])

  useEffect(() => {
    setHits(undefined)
    setError(false)
    setProgress(historyQuery ? 'loading' : 'idle')
    if (!historyQuery) return
    const controller = new AbortController()
    const filter = { workspaceId: workspaceId || undefined }
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    const search = async (waitForIndex = false) => {
      try {
        if (waitForIndex) {
          const snapshot = await postLocalSearch<IndexStatus>('status', filter, signal)
          if (signal.aborted) return
          setStatus(snapshot)
          if (snapshot.indexing) {
            timer = setTimeout(() => { void search(true) }, 2500)
            return
          }
        }
        const result = await postLocalSearch<{ hits: SessionMatch[]; indexing: boolean }>('sessions', {
          ...filter, query: historyQuery, limit: 20,
        }, signal)
        if (signal.aborted) return
        setHits(result.hits)
        setProgress(result.indexing ? 'indexing' : 'idle')
        if (result.indexing) timer = setTimeout(() => { void search(true) }, 2500)
      } catch {
        if (signal.aborted) return
        setError(true)
        setProgress('idle')
      }
    }
    timer = setTimeout(() => { void search() }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [historyQuery, workspaceId])

  return (
    <dialog
      ref={dialog}
      className={styles.quickDialog}
      data-dsh-quick-search-dialog="true"
      aria-label={t('search.quickOpen')}
      onKeyDown={navigate}
      onClose={() => setDialogOpen(false)}
      onClick={event => {
        if (event.target === event.currentTarget) setDialogOpen(false)
      }}
    >
      <header className={styles.quickHeader}>
        <div className={styles.quickSearchBox}>
          <SearchGlyph />
          <input
            ref={inputRef}
            type="search"
            value={query}
            maxLength={1200}
            aria-label={t(drafts ? 'search.drafts' : 'search.history')}
            placeholder={t(drafts ? 'search.draftPlaceholder' : navigation ? 'search.allPlaceholder' : 'search.quickPlaceholder')}
            onChange={event => {
              if (event.target.value.trim() !== term) clearResults()
              setQuery(event.target.value)
            }}
          />
        </div>
        <button type="button" className={styles.button} onClick={() => setDialogOpen(false)}>
          {t('search.close')}
        </button>
      </header>
      <div className={styles.quickControls}>
        <select
          aria-label={t('settings.workspace')}
          value={workspaceId}
          onChange={event => { clearResults(); setWorkspaceId(event.target.value) }}
        >
          <option value="">{t('search.allWorkspaces')}</option>
          {status?.workspaces.map(ws => <option key={ws.id} value={ws.id}>{ws.title}</option>)}
        </select>
        {navigation && <button type="button" className={styles.draftFilter} data-dsh-quick-drafts=""
          aria-pressed={drafts} onClick={() => {
            setDrafts(!drafts)
            clearResults()
            setQuery('')
            inputRef.current?.focus()
          }}>{t('search.drafts')}</button>}
        {!drafts && status && (
          <div className={styles.searchStatus}>
            <span>{status.status.vectorCount > 0 ? `BM25 + ${t('search.vector')}` : 'BM25'}</span>
            <span>{t('search.sessionCount')} {status.status.counts.sessions}</span>
            <span>{t('search.chunkCount')} {status.status.counts.knowledge}</span>
          </div>
        )}
      </div>
      <div ref={results} className={styles.quickResults}>
        {openError && <p className={styles.error} role="alert">{t('search.openFailed')}</p>}
        {choices.length > 0 && <div className={styles.destinations} role="group" aria-label={t('search.shortcuts')}>
          {choices.map(item => {
            const hit = item.kind === 'session' && previews.get(item.id)
            return <button type="button" key={item.kind + ':' + item.id}
              data-dsh-quick-result={item.kind} className={hit ? styles.quickHitBtn : styles.destination}
              onClick={() => { void choose(item) }}>
              {hit ? <HistoryHit hit={hit} t={t} session={item} /> : <>
                {item.kind !== 'draft' && <span className={styles.destinationLabel}>{t(destinationKeys[item.kind])}</span>}
                <span className={styles.destinationText}>
                  <strong>{item.title || t('search.untitled')}</strong>
                  {item.detail && item.detail !== item.title && <small>{item.detail}</small>}
                </span>
              </>}
            </button>
          })}
        </div>}
        {drafts && !choices.length && <p className={styles.muted} role="status">{t(term ? 'search.noMatches' : 'search.emptyDrafts')}</p>}
        {!drafts && error && <p className={styles.error} role="alert">{t('search.unavailable')}</p>}
        {!drafts && !choices.length && !term && <p className={styles.muted}>{t(workspaceId ? 'search.quickScopedHint' : 'search.quickHint')}</p>}
        {historyQuery && (workspaceId
          ? <KnowledgeResults key={JSON.stringify([workspaceId, historyQuery])} t={t} workspaceId={workspaceId} query={historyQuery} />
          : !choices.length && <p className={styles.muted}>{t('search.quickScope')}</p>)}
        {!drafts && progress !== 'idle' && <p className={styles.muted} role="status">{t(progress === 'indexing' ? 'search.indexing' : 'settings.loading')}</p>}
        {historyQuery && !choices.length && progress === 'idle' && !error && hits && hits.length === 0 && (
          <p className={styles.muted} role="status">{t('search.noMatches')}</p>
        )}
        {!drafts && history && history.length > 0 && (
          <ul className={styles.searchHits} aria-label={t('search.history')}>
            {history.map(hit => (
              <li key={`${hit.sessionId}:${hit.seq}:${hit.excerpt}`}>
                <button
                  type="button"
                  data-dsh-quick-result="history"
                  className={styles.quickHitBtn}
                  onClick={() => { void choose(sessions.get(hit.sessionId) ?? hit.sessionId) }}
                >
                  <HistoryHit hit={hit} t={t} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  )
}

export function QuickSearchSidebarEntry({ wide, t, onOpenSession }: {
  wide: boolean
  t: Translate
  onOpenSession?: (sessionId: string) => void
}) {
  const label = t('search.quickOpen')
  return (
    <div className={styles.quickFooterWrap} data-wide={wide ? 'wide' : 'rail'} data-dsh-quick-search-entry="true">
      <button
        type="button"
        className={styles.quickFooterBtn}
        data-dsh-quick-search-trigger="true"
        aria-label={label}
        title={`${label} (Ctrl+K)`}
        onClick={() => openQuickSearch()}
      >
        <SearchGlyph />
        {wide && <span className={styles.quickFooterLabel}>{label}</span>}
        {wide && <span className={styles.quickShortcut}>Ctrl+K</span>}
      </button>
      <QuickSearchDialog t={t} onOpenSession={onOpenSession} />
    </div>
  )
}
