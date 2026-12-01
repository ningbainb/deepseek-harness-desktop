import type { ISessions, SessionBinding, SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'

const deliveryTools = new Set(['create_docx', 'create_xlsx', 'create_pptx', 'render_artifact', 'patch_artifact', 'fs_apply_organize'])

export function watchSuccessfulTurns(source: SessionEventSource, onCompleted: (turn: number) => void): () => void {
  let turn: number | undefined
  let hasUserInput = false
  let hasReply = false
  const pendingDeliveries = new Set<string>()
  return source.subscribe(() => {
    const { change } = source.getSnapshot()
    if (change.kind === 'replace') {
      turn = undefined
      pendingDeliveries.clear()
      return
    }
    const entries = change.kind === 'append' ? change.entries
      : change.kind === 'settle-assistant' && change.entry ? [change.entry] : []
    for (const entry of entries) {
      if (entry.type !== 'event') continue
      const { event } = entry
      if (event.type === 'turn/start') {
        turn = event.data.turn
        hasUserInput = false
        hasReply = false
        pendingDeliveries.clear()
      } else if (turn !== undefined && event.type === 'user/message' && event.data.source.kind === 'user') {
        hasUserInput = true
      } else if (turn !== undefined && event.type === 'assistant/message') {
        hasReply = true
      } else if (turn !== undefined && event.type === 'tool/call' && event.data.turn === turn
        && deliveryTools.has(event.data.name) && pendingDeliveries.size < 32) {
        pendingDeliveries.add(event.data.callId)
      } else if (turn !== undefined && event.type === 'tool/result' && event.data.turn === turn
        && pendingDeliveries.delete(event.data.message.source.callId) && !event.data.message.isError) {
        hasReply = true
      } else if (event.type === 'turn/end') {
        const completed = turn === event.data.turn && hasUserInput && hasReply && event.data.reason.kind === 'completed'
        turn = undefined
        pendingDeliveries.clear()
        if (completed) onCompleted(event.data.turn)
      }
    }
  })
}

export function installSuccessfulConversationTracking(
  sessions: Pick<ISessions, 'list' | 'binding'>,
  record: (sessionId: string, turn: number) => Promise<boolean>,
): () => void {
  const watches = new Map<string, { binding: SessionBinding; dispose: () => void }>()
  let stopList: (() => void) | undefined
  let disposed = false
  const dispose = () => {
    disposed = true
    stopList?.()
    for (const watch of watches.values()) watch.dispose()
    watches.clear()
  }
  const reconcile = () => {
    if (disposed) return
    const { byId } = sessions.list.getSnapshot()
    for (const [id, watch] of watches) {
      if (!byId[watch.binding.sessionId] || sessions.binding(watch.binding.sessionId) !== watch.binding) {
        watch.dispose()
        watches.delete(id)
      }
    }
    for (const { id } of Object.values(byId)) {
      const sessionId = String(id)
      if (watches.has(sessionId)) continue
      const binding = sessions.binding(id)
      if (!binding || binding.session.getSnapshot().subagent) continue
      watches.set(sessionId, { binding, dispose: watchSuccessfulTurns(binding.eventSource, turn => {
        void record(sessionId, turn).then(eligible => { if (eligible) dispose() }).catch(() => {})
      }) })
    }
  }
  stopList = sessions.list.subscribe(reconcile)
  reconcile()
  return dispose
}
