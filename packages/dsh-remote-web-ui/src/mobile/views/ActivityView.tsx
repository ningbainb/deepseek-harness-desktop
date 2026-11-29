import { useState } from 'react'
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
    case 'ready': return <section>
      {state.refreshed && <p role="status">{t.refreshed}</p>}
      <strong>{state.detail.toolName}</strong>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{state.detail.arguments}</pre>
      <button className="mobile-button" onClick={() => void decide('rejected')}>{t.deny}</button>
      <button className="mobile-button" onClick={() => void decide('allowed-once')}>{t.allow}</button>
    </section>
    default: return <>
      {state.phase !== 'idle' && <p role="status">{state.phase === 'unconfirmed' ? t.unconfirmed : t.retryReview}</p>}
      <button className="mobile-button" onClick={() => void review()}>{t.review}</button>
    </>
  }
}
export function ActivityView({ back, open }: { back(): void; open(row: ActivityRow): Promise<boolean> }) {
  const t = activityCopy()
  const { snapshot, failed } = useActivity(readActivity)
  const [error, setError] = useState(false)
  return <main className="mobile"><header className="mobile-header"><button className="mobile-button" onClick={back}>{t.back}</button><h1 className="mobile-title">{t.title}</h1></header>
    <div aria-live="polite">{error ? t.unavailable : !snapshot ? t[failed ? 'unavailable' : 'loading'] : !snapshot.rows.length ? t.empty : ''}</div>
    {snapshot?.boardFailed && <p role="status">{t.ledger}</p>}
    <ul className="mobile-list">{snapshot?.rows.map(row => <li key={JSON.stringify([row.hostId, row.eventType, row.eventId])}>
      <button className="mobile-row" onClick={() => { setError(false); void open(row).then(ok => setError(!ok), () => setError(true)) }}>
        <span className="mobile-rowTitle">{row.title ?? row.sessionId}</span><span className="mobile-rowMeta">{t[row.status]} · {snapshot.host.name}{row.model && ' · ' + row.model} · {new Date(row.timestamp).toLocaleString()}</span>
      </button>{row.status === 'approval' && (row.requestId
        ? <Approval key={JSON.stringify([row.sessionId, row.requestId])} requestId={row.requestId} sessionId={row.sessionId} />
        : <p role="status">{t.closed}</p>)}
    </li>)}</ul>{snapshot?.more && <small>{t.more}</small>}
  </main>
}
