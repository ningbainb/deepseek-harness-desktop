import { useState } from 'react'
import { useActivity } from '../../workbench/use-activity.ts'
import type { ActivityRow } from '../../workbench/types.ts'
import { readActivity } from '../api.ts'
import { useApprovalReview } from '../use-approval-review.ts'

const zh = { ledger: '暂时无法读取看板执行记录', title: '任务动态', back: '返回', empty: '暂无最近任务', loading: '加载中', unavailable: '暂时无法读取，正在重连', open: '打开会话', review: '查看审批详情', retryReview: '暂时无法读取审批详情。', checking: '正在核对主机上的请求…', unconfirmed: '主机尚未确认结果。请重新查看审批详情。', refreshed: '请求仍待审批，请核对最新参数。', submitting: '正在等待主机确认…', approved: '主机已确认批准', rejected: '主机已确认拒绝', deny: '拒绝', allow: '批准一次', closed: '请求已关闭或无法核对完整参数', running: '执行中', approval: '等待审批', question: '等待回答', completed: '已完成', interrupted: '已中断', failed: '失败', blocked: '等待继续', more: '显示最近 200 条，待处理请求优先' }
const en: typeof zh = { ledger: 'Task board execution records are unavailable', title: 'Task activity', back: 'Back', empty: 'No recent tasks', loading: 'Loading', unavailable: 'Unavailable. Reconnecting…', open: 'Open session', review: 'Review request', retryReview: 'Could not load the review.', checking: 'Checking the request with the Host…', unconfirmed: 'Decision unconfirmed. Review the request again.', refreshed: 'Approval is still pending. Review the current arguments.', submitting: 'Waiting for Host confirmation…', approved: 'Approval confirmed', rejected: 'Rejection confirmed', deny: 'Reject', allow: 'Allow once', closed: 'Request closed or full arguments unavailable', running: 'Running', approval: 'Needs approval', question: 'Needs an answer', completed: 'Completed', interrupted: 'Interrupted', failed: 'Failed', blocked: 'Waiting to continue', more: 'Showing up to 200 items, with pending requests first.' }
export const activityCopy = () => typeof navigator === 'undefined' || navigator.language.toLowerCase().startsWith('zh') ? zh : en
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
