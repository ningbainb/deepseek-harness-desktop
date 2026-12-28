import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import type { Context, PropsRuntime } from './settings-sdk-adapter.ts'
import { workspaceSessions } from './project-list.ts'
import type { WebUIPluginsKey } from './locales.ts'
import { conversationKey, storedDraft, workspaceNavigation } from './workspace-navigation.ts'
import css from './session-draft-indicator.module.css'

type Dock = PropsRuntime<'conversation.input.dock'>
type SessionId = PropsRuntime<'sidebar.session.row.trailing'>['sessionId']
type Row = { sessionId: SessionId; t: (key: WebUIPluginsKey) => string }
type Entry = { key: number; visible: boolean; unsubscribe?: () => void }

const limit = 64
const hasDraft = (input: Dock['input']) => input.attachmentIds.length > 0 || /\S/u.test(input.draft)

function Pen({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.35" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" focusable="false">
    <path d="m2 14 1-4 7.5-7.5a2.12 2.12 0 0 1 3 3L6 13l-4 1Zm7.5-10.5 3 3" />
  </svg>
}

/** One index per Web UI. Rows never acquire a Session or read its conversation. */
export function installSessionDraftIndicator(ctx: Context) {
  const drafts = new Map<SessionId, Entry>()
  const listeners = new Map<SessionId, Set<() => void>>()
  const hero = new Set<() => void>()
  let revision = 0
  let nextKey = 0
  let disposed = false
  let navigation: ReturnType<typeof workspaceNavigation> | undefined
  let pendingVisit: SessionId | undefined

  // Either list can become ready after the composer mounted. Only the still
  // mounted session can complete a pending visit.
  function flushVisit() {
    if (pendingVisit && navigation?.visit(pendingVisit)) pendingVisit = undefined
  }

  function updateHero() {
    revision++
    for (const listener of hero) listener()
  }

  function subscribeHero(listener: () => void) {
    hero.add(listener)
    const off = ctx.get('workspaces', false)?.list.subscribe(updateHero)
    return () => { hero.delete(listener); off?.() }
  }

  function notify(id: SessionId) {
    listeners.get(id)?.forEach(listener => listener())
  }

  function forget(id: SessionId) {
    const entry = drafts.get(id)
    if (!entry) return
    drafts.delete(id)
    entry.unsubscribe?.()
    if (entry.visible) notify(id)
    updateHero()
  }

  function refresh() {
    flushVisit()
    if (!drafts.size) {
      if (hero.size) updateHero()
      return
    }
    const { phase, byId } = ctx.sessions.list.getSnapshot()
    for (const [id, entry] of drafts) {
      const session = byId[id]
      if (!session && phase === 'ready') {
        forget(id)
        continue
      }
      // Text drafts outlive the SDK's borrowed input store. Drop the listener
      // when its owning scope ends, keeping only the last observed presence.
      if (entry.unsubscribe && !Object.values(session?.retainedBy ?? {}).some(count => count > 0)) {
        entry.unsubscribe()
        entry.unsubscribe = undefined
      }
      const visible = phase === 'ready' && !!session && !session.retainedBy.mainView
      if (entry.visible !== visible) {
        entry.visible = visible
        notify(id)
      }
    }
    updateHero()
  }

  function remember(id: SessionId) {
    if (disposed) return
    const previous = drafts.get(id)
    previous?.unsubscribe?.()
    drafts.delete(id)
    if (drafts.size >= limit) forget(drafts.keys().next().value!)
    const entry: Entry = { key: ++nextKey, visible: previous?.visible ?? false }
    drafts.set(id, entry)
    refresh()

    // Borrow only the already mounted composer. While it is on screen,
    // useInput owns the only subscription and selects one boolean.
    const scope = ctx.sessions.scope(id)
    if (!scope) return
    const state = ctx.conversation.input.for(scope).state
    return () => {
      if (drafts.get(id) !== entry) return
      const check = () => {
        if (drafts.get(id) === entry && !hasDraft(state.getSnapshot())) forget(id)
      }
      // A submit can settle after navigation. Follow it only while the SDK
      // still owns this exact scope. Never open a session or retain a reference.
      check()
      if (drafts.get(id) === entry && ctx.sessions.scope(id) === scope) {
        entry.unsubscribe = state.subscribe(check)
        refresh()
      }
    }
  }

  function ObserveDraft({ sessionId, useInput }: Pick<Dock, 'sessionId' | 'useInput'>) {
    const present = useInput(hasDraft)
    useLayoutEffect(() => {
      pendingVisit = sessionId as SessionId
      flushVisit()
      updateHero()
      return () => { if (pendingVisit === sessionId) pendingVisit = undefined }
    }, [sessionId])
    useLayoutEffect(() => {
      if (present) return remember(sessionId as SessionId)
      forget(sessionId as SessionId)
    }, [sessionId, present])
    return null
  }

  function useVisible(id: SessionId) {
    const subscribe = useCallback((listener: () => void) => {
      if (disposed) return () => {}
      const group = listeners.get(id) ?? new Set<() => void>()
      listeners.set(id, group)
      group.add(listener)
      return () => {
        group.delete(listener)
        if (!group.size) listeners.delete(id)
      }
    }, [id])
    return useSyncExternalStore(subscribe, () => drafts.get(id)?.visible === true)
  }

  function DraftMark({ sessionId, t }: Row) {
    if (!useVisible(sessionId)) return null
    const hint = t('sessionDraftHint')
    return <span className={css.mark} data-dsh-session-draft="" role="img" aria-label={hint} title={hint}>
      <Pen />
      <span className={css.label}>{t('sessionDraft')}</span>
    </span>
  }

  function DraftHint({ sessionId, t }: Row) {
    return useVisible(sessionId) ? <span className={css.hint}>{t('sessionDraftHint')}</span> : null
  }

  // Only offer local drafts while the current input is empty.
  // Map order is the last local editing order, independent of remote activity.
  function recent(from: SessionId) {
    if (disposed || drafts.has(from) || (!drafts.size && !navigation)) return
    const workspaces = ctx.get('workspaces', false)
    const uiWorkspace = ctx.get('uiWorkspace', false)
    if (!workspaces || !uiWorkspace) return
    const index = workspaceSessions({ sessions: ctx.sessions, workspaces, uiWorkspace })
    if (index?.main?.row.id !== from) return
    const workspace = index.main.project.workspaceId
    const candidates = []
    for (const [id, entry] of drafts) {
      const item = index.sessions.get(id)
      if (!entry.visible || item?.project.workspaceId !== workspace) continue
      const title = item.row.title?.trim()
      candidates.push({ id, entry, workspace, title: title && title !== id ? title.slice(0, 120) : '' })
    }
    return candidates.reverse()
  }

  function ResumeDraft({ sessionId, t }: Row) {
    useSyncExternalStore(subscribeHero, () => revision)
    const choices = recent(sessionId)
    const target = choices?.[0]
    if (!target) {
      const previous = choices && navigation?.find('', '', false)[0]
      if (!previous || drafts.has(sessionId)) return null
      const label = t('restoreWork')
      const title = [label, previous.detail, previous.title].filter(Boolean).join(' · ')
      return <button type="button" className={css.resume} data-dsh-restore-work="" title={title}
        aria-label={title} onClick={() => {
          const scope = ctx.sessions.scope(sessionId)
          if (!scope || hasDraft(ctx.conversation.input.for(scope).state.getSnapshot())) return
          void previous.open().catch(updateHero)
        }}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 3v4h4M2.2 6.6A6 6 0 1 1 3 11M8 5v3l2 1" />
        </svg>
        <span>{label}</span>
      </button>
    }
    const title = target.title
    const label = t('resumeDraft')
    function open(choice: NonNullable<typeof target>, latest = false) {
      const fresh = recent(sessionId)
      const next = latest ? fresh?.[0] : fresh?.find(item => item.entry === choice.entry)
      if (next?.entry !== choice.entry || next.workspace !== choice.workspace) return
      const scope = ctx.sessions.scope(sessionId)
      if (!scope || hasDraft(ctx.conversation.input.for(scope).state.getSnapshot())) return
      ctx.get('uiWorkspace', false)?.openSession(choice.id)
    }
    const resume = <button type="button" className={css.resume} data-dsh-resume-draft=""
      title={title ? t('resumeDraftHint') + ' · ' + title : t('resumeDraftHint')}
      aria-label={title ? label + ' · ' + title : label}
      onClick={() => open(target, true)}>
      <Pen size={14} /><span>{label}</span>
    </button>
    if (!choices || choices.length === 1) return resume
    return <div className={css.group}>
      {resume}
      <select className={css.choose} data-dsh-draft-picker="" value=""
        aria-label={t('chooseDraft')} title={t('chooseDraft')}
        onChange={event => {
          const key = Number(event.currentTarget.value)
          const choice = choices.find(item => item.entry.key === key)
          if (choice) open(choice)
        }}>
        <option value="" disabled hidden>{choices.length}</option>
        {choices.map(({ title, entry }, index) => <option key={entry.key} value={entry.key}>
          {index + 1}. {title || t('sessionDraft')}
        </option>)}
      </select>
    </div>
  }

  // The optional search consumer shares this exact window's draft markers.
  // Neither the search extension nor a sidebar row needs to retain another session.
  ctx.inject?.(['workspaces', 'uiWorkspace'], scope => {
    const index = workspaceNavigation(scope, drafts, () => scope.locale.getSnapshot().active.startsWith('en'))
    navigation = index
    scope.provide('workspaceQuickSearch', {
      find: index.find,
      getSnapshot: () => revision,
      subscribe(listener: () => void) {
        const off = subscribeHero(listener)
        void index.prepare().then(() => { if (hero.has(listener)) updateHero() })
        return () => { index.clear(); off() }
      },
    })
    const sync = ({ key, storageArea }: StorageEvent) => {
      if ((storageArea && storageArea !== window.localStorage) || !index.storageChanged(key)) return
      for (const [id, entry] of drafts) {
        // Only detached markers depend entirely on the shared text store.
        if (entry.visible && !entry.unsubscribe && (key === null || key === conversationKey + id) && !storedDraft(id)) forget(id)
      }
      updateHero()
    }
    flushVisit()
    const stopVisits = scope.workspaces.list.subscribe(flushVisit)
    window.addEventListener('storage', sync)
    scope.effect(() => () => {
      window.removeEventListener('storage', sync)
      stopVisits()
      index.dispose()
      if (navigation === index) navigation = undefined
    })
  })
  const stopList = ctx.sessions.list.subscribe(refresh)
  const resume = ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: 'session-resume-draft', order: 89, locale: 'web-ui-plugins',
  }, ResumeDraft))
  const dock = ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'session-draft-observer', order: 99,
  }, ObserveDraft))
  const mark = ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
    name: 'sidebar.session.row.trailing', id: 'session-draft', order: 15, locale: 'web-ui-plugins',
  }, DraftMark))
  // The native row hides its trailing list while the hover card is open.
  const hint = ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
    name: 'sidebar.session.row.hover', id: 'session-draft-hint', order: 15, locale: 'web-ui-plugins',
  }, DraftHint))

  return () => {
    if (disposed) return
    disposed = true
    navigation?.dispose()
    stopList()
    for (const id of drafts.keys()) forget(id)
    listeners.clear()
    hero.clear()
    resume()
    hint()
    mark()
    dock()
  }
}
