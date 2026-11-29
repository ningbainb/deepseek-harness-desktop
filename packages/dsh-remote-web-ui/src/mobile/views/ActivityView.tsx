import { useState } from 'react'
import { useActivity, type ReadActivity } from '../../workbench/use-activity.ts'
import type { ActivityRow, WorkbenchSnapshot } from '../../workbench/types.ts'
import { callUnary } from '../rpc.ts'

const zh = { ledger: '暂时无法读取看板执行记录', title: '任务动态', back: '返回', empty: '暂无最近任务', loading: '加载中', unavailable: '暂时无法读取，正在重连', open: '打开会话', review: '查看审批详情', deny: '拒绝', allow: '批准一次', closed: '请求已关闭或无法核对完整参数', running: '执行中', approval: '等待审批', question: '等待回答', completed: '已完成', interrupted: '已中断', failed: '失败', blocked: '等待继续', more: '显示最近 200 条，待处理请求优先' }
const en: typeof zh = { ledger: 'Task board execution records are unavailable', title: 'Task activity', back: 'Back', empty: 'No recent tasks', loading: 'Loading', unavailable: 'Unavailable. Reconnecting…', open: 'Open session', review: 'Review request', deny: 'Reject', allow: 'Allow once', closed: 'Request closed or full arguments unavailable', running: 'Running', approval: 'Needs approval', question: 'Needs an answer', completed: 'Completed', interrupted: 'Interrupted', failed: 'Failed', blocked: 'Waiting to continue', more: 'Showing up to 200 items, with pending requests first.' }
export const activityCopy = () => typeof navigator === 'undefined' || navigator.language.toLowerCase().startsWith('zh') ? zh : en
const read: ReadActivity = (cursor, signal) => callUnary<WorkbenchSnapshot | null>('workbench.read', { cursor }, signal)
function Approval({ row }: { row: ActivityRow }) {
  const t = activityCopy()
  const [detail, setDetail] = useState<{ toolName: string; arguments: string; reviewId: string }>()
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const action = async (decision?: string) => {
    if (busy) return
    setBusy(true)
    try {
      if (decision) {
        await callUnary('workbench.decide', { requestId: row.requestId, decision, reviewId: detail?.reviewId })
        setUnavailable(true)
      } else setDetail(await callUnary('workbench.detail', { requestId: row.requestId }))
    } catch { setUnavailable(true) } finally { setBusy(false) }
  }
  if (unavailable) return <p role="status">{t.closed}</p>
  if (!detail) return <button className="mobile-button" disabled={busy} onClick={() => void action()}>{t.review}</button>
  return <section><strong>{detail.toolName}</strong><pre style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{detail.arguments}</pre>
    <button className="mobile-button" disabled={busy} onClick={() => void action('rejected')}>{t.deny}</button>
    <button className="mobile-button" disabled={busy} onClick={() => void action('allowed-once')}>{t.allow}</button>
  </section>
}
export function ActivityView({ back, open }: { back(): void; open(row: ActivityRow): Promise<boolean> }) {
  const t = activityCopy()
  const { snapshot, failed } = useActivity(read)
  const [error, setError] = useState(false)
  return <main className="mobile"><header className="mobile-header"><button className="mobile-button" onClick={back}>{t.back}</button><h1 className="mobile-title">{t.title}</h1></header>
    <div aria-live="polite">{error ? t.unavailable : !snapshot ? t[failed ? 'unavailable' : 'loading'] : !snapshot.rows.length ? t.empty : ''}</div>
    {snapshot?.boardFailed && <p role="status">{t.ledger}</p>}
    <ul className="mobile-list">{snapshot?.rows.map(row => <li key={row.eventType + '/' + row.eventId}>
      <button className="mobile-row" onClick={() => { setError(false); void open(row).then(ok => setError(!ok), () => setError(true)) }}>
        <span className="mobile-rowTitle">{row.title ?? row.sessionId}</span><span className="mobile-rowMeta">{t[row.status]} · {snapshot.host.name}{row.model && ' · ' + row.model} · {new Date(row.timestamp).toLocaleString()}</span>
      </button>{row.status === 'approval' && <Approval row={row} />}
    </li>)}</ul>{snapshot?.more && <small>{t.more}</small>}
  </main>
}
