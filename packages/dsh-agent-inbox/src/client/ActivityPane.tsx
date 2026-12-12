import { useActivity, type ReadActivity } from '../workbench/use-activity.ts'
import css from './agent-inbox.module.css'
import { InboxEmptyArt } from './empty-state-art.tsx'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref } from 'react'
import type { ActivityRow } from '../workbench/types.ts'
import { findActivity, groupActivity, observeActivityHints, summarizeSources, type Filter } from './activity-summary.ts'

const read: ReadActivity = async (cursor, signal) => {
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : ''
  const response = await fetch('/api/dsh-agent-inbox/activity' + query, { headers: { 'x-dsh-agent-inbox': '1' }, cache: 'no-store', signal })
  if (!response.ok) throw Error('unavailable')
  return await response.json()
}

const activityTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

function subscribeVisibility(change: () => void) {
  document.addEventListener('visibilitychange', change)
  return () => document.removeEventListener('visibilitychange', change)
}

// Unmount just the cursor reader while hidden. Its cleanup aborts any pending
// long poll, and a new subscription always starts with a full snapshot.
type Activity = ReturnType<typeof useActivity>
function ActivitySubscription({ publish }: { publish(value: Activity): void }) {
  const { snapshot, failed } = useActivity(read)
  useEffect(() => {
    if (snapshot || failed) publish({ snapshot, failed })
  }, [snapshot, failed, publish])
  return null
}

export function filterActivity(rows: ActivityRow[], filter: Filter) {
  return filter === 'all' ? rows : groupActivity(rows)[filter]
}

type BoardTarget = { taskId?: string; home?: boolean; openReview?: boolean; openApprovals?: boolean }
type PaneProps = {
  close?(): void; packs?(): Promise<boolean>
  t(key: string): string; open(id: string): void; sessionTitle(id: string): string; approvals(id?: string): void
  filter: Filter; setFilter(filter: Filter): void
  query: string; setQuery(query: string): void
  revision: number; ready(): void
  returnTo?: string; restore(button: HTMLButtonElement | null): void
}

// Keep the native button semantics. Arrow keys move focus without activating
// a tab that may start an expensive workspace scan.
export function moveButtonFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const at = buttons.indexOf(event.target as HTMLButtonElement)
  if (at < 0) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (at + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next].focus()
}

function OpenArrow() {
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12 12 4M5 4h7v7" /></svg>
}

// Cursor reads yield new objects even for unchanged rows. Pass primitive fields so a
// streaming session doesn't rebuild and reformat every other entry on each update.
const ActivityItem = memo(function ActivityItem({
  t, open, approvals, board, host, session, sessionId, taskId, requestId, status, timestamp, title, model, returnRef,
}: Pick<PaneProps, 't' | 'open' | 'approvals'> & Pick<ActivityRow, 'sessionId' | 'taskId' | 'requestId' | 'timestamp' | 'model'> & {
  board(detail: BoardTarget): void; host: string; session: string; title: string; status: ActivityRow['status'] | 'needsWork'
  returnRef?: Ref<HTMLButtonElement>
}) {
  const heading = useId()
  const needsApproval = status === 'approval'
  const viewTask = taskId && !needsApproval && status !== 'question'
  const action = t(needsApproval ? 'approvalList' : viewTask ? 'viewTask' : 'session')
  const time = new Date(timestamp)
  return <li className={css.activityRow}>
    <button type="button" className={css.activityOpen} aria-label={action} aria-describedby={heading} ref={returnRef}
      onClick={() => needsApproval ? approvals(requestId) : viewTask ? board({ taskId }) : open(sessionId)}>
      <span className={css.activityHeading} id={heading}>
        <strong>{title}</strong>
        <span className={css.activityState} data-status={status}>{t('state.' + status)}</span>
      </span>
      <span className={css.activityNext}>{action}
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
      </span>
    </button>
    <div className={css.activityMeta}>
      <span>{[host, model, session !== title ? session : undefined].filter(Boolean).join(' · ')}</span>
      {Number.isFinite(time.getTime()) && <time dateTime={time.toISOString()}>{activityTime.format(time)}</time>}
    </div>
    {(taskId || needsApproval) && <div className={css.activityActions}>
      {taskId && !viewTask && <button type="button" aria-describedby={heading} className={css.ghostBtn} onClick={() => board({ taskId })}>{t('viewTask')}</button>}
      {(viewTask || needsApproval) && <button type="button" aria-describedby={heading} className={css.ghostBtn}
        onClick={() => open(sessionId)}>{t(needsApproval ? 'reviewInSession' : 'session')}</button>}
    </div>}
  </li>
})

export function ActivityPane({ t, open, sessionTitle, approvals, close, packs, filter, setFilter,
  query, setQuery, revision, ready, returnTo, restore }: PaneProps) {
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => false)
  const [{ snapshot, failed }, setActivity] = useState<Activity>({ snapshot: undefined, failed: false })
  const search = useRef<HTMLInputElement>(null)
  const [searchUsed, setSearchUsed] = useState(false)
  const selected = useRef<HTMLButtonElement>(null)
  const allFilter = useRef<HTMLButtonElement>(null)
  const publish = useCallback((value: Activity) => {
    setActivity(value)
    ready()
  }, [ready])
  useLayoutEffect(() => {
    if (returnTo && (snapshot || failed)) restore(selected.current)
  }, [snapshot, failed, returnTo, restore])
  const [counts, setCounts] = useState(() => summarizeSources())
  const groups = useMemo(() => groupActivity(snapshot?.rows ?? [], counts), [snapshot?.rows, counts])
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    setUnavailable(false)
    return observeActivityHints(setCounts)
  }, [revision])
  const board = useCallback((detail: BoardTarget) => {
    const handled = !window.dispatchEvent(new CustomEvent('dsh:task-board:open', { detail, cancelable: true }))
    if (handled) close?.()
    else setUnavailable(true)
  }, [close])
  const rows = useMemo(() => findActivity(groups[filter], query, sessionTitle), [groups, filter, query, sessionTitle])
  const hints = filter !== 'deliveries' && !!(counts.approvals || counts.schedules || counts.skills || groups.followUps.length)
  return <>
    {visible && <ActivitySubscription key={revision} publish={publish} />}
    <div className={css.workToolbar} data-dsh-work-inbox="">
      <div className={css.workFilters} role="group" aria-label={t('workInbox')} onKeyDown={moveButtonFocus}>
        {(['all', 'attention', 'deliveries'] as const).map(key => {
          const count = snapshot ? groups[key].length + (key === 'deliveries' ? 0 : groups.extraPending) : '…'
          return <button key={key} type="button" ref={key === 'all' ? allFilter : undefined}
            aria-label={t(key) + ' · ' + count} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            <span>{t(key)}</span><span className={css.filterCount}>{count}</span>
          </button>
        })}
      </div>
      <div className={css.workLinks}>
        <button type="button" className={css.ghostBtn} onClick={() => board({ home: true })}>{t('workHome')}<OpenArrow /></button>
        {packs && <button type="button" className={css.ghostBtn} onClick={async () => {
          if (await packs().catch(() => false)) close?.()
          else setUnavailable(true)
        }}>{t('workPacks')}<OpenArrow /></button>}
      </div>
      {(groups.all.length > 1 || query || searchUsed) && <label className={css.activitySearch}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.75" /><path d="m13 13 4.5 4.5" />
        </svg>
        <input ref={search} type="search" value={query} autoComplete="off" spellCheck={false}
          onFocus={() => setSearchUsed(true)}
          aria-label={t('searchActivity')} placeholder={t('searchActivity')} onKeyDown={event => {
            if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
            }
          }} onChange={event => setQuery(event.currentTarget.value)} />
      </label>}
    </div>
    {unavailable && <span role="alert" className={css.error}>{t('featureUnavailable')}</span>}
    {hints && <div className={css.workSuggestions}>
      {groups.followUps.length === 1 && <button type="button" className={css.ghostBtn} onClick={() => board({ taskId: groups.followUps[0] })}>{t('reviewLatest')} · 1</button>}
      {groups.followUps.length > 1 && <details className={css.followUps}>
        <summary>{t('reviewTasks')} · {groups.followUps.length}</summary>
        {groups.followUps.map((taskId, index) => <button key={taskId} type="button" className={css.ghostBtn}
          onClick={() => board({ taskId })}>{index + 1}. {groups.followUpTitles.get(taskId) || t('state.needsWork')}</button>)}
      </details>}
      {counts.approvals > 0 && <button type="button" className={css.ghostBtn} onClick={() => board(counts.approvalTarget)}>{t('scheduleReview')} · {counts.approvals} · {t('reviewWorkflow')}</button>}
      {counts.schedules > 0 && <button type="button" className={css.ghostBtn} onClick={() => board({ home: true })}>{t('newSuggestions')} · {counts.schedules}</button>}
      {counts.skills > 0 && <button type="button" className={css.ghostBtn} onClick={() => board({ openReview: true })}>{t('newSkills')} · {counts.skills}</button>}
    </div>}
    {!snapshot && <p className={css.activityMessage} role="status">{t(failed ? 'activityOffline' : 'loading')}</p>}
    {snapshot?.boardFailed && <p role="status" className={css.mutedLine}>{t('ledgerUnavailable')}</p>}
    {snapshot && !rows.length && query.trim() && <div className={css.emptyState}>
      <p role="status">{t('noActivityMatch')}</p>
      <button type="button" className={css.ghostBtn} onClick={() => {
        setQuery('')
        if (groups.all.length > 1) search.current?.focus()
        else allFilter.current?.focus()
      }}>{t('clearSearch')}</button>
    </div>}
    {snapshot && !rows.length && !query.trim() && !snapshot.boardFailed && !hints && <div className={css.emptyState} data-dsh-inbox-empty="activity">
      <div className={css.emptyArt} aria-hidden="true"><InboxEmptyArt variant="activity" /></div>
      <strong role="status">{t(filter === 'all' ? 'activityEmpty' : filter === 'attention' ? 'attentionEmpty' : 'deliveryEmpty')}</strong>
      {filter !== 'all' && groups.all.length > 0
        ? <button type="button" className={css.ghostBtn} onClick={() => { setFilter('all'); allFilter.current?.focus() }}>{t('showAll')}</button>
        : <p>{t('activityHint')}</p>}
    </div>}
    {snapshot && rows.length > 0 && <ul className={css.activityList} aria-label={t(filter)}>{rows.map(({ row, session, title }) => {
      return <ActivityItem key={row.hostId + '/' + row.eventType + '/' + row.eventId}
        returnRef={returnTo && row.requestId === returnTo && row.status === 'approval' ? selected : undefined}
        t={t} board={board} approvals={approvals} open={open} host={snapshot.host.name} session={session}
        title={title || t('untitledSession')} sessionId={row.sessionId} model={row.model} timestamp={row.timestamp}
        taskId={row.taskId} requestId={row.requestId} status={groups.needsWork.has(row) ? 'needsWork' : row.status} />
    })}</ul>}
    {snapshot?.more && <p className={css.mutedLine}>{t('activityLimit')}</p>}
  </>
}
