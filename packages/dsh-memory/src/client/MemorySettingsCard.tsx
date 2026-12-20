import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ConfigForm as SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  MAX_MEMORY_CONTENT_LENGTH,
  MAX_MEMORY_TAGS,
  type MemoryPublicItem,
  type MemoryScope,
} from '../core/schema.ts'
import { normalizeMemoryConfig, type MemoryConfig } from '../core/config.ts'
import { isMemoryReviewMode } from '../core/review-stats.ts'
import type { MemoryLocaleKey } from './locales.ts'
import styles from './memory.module.css'
import { MemoryEmptyArt } from './memory-empty-art.tsx'
import { MemoryActivityPanel } from './MemoryActivityPanel.tsx'
import { LocalSearchPanel } from './LocalSearchPanel.tsx'
import {
  filterMemoryItems, isMemoryItem, memoryExpiryDraft, memoryExpiryTimestamp, memoryRequestErrorCode,
  postMemoryJson, readSavedItems, readSuggestions, readMemorySource,
  type MemoryCatalog, type MemoryExpiryDraft, type MemorySourceEvidence, type PendingMemoryItem,
} from './settings-data.ts'

type CatalogState<T> = { status: 'loading' | 'error' } | { status: 'ready'; value: T }

const emptyCatalog: MemoryCatalog = { items: [], pending: [] }

interface Draft {
  id?: string
  scope: MemoryScope
  workspaceId: string
  sessionId: string
  content: string
  tags: string
  pinned: boolean
  expiry: MemoryExpiryDraft
  expectedUpdatedAt?: number
}

export type MemorySettingsCardProps = PropsRuntime<'web-ui.plugin.item'>
  & PropsLocale<'memory'>
  & {
    config: MemoryConfig
    settingsScope: SettingsScope<MemoryConfig>
    onOpenSession?: (sessionId: string) => void
  }

function emptyDraft(scope: MemoryScope = 'global'): Draft {
  return {
    scope,
    workspaceId: '',
    sessionId: '',
    content: '',
    tags: '',
    pinned: false,
    expiry: memoryExpiryDraft(),
  }
}

function draftOf(item: MemoryPublicItem): Draft {
  return {
    id: item.id,
    expectedUpdatedAt: item.updatedAt,
    scope: item.scope,
    workspaceId: item.workspaceId ?? '',
    sessionId: item.sessionId ?? '',
    content: item.content,
    tags: item.tags.join(', '),
    pinned: item.pinned,
    expiry: memoryExpiryDraft(item.expiresAt),
  }
}

function itemFromDraft(draft: Draft, expiresAt?: number): Record<string, unknown> | undefined {
  const content = draft.content.trim()
  if (content === '' || content.length > MAX_MEMORY_CONTENT_LENGTH) return undefined
  const tags = draft.tags.split(',').map(tag => tag.trim()).filter(Boolean)
  if (tags.length > MAX_MEMORY_TAGS) return undefined
  const body: Record<string, unknown> = {
    operation: 'save',
    ...(draft.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: draft.expectedUpdatedAt }),
    ...(draft.id === undefined ? {} : { id: draft.id }),
    scope: draft.scope,
    content,
    tags,
    pinned: draft.pinned,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  }
  if (draft.scope === 'workspace') {
    if (draft.workspaceId.trim() === '') return undefined
    body.workspaceId = draft.workspaceId.trim()
  } else if (draft.scope === 'session') {
    if (draft.sessionId.trim() === '') return undefined
    body.sessionId = draft.sessionId.trim()
  }
  return body
}

function errorMessage(code: unknown, t: (key: MemoryLocaleKey) => string): string {
  if (code === 'sensitive') return t('settings.errorSensitive')
  if (code === 'invalid' || code === 'invalid-target') return t('settings.errorInvalid')
  if (code === 'store-unavailable') return t('settings.errorStore')
  if (code === 'duplicate') return t('settings.duplicate')
  if (code === 'conflict') return t('settings.errorConflict')
  return t('settings.errorSave')
}

function retryableLoadError(reason: unknown): boolean {
  const code = memoryRequestErrorCode(reason)
  return code === 'scope-unavailable' || code === 'store-unavailable'
}

async function waitBeforeReload(attempt: number): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, Math.min(1_000, 150 * 2 ** attempt)))
}

export function MemorySettingsCard(props: MemorySettingsCardProps) {
  const { config, settingsScope, t } = props
  const settingsSnapshot = useSyncExternalStore(
    listener => settingsScope.subscribe(listener),
    () => settingsScope.getSnapshot(),
    () => settingsScope.getSnapshot(),
  )
  const liveConfig = useMemo(() => {
    try { return normalizeMemoryConfig(settingsSnapshot.value ?? config) } catch { return config }
  }, [config, settingsSnapshot.value])
  const dock = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('desktop-dock-setting')
  const [editorOpen, setEditorOpen] = useState(false)
  const [memoryTab, setMemoryTab] = useState<'items' | 'pending'>('items')
  const [cleanDraft, setCleanDraft] = useState(() => JSON.stringify(emptyDraft()))
  const [catalog, setCatalog] = useState<CatalogState<MemoryPublicItem[]>>({ status: 'loading' })
  const [review, setReview] = useState<CatalogState<Omit<MemoryCatalog, 'items'>>>({ status: 'loading' })
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [editorEvidence, setEditorEvidence] = useState<{ id: string; updatedAt: number; evidence: MemorySourceEvidence }>()
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [filter, setFilter] = useState('')
  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all')
  const [clearEntries, setClearEntries] = useState<MemoryPublicItem[] | null>(null)
  const [deleteRequested, setDeleteRequested] = useState(false)
  const [replacements, setReplacements] = useState<Record<string, string>>({})
  const [feedback, setFeedback] = useState<MemoryLocaleKey>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [expiryNow, setExpiryNow] = useState(Date.now)
  const pendingRead = useRef<AbortController>(undefined)
  const mounted = useRef(false)
  const content = useRef<HTMLTextAreaElement>(null)
  const expiryInput = useRef<HTMLInputElement>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  const panelId = useId()
  const expiryHelpId = panelId + '-expiry-help'
  const ready = catalog.status === 'ready'
  const items = ready ? catalog.value : emptyCatalog.items
  const reviewReady = ready && review.status === 'ready'
  const { pending, retainTurnSuggestions, reviewStats } = reviewReady ? review.value : emptyCatalog
  const mayWrite = ready && settingsSnapshot.writable && !saving
  const editorVisible = ready && editorOpen && memoryTab === 'items'
  const dirty = editorOpen && JSON.stringify(draft) !== cleanDraft
  const editedItem = editorVisible ? items.find(item => item.id === selectedId && item.updatedAt === draft.expectedUpdatedAt) : undefined
  const editedId = editedItem?.id
  const editedUpdatedAt = editedItem?.updatedAt
  const visibleEvidence = editorEvidence && editorEvidence.id === editedId && editorEvidence.updatedAt === editedUpdatedAt
    ? editorEvidence.evidence : undefined
  const { source: visibleSource, replacesUpdatedAt } = visibleEvidence ?? {}
  const documentLanguage = typeof document === 'undefined' ? '' : document.documentElement.lang
  const dateTimeFormatter = useMemo(() => {
    const format: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }
    try { return new Intl.DateTimeFormat(documentLanguage || undefined, format) }
    catch { return new Intl.DateTimeFormat(undefined, format) }
  }, [documentLanguage])

  useEffect(() => {
    if (!items.some(item => item.expiresAt !== undefined)) return
    let timer: number | undefined
    const refresh = () => {
      window.clearTimeout(timer)
      const now = Date.now()
      setExpiryNow(now)
      let next = Infinity
      for (const { expiresAt } of items) {
        if (expiresAt !== undefined && expiresAt > now) next = Math.min(next, expiresAt)
      }
      if (next !== Infinity) timer = window.setTimeout(refresh, Math.min(next - now, 2_147_483_647))
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [items])

  useEffect(() => {
    setEditorEvidence(undefined)
    if (editedId === undefined || editedUpdatedAt === undefined) return
    const read = new AbortController()
    void readMemorySource(editedId, editedUpdatedAt, read.signal).then(evidence => {
      if (!read.signal.aborted) setEditorEvidence({ id: editedId, updatedAt: editedUpdatedAt, evidence })
    }).catch(() => {})
    return () => read.abort()
  }, [editedId, editedUpdatedAt])

  useEffect(() => {
    if (!focusRequest) return
    content.current?.focus()
  }, [focusRequest])

  const load = useCallback((notice?: MemoryLocaleKey): void => {
    if (!mounted.current) return
    pendingRead.current?.abort()
    const read = new AbortController()
    pendingRead.current = read
    const { signal } = read
    setCatalog({ status: 'loading' })
    setClearEntries(null)
    setDeleteRequested(false)
    setReplacements({})
    setFeedback(undefined)
    setError(null)
    setReview({ status: 'loading' })
    // Reviewing source evidence can take much longer than reading saved items.
    // Each request has its own deadline including all startup retries.
    const run = async <T,>(fetchData: (request: AbortSignal) => Promise<T>, publish: (state: CatalogState<T>) => void) => {
      const request = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      for (let attempt = 0; !signal.aborted; attempt += 1) {
        try {
          request.throwIfAborted()
          const value = await fetchData(request)
          request.throwIfAborted()
          publish({ status: 'ready', value })
          return
        } catch (reason) {
          if (signal.aborted) return
          if (request.aborted || !retryableLoadError(reason) || attempt === 7) {
            publish({ status: 'error' })
            return
          }
          await waitBeforeReload(attempt)
        }
      }
    }
    void run(readSavedItems, state => {
      setCatalog(state)
      if (state.status === 'ready') setFeedback(notice)
    })
    void run(readSuggestions, setReview)
  }, [])

  useEffect(() => {
    mounted.current = true
    load()
    return () => {
      mounted.current = false
      pendingRead.current?.abort()
    }
  }, [load])

  const filtering = scopeFilter !== 'all' || filter.trim() !== ''
  const visibleItems = useMemo(() => filterMemoryItems(items, scopeFilter, filter), [filter, items, scopeFilter])
  const scopeCounts = useMemo(() => items.reduce((counts, item) => {
    counts[item.scope] += 1
    return counts
  }, { global: 0, workspace: 0, session: 0 }), [items])

  const confirmDraftReplacement = (): boolean => !dirty || window.confirm(t('settings.discardDraft'))

  const select = (item: MemoryPublicItem): void => {
    if (!ready || saving) return
    const reselectingDraft = dirty && item.id === selectedId
    if (!reselectingDraft && !confirmDraftReplacement()) return
    setMemoryTab('items')
    setFocusRequest(current => current + 1)
    if (reselectingDraft) return
    setEditorOpen(true)
    const entry = draftOf(item)
    setCleanDraft(JSON.stringify(entry))
    setSelectedId(item.id)
    setDraft(entry)
    setDeleteRequested(false)
    setSaved(false)
    setError(null)
  }

  const create = (): void => {
    if (!mayWrite || !confirmDraftReplacement()) return
    const entry = emptyDraft(scopeFilter === 'all' ? 'global' : scopeFilter)
    setEditorOpen(true)
    setCleanDraft(JSON.stringify(entry))
    setSelectedId(undefined)
    setDraft(entry)
    setDeleteRequested(false)
    setSaved(false)
    setError(null)
    setFocusRequest(current => current + 1)
  }

  const saveConfig = (next: boolean, key: 'enabled' | 'suggestAfterTurns' = 'enabled'): void => {
    if (saving || !settingsSnapshot.writable) return
    setSaving(true)
    setSaved(false)
    setError(null)
    void (async () => {
      try {
        if (!await settingsScope.set(key, next)) throw new Error('memory setting not accepted')
        if (mounted.current) setSaved(true)
      } catch {
        if (mounted.current) setError(t('settings.errorSave'))
      } finally {
        if (mounted.current) setSaving(false)
      }
    })()
  }

  const mutate = (path: string, body: unknown, onSuccess: (value: Record<string, unknown>) => void,
    notice?: MemoryLocaleKey | ((value: Record<string, unknown>) => MemoryLocaleKey)): void => {
    if (!mayWrite) return
    setSaving(true)
    setSaved(false)
    setError(null)
    void (async () => {
      try {
        const value = await postMemoryJson(path, body)
        if (!mounted.current) return
        onSuccess(value)
        load(typeof notice === 'function' ? notice(value) : notice)
      } catch (reason) {
        if (mounted.current) setError(errorMessage(memoryRequestErrorCode(reason), t))
      } finally {
        if (mounted.current) setSaving(false)
      }
    })()
  }

  const save = (): void => {
    const expiresAt = memoryExpiryTimestamp(draft.expiry)
    if (expiresAt === null || expiryInput.current?.validity.badInput) {
      setError(t('settings.errorExpiry'))
      expiryInput.current?.focus()
      return
    }
    const body = itemFromDraft(draft, expiresAt)
    if (body === undefined) {
      setError(t('settings.errorInvalid'))
      return
    }
    mutate('/api/dsh-memory/items', body, value => {
      if (!isMemoryItem(value.item)) throw new Error('invalid memory response')
      const next = draftOf(value.item)
      setSelectedId(value.item.id)
      setDraft(next)
      setCleanDraft(JSON.stringify(next))
      setSaved(true)
    })
  }

  const discardDraft = (): void => {
    setSelectedId(undefined)
    setDraft(emptyDraft())
    setCleanDraft(JSON.stringify(emptyDraft()))
    setDeleteRequested(false)
    setEditorOpen(false)
  }

  const remove = (): void => {
    if (!selectedId || !deleteRequested) return
    mutate('/api/dsh-memory/items', { operation: 'remove', id: selectedId, expectedUpdatedAt: draft.expectedUpdatedAt }, discardDraft, 'settings.removed')
  }

  const clear = (): void => {
    if (!clearEntries) return
    mutate('/api/dsh-memory/items', { operation: 'clear', entries: clearEntries.map(item => ({ id: item.id, updatedAt: item.updatedAt })) }, discardDraft, 'settings.removed')
  }

  const confirm = (entry: PendingMemoryItem): void => {
    const replacement = items.find(item => item.id === replacements[entry.id])
    mutate('/api/dsh-memory/pending/' + encodeURIComponent(entry.id), { operation: 'confirm', ...(replacement ? { replaceId: replacement.id, expectedUpdatedAt: replacement.updatedAt } : {}) }, () => {}, 'settings.confirmed')
  }

  const confirmAllPending = (): void => {
    if (!mayWrite || pending.length === 0) return
    setSaving(true)
    setError(null)
    setFeedback(undefined)
    void (async () => {
      try {
        for (const entry of pending) {
          await postMemoryJson('/api/dsh-memory/pending/' + encodeURIComponent(entry.id), { operation: 'confirm' })
        }
        if (mounted.current) load('settings.confirmed')
      } catch (reason) {
        if (mounted.current) setError(errorMessage(memoryRequestErrorCode(reason), t))
      } finally {
        if (mounted.current) setSaving(false)
      }
    })()
  }

  const reject = (entry: PendingMemoryItem): void => {
    mutate('/api/dsh-memory/pending/' + encodeURIComponent(entry.id), { operation: 'cancel' }, () => {}, 'settings.dismissed')
  }

  const requestReload = (): void => load('settings.refreshed')
  const selectMemoryTab = (tab: 'items' | 'pending'): void => {
    setMemoryTab(tab)
    if (tab === 'pending' && memoryTab !== tab && !saving && catalog.status !== 'loading' && review.status !== 'loading') load()
  }
  const activityStatus = saving ? 'settings.saving' : dirty ? 'settings.unsaved' : saved ? 'settings.saved' : undefined
  const expiryText = (expiresAt?: number): string | undefined => {
    if (expiresAt === undefined) return undefined
    if (expiresAt <= expiryNow) return t('settings.expired')
    if (Number.isNaN(new Date(expiresAt).getTime())) return t('settings.expiryScheduled')
    return t('settings.expiresOn', { date: dateTimeFormatter.format(expiresAt) })
  }
  const activeStatus = memoryTab === 'pending' && ready ? review.status : catalog.status
  const readStatus = activeStatus === 'loading'
    ? <p className={styles.muted} role="status">{t('settings.loading')}</p>
    : activeStatus === 'error'
      ? <p className={styles.error} role="alert">{t('settings.errorLoad')}</p>
      : null

  return (
    <section className={styles.card} data-memory-card="true" data-dock-owner="memory" data-dock-dirty={dirty}>
      <header className={styles.header}>
        <div>
          <h3 className={styles.title}>{t('settings.title')}</h3>
          <p className={styles.description}>{t('settings.description')}</p>
        </div>
        {activityStatus && <span className={activityStatus === 'settings.saved' ? styles.badgeSaved : styles.badge} role="status">{t(activityStatus)}</span>}
      </header>
      {saved && !dirty && selectedId && <p className={styles.muted}>{t('settings.savedTo')} {t(`settings.${draft.scope}`)}</p>}
      {feedback && <p className={styles.muted} role="status">{t(feedback)}</p>}
      {settingsSnapshot.status !== 'loading' && !settingsSnapshot.writable && <p className={styles.notice} role="status">{t('settings.readonly')}</p>}
      {ready && settingsSnapshot.status === 'loading' && <p className={styles.muted} role="status">{t('settings.loading')}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}

      <div className={styles.enableRow}>
        <label className={styles.settingRow}>
          <span className={styles.settingCopy}>
            <span className={styles.settingTitle}>{t('settings.enabled')}</span>
            <span className={styles.settingDesc}>{t('settings.ownerNotice')}</span>
          </span>
          <input className={styles.switchInput} type="checkbox" aria-label={t('settings.enabled')} checked={liveConfig.enabled} disabled={!settingsSnapshot.writable || saving} onChange={event => saveConfig(event.target.checked)} />
        </label>
        <label className={styles.settingRow}>
          <span className={styles.settingCopy}>
            <span className={styles.settingTitle}>{t('search.passiveSuggestions')}</span>
          </span>
          <input className={styles.switchInput} type="checkbox" aria-label={t('search.passiveSuggestions')} checked={liveConfig.suggestAfterTurns === true}
            disabled={!liveConfig.enabled || !settingsSnapshot.writable || saving}
            onChange={event => saveConfig(event.target.checked, 'suggestAfterTurns')} />
        </label>
        {retainTurnSuggestions !== undefined && (
          <label className={styles.settingRow}>
            <span className={styles.settingCopy}>
              <span className={styles.settingTitle}>{t('settings.retainTurnSuggestions')}</span>
              <span className={styles.settingDesc}>{t('settings.retainTurnSuggestionsNotice')}</span>
            </span>
            <input className={styles.switchInput} type="checkbox" aria-label={t('settings.retainTurnSuggestions')} checked={retainTurnSuggestions}
              disabled={!mayWrite || !retainTurnSuggestions && (!liveConfig.enabled || !liveConfig.suggestAfterTurns)}
              onChange={event => mutate('/api/dsh-memory/pending', { operation: 'retain-turn-suggestions', enabled: event.target.checked }, () => {})} />
          </label>
        )}
        {reviewStats && (
          <label className={styles.settingRow}>
            <span className={styles.settingCopy}>
              <span className={styles.settingTitle}>{t('settings.localMemoryReview')}</span>
              <span className={styles.settingDesc}>
                {t('settings.localMemoryReviewNotice')}
                {reviewStats.mode !== 'off' && ` · ${t('settings.reviewConfirmed')} ${reviewStats.confirmed} · ${t('settings.reviewDismissed')} ${reviewStats.dismissed}`}
              </span>
            </span>
            <select
              className={styles.compactSelect}
              aria-label={t('settings.localMemoryReview')}
              value={reviewStats.mode}
              disabled={!mayWrite}
              onChange={event => {
                const mode = event.target.value
                if (isMemoryReviewMode(mode)) mutate('/api/dsh-memory/review-stats', { mode, revision: reviewStats.revision }, () => {})
              }}
            >
              <option value="off">{t('settings.reviewOff')}</option>
              <option value="active">{t('settings.reviewActive')}</option>
              <option value="paused">{t('settings.reviewPaused')}</option>
            </select>
          </label>
        )}
      </div>

      <div className={styles.tabsRow}>
        <div className={styles.tabs} role="tablist" aria-label={t('settings.title')} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 'items' : event.key === 'End' ? 'pending' : memoryTab === 'items' ? 'pending' : 'items'
          selectMemoryTab(next)
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next === 'items' ? 0 : 1]?.focus()
        }}>
          <button type="button" id={panelId + '-items-tab'} role="tab" aria-controls={panelId + '-items'} tabIndex={memoryTab === 'items' ? 0 : -1} aria-selected={memoryTab === 'items'} onClick={() => setMemoryTab('items')}>
            {t('settings.items')}{ready && ` · ${items.length}`}
          </button>
          <button type="button" id={panelId + '-pending-tab'} role="tab" aria-controls={panelId + '-pending'} tabIndex={memoryTab === 'pending' ? 0 : -1} aria-selected={memoryTab === 'pending'} onClick={() => selectMemoryTab('pending')}>
            {t('settings.pending')}
            {reviewReady && pending.length > 0
              ? <span className={styles.pendingCountPill}>{pending.length}</span>
              : reviewReady && ` · 0`}
          </button>
        </div>
        <div className={styles.tabsActions}>
          <button type="button" className={styles.ghostButton} disabled={saving || catalog.status === 'loading'} onClick={requestReload}>{t('settings.reload')}</button>
          {memoryTab === 'items' && <button type="button" className={styles.primary} disabled={!mayWrite} onClick={create}>{t('settings.new')}</button>}
        </div>
      </div>

      <section className={styles.section} id={panelId + '-items'} role="tabpanel" aria-labelledby={panelId + '-items-tab'} hidden={memoryTab !== 'items'}>
        {readStatus}
        {ready && items.length === 0 && pending.length > 0 && (
          <div className={styles.pendingBanner} role="status">
            <span>{t('settings.pendingPrompt', { count: pending.length })}</span>
            <button type="button" className={styles.primary} onClick={() => selectMemoryTab('pending')}>{t('settings.reviewPendingNow')}</button>
          </div>
        )}
        {ready && <div className={styles.filterRow}>
          <div className={styles.searchWrap}>
            <svg className={styles.searchIcon} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" />
            </svg>
            <input type="search" value={filter} onChange={event => { setFilter(event.target.value); setClearEntries(null) }} placeholder={t('settings.searchPlaceholder')} aria-label={t('settings.search')} />
          </div>
          <select className={styles.scopeFilter} aria-label={t('settings.scopeFilter')} value={scopeFilter} onChange={event => { setScopeFilter(event.target.value as typeof scopeFilter); setClearEntries(null) }}>
            {(['all', 'global', 'workspace', 'session'] as const).map(scope => <option key={scope} value={scope}>{t(`settings.${scope}`)} · {scope === 'all' ? items.length : scopeCounts[scope]}</option>)}
          </select>
          {filtering && <button type="button" className={styles.button} onClick={() => { setFilter(''); setScopeFilter('all'); setClearEntries(null) }}>{t('settings.resetFilter')}</button>}
        </div>}
        {ready && visibleItems.length === 0 && (
          <div className={styles.emptyState} data-dsh-memory-empty={items.length === 0 ? 'items' : 'results'}>
            <MemoryEmptyArt className={styles.emptyArt} variant={items.length === 0 ? 'empty' : 'search'} />
            <p className={styles.emptyText}>{t(items.length === 0 ? 'settings.noItems' : 'settings.noResults')}</p>
            {items.length === 0 ? (
              mayWrite && <button type="button" className={styles.primary} onClick={create}>{t('settings.newMemory')}</button>
            ) : (
              <button type="button" className={styles.button} onClick={() => { setFilter(''); setScopeFilter('all'); setClearEntries(null) }}>{t('settings.resetFilter')}</button>
            )}
          </div>
        )}
        {visibleItems.length > 0 && <ul className={styles.itemList} aria-label={t('settings.items')}>
          {visibleItems.map(item => {
            const expiryLabel = expiryText(item.expiresAt)
            const expired = item.expiresAt !== undefined && item.expiresAt <= expiryNow
            return (
              <li key={item.id}>
                <button type="button" disabled={saving} aria-pressed={item.id === selectedId} className={item.id === selectedId ? styles.itemSelected : styles.item} onClick={() => select(item)}>
                  <span className={styles.itemContent}>{item.content}</span>
                  <span className={styles.itemMetaRow}>
                    <span className={styles.metaPill}>{t(`settings.${item.scope}`)}</span>
                    {(item.workspaceId ?? item.sessionId) && <span className={styles.metaPillMuted}>{item.workspaceId ?? item.sessionId}</span>}
                    {item.pinned && <span className={styles.metaPillAccent}>{t('settings.pinned')}</span>}
                    {item.source === 'confirmed-suggestion' && <span className={styles.metaPillMuted}>{t('settings.sourceSuggested')}</span>}
                    {expiryLabel && <span className={expired ? styles.metaPillDanger : styles.metaPillWarn}>{expiryLabel}</span>}
                    {item.tags.map(tag => <span key={tag} className={styles.metaPillTag}>#{tag}</span>)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>}
        {ready && (
          <div className={styles.listFooter}>
            <span className={styles.listCount} role="status">{filtering ? `${visibleItems.length} / ${items.length}` : items.length} {t('settings.count')}</span>
            {visibleItems.length > 0 && (
              <button type="button" className={styles.subtleDangerLink} disabled={!mayWrite} onClick={() => { setDeleteRequested(false); setClearEntries([...visibleItems]) }}>{t('settings.clearVisible')}</button>
            )}
          </div>
        )}
        {clearEntries && <div className={styles.notice} role="alert"><p>{t('settings.clearConfirm')} {clearEntries.length} {t('settings.count')}</p><div className={styles.actions}><button type="button" className={styles.button} onClick={() => setClearEntries(null)}>{t('settings.cancelAction')}</button><button type="button" className={styles.danger} disabled={!mayWrite} onClick={clear}>{t('settings.confirmDelete')}</button></div></div>}
      </section>

      <section className={styles.section} id={panelId + '-pending'} role="tabpanel" aria-labelledby={panelId + '-pending-tab'} hidden={memoryTab !== 'pending'}>
        {reviewReady && pending.length >= 2 && (
          <div className={styles.pendingToolbar}>
            <span className={styles.muted}>{t(retainTurnSuggestions ? 'settings.retainedPendingHint' : 'settings.pendingHint')}</span>
            <button type="button" className={styles.primary} disabled={!mayWrite} onClick={confirmAllPending}>{t('settings.confirmAll')}</button>
          </div>
        )}
        {readStatus}
        {reviewReady && pending.length === 0 && (
          <div className={styles.emptyState} data-dsh-memory-empty="pending">
            <MemoryEmptyArt className={styles.emptyArt} variant="pending" />
            <p className={styles.emptyText}>{t('settings.noPending')}</p>
          </div>
        )}
        {reviewReady && pending.length === 1 && <p className={styles.muted}>{t(retainTurnSuggestions ? 'settings.retainedPendingHint' : 'settings.pendingHint')}</p>}
        <div className={styles.pendingList}>
          {pending.map(entry => {
            const scopeMatches = items.filter(item => item.scope === entry.item.scope && item.workspaceId === entry.item.workspaceId && item.sessionId === entry.item.sessionId)
            return <article className={styles.pendingItem} key={entry.id}>
              <p className={styles.pendingContent}>{entry.item.content}</p>
              <p className={styles.notice}>{t('settings.suggestion')} {t(('settings.' + entry.item.scope) as MemoryLocaleKey)} · {new Date(entry.createdAt).toLocaleString()}</p>
              {scopeMatches.length > 0 && <label className={styles.field}><span>{t('settings.replacement')}</span><select value={replacements[entry.id] ?? ''} onChange={event => setReplacements(current => ({ ...current, [entry.id]: event.target.value }))}><option value="">{t('settings.newMemory')}</option>{scopeMatches.map(item => <option key={item.id} value={item.id}>{t('settings.replaceMemory')}: {item.content.slice(0, 80)}</option>)}</select></label>}
              {replacements[entry.id] && <blockquote className={styles.pendingQuote}>{items.find(item => item.id === replacements[entry.id])?.content}</blockquote>}
              <div className={styles.actions}>
                <button type="button" className={styles.primary} disabled={!mayWrite} onClick={() => confirm(entry)}>{t('settings.confirm')}</button>
                <button type="button" className={styles.button} disabled={!mayWrite} onClick={() => reject(entry)}>{t('settings.reject')}</button>
              </div>
            </article>
          })}
        </div>
      </section>

      <section className={styles.editor} hidden={!editorVisible}>
        <header className={styles.sectionHeader}><strong>{selectedId === undefined ? t('settings.newMemory') : t('settings.edit')}</strong></header>
        {(selectedId || replacesUpdatedAt !== undefined || visibleSource) && <div className={styles.provenanceBar}>
          {selectedId && <span>{t('settings.updated')} {new Date(draft.expectedUpdatedAt ?? 0).toLocaleString()}</span>}
          {replacesUpdatedAt !== undefined && <span data-memory-replaces-version="true">{
            Number.isNaN(new Date(replacesUpdatedAt).getTime()) ? t('settings.replacesPreviousVersion')
              : t('settings.replacesVersion', { date: dateTimeFormatter.format(replacesUpdatedAt) })
          }</span>}
          {visibleSource && <>
            <span>{t('settings.turnSource')} {new Date(visibleSource.time).toLocaleString()} · {t('settings.sourceEvent')} {visibleSource.seq}</span>
            {props.onOpenSession && <button type="button" className={styles.button} onClick={() => props.onOpenSession?.(visibleSource.sessionId)}>{t('settings.openTurnSession')}</button>}
          </>}
        </div>}
        <label className={styles.field}><span>{t('settings.scope')}</span><select value={draft.scope} disabled={saving || !settingsSnapshot.writable} onChange={event => setDraft(current => ({ ...current, scope: event.target.value as MemoryScope }))}><option value="global">{t('settings.global')}</option><option value="workspace">{t('settings.workspace')}</option><option value="session">{t('settings.session')}</option></select></label>
        {draft.scope === 'workspace' && <label className={styles.field}><span>{t('settings.workspaceId')}</span><input value={draft.workspaceId} maxLength={128} disabled={saving || !settingsSnapshot.writable} onChange={event => setDraft(current => ({ ...current, workspaceId: event.target.value }))} /></label>}
        {draft.scope === 'session' && <label className={styles.field}><span>{t('settings.sessionId')}</span><input value={draft.sessionId} maxLength={128} disabled={saving || !settingsSnapshot.writable} onChange={event => setDraft(current => ({ ...current, sessionId: event.target.value }))} /></label>}
        <label className={styles.field}><span>{t('settings.content')}</span><textarea ref={content} value={draft.content} maxLength={MAX_MEMORY_CONTENT_LENGTH} placeholder={t('settings.contentPlaceholder')} disabled={!mayWrite} onChange={event => setDraft(current => ({ ...current, content: event.target.value }))} /><span className={styles.counter}>{draft.content.length} / {MAX_MEMORY_CONTENT_LENGTH}</span></label>
        <details className={styles.details} data-memory-advanced="true"><summary>{t('settings.advanced')}</summary>
        <p className={styles.muted}>{t('settings.targetHint')}</p>
        <label className={styles.field}><span>{t('settings.tags')}</span><input value={draft.tags} disabled={saving || !settingsSnapshot.writable} onChange={event => setDraft(current => ({ ...current, tags: event.target.value }))} /></label>
        <label className={styles.toggle}><input type="checkbox" checked={draft.pinned} disabled={saving || !settingsSnapshot.writable} onChange={event => setDraft(current => ({ ...current, pinned: event.target.checked }))} />{t('settings.pinned')}</label>
        <label className={styles.field}>
          <span>{t('settings.expiresAt')}</span>
          <input ref={expiryInput} type="datetime-local" step={60} aria-describedby={expiryHelpId} value={draft.expiry.value}
            disabled={!mayWrite} onChange={event => setDraft(current => ({ ...current, expiry: { ...current.expiry, value: event.target.value } }))} />
        </label>
        <p id={expiryHelpId} className={styles.muted}>{t(draft.expiry.saved?.value === '' && draft.expiry.value === ''
          ? 'settings.expiryOutsideCalendar' : 'settings.expiryHint')}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.button} disabled={!mayWrite || (!draft.expiry.value && draft.expiry.saved === undefined)}
            onClick={() => setDraft(current => ({ ...current, expiry: memoryExpiryDraft() }))}>{t('settings.clearExpiry')}</button>
        </div>
        </details>
        {deleteRequested && <div className={styles.notice} role="alert"><p>{t('settings.deleteConfirm')}</p><div className={styles.actions}><button type="button" className={styles.button} disabled={saving} onClick={() => setDeleteRequested(false)}>{t('settings.cancelAction')}</button><button type="button" className={styles.danger} disabled={!mayWrite} onClick={remove}>{t('settings.confirmDelete')}</button></div></div>}
        <footer className={styles.actions} data-dock-save-bar={dock || undefined}>
          {selectedId !== undefined && <button type="button" className={styles.danger} disabled={!mayWrite || deleteRequested} onClick={() => { setClearEntries(null); setDeleteRequested(true) }}>{t('settings.delete')}</button>}
          <button type="button" className={styles.button} disabled={saving} onClick={discardDraft}>{t('settings.cancel')}</button>
          <button type="button" className={styles.primary} data-dock-save="true" disabled={!mayWrite} onClick={save}>{saving ? t('settings.saving') : t('settings.save')}</button>
        </footer>
      </section>
      <MemoryActivityPanel t={t} enabled={liveConfig.enabled} onEdit={select} />
      <LocalSearchPanel t={t} onOpenSession={props.onOpenSession} onSuggest={sessionId => {
        mutate('/api/dsh-memory/pending?sessionId=' + encodeURIComponent(sessionId), { operation: 'suggest-turn' }, () => {
          setMemoryTab('pending')
        }, value => value.suggested === true ? 'search.suggestionReady' : 'search.suggestionEmpty')
      }} />
    </section>
  )
}

