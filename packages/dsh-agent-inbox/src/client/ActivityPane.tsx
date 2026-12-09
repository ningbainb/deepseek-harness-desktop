import { useActivity, type ReadActivity } from '../workbench/use-activity.ts'
import css from './agent-inbox.module.css'
import { InboxEmptyArt } from './empty-state-art.tsx'

const read: ReadActivity = async (cursor, signal) => {
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : ''
  const response = await fetch('/api/dsh-agent-inbox/activity' + query, { headers: { 'x-dsh-agent-inbox': '1' }, cache: 'no-store', signal })
  if (!response.ok) throw Error('unavailable')
  return await response.json()
}

const activityTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

export function ActivityPane({ t, open, sessionTitle, approvals }: {
  t(key: string): string; open(id: string): void; sessionTitle(id: string): string; approvals(): void
}) {
  const { snapshot, failed } = useActivity(read)
  if (!snapshot) return <p className={css.activityMessage} role="status">{t(failed ? 'activityOffline' : 'loading')}</p>
  if (!snapshot.rows.length) {
    if (snapshot.boardFailed) return <p className={css.activityMessage} role="status">{t('ledgerUnavailable')}</p>
    return <div className={css.emptyState} data-dsh-inbox-empty="activity">
      <div className={css.emptyArt} aria-hidden="true"><InboxEmptyArt variant="activity" /></div>
      <strong role="status">{t('activityEmpty')}</strong>
    </div>
  }
  return <>
    {snapshot.boardFailed && <p role="status" className={css.mutedLine}>{t('ledgerUnavailable')}</p>}
    <ul className={css.activityList}>{snapshot.rows.map(row => {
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
