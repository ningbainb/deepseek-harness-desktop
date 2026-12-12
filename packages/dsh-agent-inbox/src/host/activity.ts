import { createHash, randomUUID } from 'node:crypto'
import { hostname, platform } from 'node:os'
import { localWorkbenchHostId } from '../workbench/local-host.ts'
import type { Session, SessionEvent, SessionSeq } from './sdk-adapter.ts'
import type { ActivityRow, ActivityStatus, BoardActivitySource, WorkbenchService } from '../workbench/types.ts'
import type { ApprovalItem } from '../core/types.ts'

function status(event: SessionEvent): ActivityStatus | undefined {
  switch (event.type) {
    case 'turn/start': case 'step/start': case 'tool/call': case 'tool/result': return 'running'
    case 'turn/end': {
      switch (event.data.reason.kind) {
        case 'completed': return 'completed'
        case 'error': case 'max-tokens': return 'failed'
        case 'aborted': case 'interrupted': return 'interrupted'
        default: return 'blocked'
      }
    }
  }
}

export function createActivity(deps: {
  board(): BoardActivitySource | undefined
  pending(): Iterable<ApprovalItem>
  access(): (id: string) => boolean
  detail: WorkbenchService['detail']
  decide: WorkbenchService['decide']
}) {
  const hostId = localWorkbenchHostId()
  const epoch = randomUUID()
  const host = { id: hostId, name: hostname(), platform: platform(), kind: 'local' as const, capabilities: ['activity', 'approvals'] }
  const rows = new Map<string, ActivityRow>()
  const questions = new Map<string, ActivityRow>()
  const listeners = new Set<(sessionId: string) => void>()
  const closing = new Set<() => void>()
  const changed = (id: string) => { for (const listener of listeners) listener(id) }
  const observe = (session: Session, event: SessionEvent) => {
    const state = status(event)
    const prior = rows.get(session.id)
    if (!state || (prior?.sequence !== undefined && prior.sequence >= event.seq)) return
    rows.delete(session.id)
    rows.set(session.id, { hostId, sessionId: session.id, sequence: event.seq, eventId: hostId + '/' + session.id + '/' + event.seq,
      eventType: event.type, status: state, timestamp: event.time, model: session.requestContext()?.model,
      detailRef: event.type === 'turn/end' ? event.data.reason.kind : undefined })
    if (rows.size > 512) rows.delete(rows.keys().next().value!)
    changed(session.id)
  }
  const restore = (session: Session) => {
    // A reattached SDK Session is authoritative even if its restored log is shorter.
    const previous = rows.get(session.id)
    const floor = session.inheritedEventCount ?? 0
    for (let i = session.seq - 1; i >= Math.max(floor, session.seq - 64); i--) {
      const event = session.eventAt(i as SessionSeq)
      // The SDK closes a fork's inherited open turn with synthetic tool/turn results.
      if (event?.type === 'turn/end' && event.data.reason.kind === 'forked') {
        if (rows.delete(session.id)) changed(session.id)
        return
      }
      if (event && status(event)) {
        rows.delete(session.id)
        observe(session, event)
        return
      }
    }
    // A quiet tail may contain only metadata. Retain an older projection only
    // when its event is still present in this Session's own committed prefix.
    if (previous?.sequence !== undefined && previous.sequence >= floor && previous.sequence < session.seq) {
      const origin = session.eventAt(previous.sequence as SessionSeq)
      if (origin && origin.type === previous.eventType && origin.time === previous.timestamp && status(origin) === previous.status) return
    }
    if (rows.delete(session.id)) changed(session.id)
  }
  const question = (id: string, signal?: AbortSignal) => {
    if (signal?.aborted) return () => {}
    const requestId = randomUUID()
    questions.set(requestId, { hostId, sessionId: id, requestId, eventId: requestId, eventType: 'user-questions/request', status: 'question', timestamp: Date.now() })
    changed(id)
    const finish = () => {
      signal?.removeEventListener('abort', finish)
      if (questions.delete(requestId)) changed(id)
    }
    signal?.addEventListener('abort', finish, { once: true })
    return finish
  }
  const snapshot: WorkbenchService['snapshot'] = async () => {
    const canAccess = deps.access()
    const source = deps.board()
    let board: Awaited<ReturnType<BoardActivitySource['read']>> = []
    let boardFailed = false
    if (source) {
      try { board = await source.read() }
      catch { boardFailed = true }
    }
    // Board histories can contain hundreds of runs for a single session. Read
    // permissions only after the async load and never reuse them across snapshots.
    const permissions = new Map<string, boolean>()
    const allowed = (id: string) => {
      if (!permissions.has(id)) permissions.set(id, canAccess(id))
      return permissions.get(id) === true
    }
    const capabilities = source && !boardFailed ? [...host.capabilities, 'task-board'] : host.capabilities
    const active = [...rows.values()].filter(r => allowed(r.sessionId))
    const bySession = new Map(active.map(row => [row.sessionId, row]))
    const onBoard = new Set<string>()
    const records: ActivityRow[] = []
    for (const run of board) {
      if (!allowed(run.sessionId)) continue
      const live = bySession.get(run.sessionId)
      if (live && (run.status === 'running' || run.timestamp >= live.timestamp)) onBoard.add(run.sessionId)
      // Do not forward extra fields from a companion plugin across the host boundary.
      records.push({ hostId, sessionId: run.sessionId, taskId: run.taskId, eventId: run.eventId,
        timestamp: run.timestamp, status: run.status, title: run.title, eventType: 'task/run', detailRef: run.taskId, model: live?.model })
    }
    records.push(...active.filter(row => !onBoard.has(row.sessionId)), ...[...questions.values()].filter(row => allowed(row.sessionId)))
    for (const item of deps.pending()) {
      if (allowed(item.sessionId)) records.push({ hostId, sessionId: item.sessionId, requestId: item.id, eventId: item.id,
        eventType: 'approval/request', status: 'approval', title: item.toolName, timestamp: item.waitingSince })
    }
    records.sort((a,b) => Number(b.status === 'approval' || b.status === 'question') - Number(a.status === 'approval' || a.status === 'question')
      || b.timestamp - a.timestamp || a.eventId.localeCompare(b.eventId))
    const visible = records.slice(0, 200)
    const cursor = createHash('sha256').update(JSON.stringify([hostId, epoch, capabilities, boardFailed, records.length, visible])).digest('base64url')
    return { host: { ...host, capabilities }, rows: visible, more: visible.length < records.length, cursor, boardFailed }
  }
  const service: WorkbenchService = { snapshot, detail: deps.detail, decide: deps.decide, async wait(cursor, signal) {
    if (listeners.size >= 64) throw new Error('too-many-subscribers')
    let finish!: (changed: boolean) => void
    const waking = new Promise<boolean>(resolve => { finish = resolve })
    const allowed = deps.access()
    const onChange = (id: string) => { if (allowed(id)) finish(true) }
    const abort = () => finish(false)
    listeners.add(onChange)
    closing.add(abort)
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 25_000).unref()
    try {
      if (signal.aborted) return null
      const initial = await snapshot()
      if (initial.cursor !== cursor) return initial
      return await waking && !signal.aborted ? await snapshot() : null
    } finally { listeners.delete(onChange); closing.delete(abort); clearTimeout(timer); signal.removeEventListener('abort', abort) }
  } }
  return { service, observe, restore, changed, question, dispose() { for (const close of closing) close(); listeners.clear(); closing.clear() } }
}
