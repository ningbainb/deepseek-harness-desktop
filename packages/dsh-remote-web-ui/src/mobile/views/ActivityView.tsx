import { useEffect, useRef, useState } from 'react'
import { useActivity } from '../../workbench/use-activity.ts'
import type { ActivityRow } from '../../workbench/types.ts'
import { readActivity } from '../api.ts'
import { useApprovalReview } from '../use-approval-review.ts'
import { activityCopy } from '../activity-copy.ts'

// Preserve the package's existing src subpath export.
export { activityCopy } from '../activity-copy.ts'

function Approval({ requestId, sessionId }: { requestId: string; sessionId: string }) {
  const t = activityCopy()
  const { state, review, decide } = useApprovalReview(requestId, sessionId)
  switch (state.phase) {
    case 'confirmed': return <p role="status">{state.decision === 'allowed-once' ? t.approved : t.rejected}</p>
    case 'closed': return <p role="status">{t.closed}</p>
    case 'checking': return <p role="status">{t.checking}</p>
    case 'reading': return <p role="status">{t.loading}</p>
    case 'submitting': return <p role="status">{t.submitting}</p>
    case 'ready': return <section aria-label={state.detail.toolName}>
      {state.refreshed && <p role="status">{t.refreshed}</p>}
      <strong className="mobile-toolName">{state.detail.toolName}</strong>
      <pre className="mobile-toolArguments">{state.detail.arguments}</pre>
      <div className="mobile-reviewActions">
        <button type="button" className="mobile-button" onClick={() => void decide('rejected')}>{t.deny}</button>
        <button type="button" className="mobile-button mobile-allowOnce" onClick={() => void decide('allowed-once')}>{t.allow}</button>
      </div>
    </section>
    default: return <>
      {state.phase !== 'idle' && <p role="status">{state.phase === 'unconfirmed' ? t.unconfirmed : t.retryReview}</p>}
      <button className="mobile-button" onClick={() => void review()}>{t.review}</button>
    </>
  }
}
export function ActivityView({ back, open }: { back(): void; open(row: ActivityRow, signal: AbortSignal): Promise<boolean> }) {
  const t = activityCopy()
  const { snapshot, failed } = useActivity(readActivity)
  const [error, setError] = useState(false)
  const lookup = useRef<AbortController | null>(null)
  useEffect(() => () => lookup.current?.abort(), [])

  async function openRow(row: ActivityRow) {
    lookup.current?.abort()
    const request = new AbortController()
    lookup.current = request
    setError(false)
    try {
      const found = await open(row, request.signal)
      if (!request.signal.aborted) setError(!found)
    } catch {
      if (!request.signal.aborted) setError(true)
    } finally {
      if (lookup.current === request) lookup.current = null
    }
  }

  return <main className="mobile"><header className="mobile-header"><button type="button" className="mobile-back" aria-label={t.back} onClick={back}>‹</button><h1 className="mobile-title">{t.title}</h1></header>
    <div aria-live="polite">{error ? t.unavailable : !snapshot ? t[failed ? 'unavailable' : 'loading'] : !snapshot.rows.length ? t.empty : ''}</div>
    {snapshot?.boardFailed && <p role="status">{t.ledger}</p>}
    <ul className="mobile-list">{snapshot?.rows.map(row => <li className="mobile-activityItem" key={JSON.stringify([row.hostId, row.eventType, row.eventId])}>
      <button className="mobile-row" onClick={() => void openRow(row)}>
        <span className="mobile-activitySummary">
          <span className="mobile-rowTitle">{row.title ?? row.sessionId}</span>
          <span className="mobile-rowMeta">{t[row.status]} · {snapshot.host.name}{row.model && ' · ' + row.model} · {new Date(row.timestamp).toLocaleString()}</span>
        </span>
        <span className="mobile-chevron" aria-hidden="true">›</span>
      </button>{row.status === 'approval' && <div className="mobile-activityReview">{row.requestId
        ? <Approval key={JSON.stringify([row.sessionId, row.requestId])} requestId={row.requestId} sessionId={row.sessionId} />
        : <p role="status">{t.closed}</p>}</div>}
    </li>)}</ul>{snapshot?.more && <small>{t.more}</small>}
  </main>
}
