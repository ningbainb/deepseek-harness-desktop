import { useActivity, type ReadActivity } from '../workbench/use-activity.ts'
import css from './agent-inbox.module.css'
import { InboxEmptyArt } from './empty-state-art.tsx'
import { memo, useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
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
}

// Cursor reads yield new objects even for unchanged rows. Pass primitive fields so a
// streaming session doesn't rebuild and reformat every other entry on each update.
const ActivityItem = memo(function ActivityItem({
  t, open, approvals, board, host, session, sessionId, taskId, requestId, status, timestamp, title, model,
}: Pick<PaneProps, 't' | 'open' | 'approvals'> & Pick<ActivityRow, 'sessionId' | 'taskId' | 'requestId' | 'timestamp' | 'model'> & {
  board(detail: BoardTarget): void; host: string; session: string; title: string; status: ActivityRow['status'] | 'needsWork'
}) {
  const heading = useId()
  const needsApproval = status === 'approval'
  const time = new Date(timestamp)
  return <li className={css.activityRow}>
    <div className={css.activityHeading} id={heading}>
      <strong>{title}</strong>
      <span className={css.activityState} data-status={status}>{t('state.' + status)}</span>
    </div>
    <div className={css.activityMeta}>
      <span>{[host, model, session !== title ? session : undefined].filter(Boolean).join(' · ')}</span>
      {Number.isFinite(time.getTime()) && <time dateTime={time.toISOString()}>{activityTime.format(time)}</time>}
    </div>
    <div className={css.activityActions}>
      {taskId && <button type="button" aria-describedby={heading} className={css.ghostBtn} onClick={() => board({ taskId })}>{t('viewTask')}</button>}
      <button className={css.ghostBtn} type="button" aria-describedby={heading} onClick={() => needsApproval ? approvals(requestId) : open(sessionId)}>
        {t(needsApproval ? 'approvalList' : 'session')}
      </button>
      {needsApproval && <button type="button" aria-describedby={heading} className={css.ghostBtn} onClick={() => open(sessionId)}>{t('reviewInSession')}</button>}
    </div>
  </li>
})

export function ActivityPane({ t, open, sessionTitle, approvals, close, packs, filter, setFilter }: PaneProps) {
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => false)
  const [{ snapshot, failed }, setActivity] = useState<Activity>({ snapshot: undefined, failed: false })
  const [query, setQuery] = useState('')
  const [counts, setCounts] = useState(() => summarizeSources())
  const groups = useMemo(() => groupActivity(snapshot?.rows ?? [], counts), [snapshot?.rows, counts])
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => observeActivityHints(setCounts), [])
  const board = useCallback((detail: BoardTarget) => {
    const handled = !window.dispatchEvent(new CustomEvent('dsh:task-board:open', { detail, cancelable: true }))
    if (handled) close?.()
    else setUnavailable(true)
  }, [close])
  const rows = useMemo(() => findActivity(groups[filter], query, sessionTitle), [groups, filter, query, sessionTitle])
  const hints = filter !== 'deliveries' && !!(counts.approvals || counts.schedules || counts.skills || groups.followUps.length)
  return <>
    {visible && <ActivitySubscription publish={setActivity} />}
    <div className={css.workFilters} data-dsh-work-inbox="" role="group" aria-label={t('workInbox')}>
      {(['all', 'attention', 'deliveries'] as const).map(key => <button key={key} type="button" className={css.ghostBtn}
        aria-pressed={filter === key} onClick={() => setFilter(key)}>{t(key)} · {snapshot ? groups[key].length + (key === 'deliveries' ? 0 : groups.extraPending) : '…'}</button>)}
      <button type="button" className={css.ghostBtn} onClick={() => board({ home: true })}>{t('workHome')}</button>
      {packs && <button type="button" className={css.ghostBtn} onClick={async () => {
        if (await packs().catch(() => false)) close?.()
        else setUnavailable(true)
      }}>{t('workPacks')}</button>}
      {(groups.all.length > 1 || query) && <input className={css.activitySearch} type="search" value={query}
        autoComplete="off" spellCheck={false} aria-label={t('searchActivity')} placeholder={t('searchActivity')}
        onChange={event => setQuery(event.currentTarget.value)} />}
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
    {snapshot && !rows.length && query.trim() && <p role="status" className={css.mutedLine}>{t('noActivityMatch')}</p>}
    {snapshot && !rows.length && !query.trim() && !snapshot.boardFailed && !hints && <div className={css.emptyState} data-dsh-inbox-empty="activity">
      <div className={css.emptyArt} aria-hidden="true"><InboxEmptyArt variant="activity" /></div>
      <strong role="status">{t(filter === 'all' ? 'activityEmpty' : 'currentEmpty')}</strong>
    </div>}
    {snapshot && rows.length > 0 && <ul className={css.activityList} aria-label={t(filter)}>{rows.map(({ row, session, title }) => {
      return <ActivityItem key={row.hostId + '/' + row.eventType + '/' + row.eventId}
        t={t} board={board} approvals={approvals} open={open} host={snapshot.host.name} session={session}
        title={title || t('untitledSession')} sessionId={row.sessionId} model={row.model} timestamp={row.timestamp}
        taskId={row.taskId} requestId={row.requestId} status={groups.needsWork.has(row) ? 'needsWork' : row.status} />
    })}</ul>}
    {snapshot?.more && <p className={css.mutedLine}>{t('activityLimit')}</p>}
  </>
}
