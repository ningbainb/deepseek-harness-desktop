import { mobileLanguage } from '../locale.ts'
import { useEffect, useRef, useState } from 'react'
import type { MobileQueue } from '../../mobile-contract.ts'
import type { MuxClient } from '../mux.ts'
import { callUnary, RpcCallError } from '../rpc.ts'
import { asideMessages } from '../../client/aside-messages.ts'
import { SessionAside, useAsideRequest, type AsideLine } from '../../client/SessionAside.tsx'

const zh = {
  label: '发送方式', now: '发送', queue: '排队', steer: '插话', interrupt: '中断并优先发送（不可用）',
  side: '独立旁问', btw: '快速只读提问', pending: '待处理', remove: '撤回', promote: '转为插话', attachment: '附件',
  unavailable: '无法读取队列', retry: '刷新', failed: '更新未确认，请刷新队列。',
}
const en: Record<keyof typeof zh, string> = {
  label: 'Send mode', now: 'Send', queue: 'Queue', steer: 'Steer', interrupt: 'Interrupt and prioritize (unavailable)',
  side: 'Side conversation', btw: 'Quick read-only question', pending: 'Pending', remove: 'Withdraw', promote: 'Steer', attachment: 'Attachment',
  unavailable: 'Queue unavailable', retry: 'Refresh', failed: 'Update unconfirmed. Refresh the queue.',
}

export type DeliveryMode = 'queue' | 'steer'

export function DeliveryControls({ sessionId, mux, mode, onChange, enterToSend = true }: {
  sessionId: string; mux?: MuxClient | undefined; mode: DeliveryMode; onChange(mode: DeliveryMode): void; enterToSend?: boolean
}) {
  const language = mobileLanguage()
  const t = language === 'en' ? en : zh
  const [queue, setQueue] = useState<MobileQueue>()
  const [aside, setAside, setEditing] = useAsideRequest(sessionId)
  const [history, remember] = useState<AsideLine[]>([])
  const [failed, setFailed] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [mutationError, setMutationError] = useState(false)
  const busy = useRef(false)
  const refresh = useRef(() => {})
  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    let dirty = false
    const read = async () => {
      if (pending) { dirty = true; return }
      pending = true
      try {
        const value = await callUnary<MobileQueue>('session.queue', { sessionId }, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]))
        if (!controller.signal.aborted) { setQueue(value); setFailed(false) }
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      } finally {
        pending = false
        if (dirty && !controller.signal.aborted) { dirty = false; void read() }
      }
    }
    refresh.current = () => { void read() }
    const onFrame = mux?.onFrame(frame => {
      if (frame.sessionId !== sessionId) return
      if (frame.type === 'session/subscribed' || frame.type === 'session/queue'
        || (frame.type === 'session/event' && ['agent/inbox/spliced', 'turn/start', 'turn/end'].includes(frame.event.type))) void read()
    })
    void read()
    window.addEventListener('online', refresh.current)
    return () => {
      window.removeEventListener('online', refresh.current)
      controller.abort()
      onFrame?.()
    }
  }, [sessionId, mux])

  async function changeItem(itemId: string, kind: 'remove' | 'steer') {
    if (busy.current) return
    busy.current = true
    setMutating(true)
    setMutationError(false)
    try {
      await callUnary('session.updateQueue', { sessionId, itemId, action: { kind } }, AbortSignal.timeout(15_000))
    } catch { setMutationError(true) }
    finally {
      busy.current = false
      setMutating(false)
      refresh.current()
    }
  }

  return <>
    <select className="chat-chip" aria-label={t.label} value={mode} onChange={event => {
      const value = event.currentTarget.value
      if (value === 'btw' || value === 'side') setAside({ sessionId, mode: value, question: '' })
      else if (value === 'steer' || value === 'queue') onChange(value)
    }}>
      <option value="queue">{queue?.running ? t.queue : t.now}</option>
      <option value="steer" disabled={!queue?.running}>{t.steer}</option>
      <option disabled>{t.interrupt}</option>
      <option value="side">{t.side}</option>
      <option value="btw">{t.btw}</option>
    </select>
    {aside && <SessionAside key={aside.id} mode={aside.mode} question={aside.question} quote={aside.quote}
      focusRequest={aside.focusRequest} conflict={aside.conflict} onEditingChange={setEditing} enterToSend={enterToSend}
      sessionId={sessionId} initial={history} remember={remember} copy={key => asideMessages[language][key]}
      answer={async (payload, signal) => {
        try { return await callUnary<{ text: string }>('session.aside', payload, signal) }
        catch (error) { if (error instanceof RpcCallError) throw new Error(error.error.code); throw error }
      }} close={() => setAside(undefined)} />}
    {(queue?.total || failed || mutationError) ? <details className="chat-delivery-queue">
      <summary>{failed ? t.unavailable : `${t.pending} (${queue?.total ?? 0})`}</summary>
      {failed && <button type="button" onClick={() => refresh.current()}>{t.retry}</button>}
      {mutationError && <p role="status">{t.failed}</p>}
      {queue?.items.map(item => <div key={item.id}>
        <span>{item.text || t.attachment}</span>
        {queue.running && item.placement === 'queued' && <button type="button" disabled={mutating || failed} onClick={() => void changeItem(item.id, 'steer')}>{t.promote}</button>}
        <button type="button" disabled={mutating || failed} onClick={() => void changeItem(item.id, 'remove')}>{t.remove}</button>
      </div>)}
    </details> : null}
  </>
}
