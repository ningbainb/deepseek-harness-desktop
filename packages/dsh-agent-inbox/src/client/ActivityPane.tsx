import { useActivity, type ReadActivity } from '../workbench/use-activity.ts'
import css from './agent-inbox.module.css'
import { InboxEmptyArt } from './empty-state-art.tsx'
import { useEffect, useMemo, useState } from 'react'
import type { ActivityRow } from '../workbench/types.ts'
import { groupActivity, observeActivityHints, summarizeSources, type Filter } from './activity-summary.ts'

const read: ReadActivity = async (cursor, signal) => {
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : ''
  const response = await fetch('/api/dsh-agent-inbox/activity' + query, { headers: { 'x-dsh-agent-inbox': '1' }, cache: 'no-store', signal })
  if (!response.ok) throw Error('unavailable')
  return await response.json()
}

const activityTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

export function filterActivity(rows: ActivityRow[], filter: Filter) {
  return filter === 'all' ? rows : groupActivity(rows)[filter]
}

export function ActivityPane({ t, open, sessionTitle, approvals, close, packs }: {
  close?(): void; packs?(): Promise<boolean>
  t(key: string): string; open(id: string): void; sessionTitle(id: string): string; approvals(): void
}) {
  const { snapshot, failed } = useActivity(read)
  const [filter, setFilter] = useState<Filter>('all')
  const groups = useMemo(() => groupActivity(snapshot?.rows ?? []), [snapshot?.rows])
  const [counts, setCounts] = useState(() => summarizeSources())
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => observeActivityHints(setCounts), [])
  const board = (detail: { taskId?: string; home?: boolean; openReview?: boolean; openApprovals?: boolean }) => {
    const handled = !window.dispatchEvent(new CustomEvent('dsh:task-board:open', { detail, cancelable: true }))
    if (handled) close?.()
    else setUnavailable(true)
  }
  if (!snapshot) return <p className={css.activityMessage} role="status">{t(failed ? 'activityOffline' : 'loading')}</p>
  const rows = groups[filter]
  const hints = filter !== 'deliveries' && !!(counts.approvals || counts.schedules || counts.skills || counts.followUp)
  return <>
    <div className={css.workFilters} data-dsh-work-inbox="">
      {(['all', 'attention', 'deliveries'] as const).map(key => <button key={key} type="button" className={css.ghostBtn}
        aria-pressed={filter === key} onClick={() => setFilter(key)}>{t(key)} · {groups[key].length}</button>)}
      <button type="button" className={css.ghostBtn} onClick={() => board({ home: true })}>{t('workHome')}</button>
      {packs && <button type="button" className={css.ghostBtn} onClick={async () => {
        if (await packs().catch(() => false)) close?.()
        else setUnavailable(true)
      }}>{t('workPacks')}</button>}
    </div>
    {unavailable && <span role="alert" className={css.error}>{t('featureUnavailable')}</span>}
    {hints && <div className={css.workSuggestions}>
      {counts.followUp && <button type="button" className={css.ghostBtn} onClick={() => board({ taskId: counts.followUp })}>{t('reviewLatest')}</button>}
      {counts.approvals > 0 && <button type="button" className={css.ghostBtn} onClick={() => board(counts.approvalTarget)}>{t('scheduleReview')} · {counts.approvals} · {t('reviewWorkflow')}</button>}
      {counts.schedules > 0 && <button type="button" className={css.ghostBtn} onClick={() => board({ home: true })}>{t('newSuggestions')} · {counts.schedules}</button>}
      {counts.skills > 0 && <button type="button" className={css.ghostBtn} onClick={() => board({ openReview: true })}>{t('newSkills')} · {counts.skills}</button>}
    </div>}
    {snapshot.boardFailed && <p role="status" className={css.mutedLine}>{t('ledgerUnavailable')}</p>}
    {!rows.length && !snapshot.boardFailed && !hints && <div className={css.emptyState} data-dsh-inbox-empty="activity">
      <div className={css.emptyArt} aria-hidden="true"><InboxEmptyArt variant="activity" /></div>
      <strong role="status">{t(filter === 'all' ? 'activityEmpty' : 'currentEmpty')}</strong>
    </div>}
    <ul className={css.activityList}>{rows.map(row => {
      const session = sessionTitle(row.sessionId)
      const title = row.title || session
      const needsApproval = row.status === 'approval'
      const time = new Date(row.timestamp)
      return <li className={css.activityRow} key={row.hostId + '/' + row.eventType + '/' + row.eventId}>
        <div className={css.activityHeading}>
          <strong>{title}</strong>
          <span className={css.activityState} data-status={row.status}>{t('state.' + row.status)}</span>
        </div>
        <div className={css.activityMeta}>
          <span>{[snapshot.host.name, row.model, session !== title ? session : undefined].filter(Boolean).join(' · ')}</span>
          <time dateTime={time.toISOString()}>{activityTime.format(time)}</time>
        </div>
        <div className={css.activityActions}>
          {row.taskId && <button type="button" className={css.ghostBtn} onClick={() => board({ taskId: row.taskId })}>{t('viewTask')}</button>}
          <button className={css.ghostBtn} type="button" onClick={() => needsApproval ? approvals() : open(row.sessionId)}>
            {t(needsApproval ? 'approvalList' : 'session')}
          </button>
          {needsApproval && <button type="button" className={css.ghostBtn} onClick={() => open(row.sessionId)}>{t('reviewInSession')}</button>}
        </div>
      </li>
    })}</ul>
    {snapshot.more && <p className={css.mutedLine}>{t('activityLimit')}</p>}
  </>
}
