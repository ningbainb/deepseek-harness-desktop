import type { ChatSnapshot, SessionId } from './sdk-adapter.ts'
import { shareTranscript, type LocatedRow } from './share-transcript.ts'

interface CheckpointSummary {
  turn: number
  id: string
  time: number
  files: number
  added: number
  deleted: number
}
type SummaryProvider = { list(sessionId: string, signal: AbortSignal): Promise<readonly CheckpointSummary[]> }

interface ShareSource {
  binding(id: SessionId): {
    session: { getSnapshot(): { hasMore: boolean; historyLoadStatus: string; openState: string }; loadOlder(): Promise<void> }
    eventSource: { getSnapshot(): { entries: readonly unknown[] } }
  } | undefined
  snapshot(id: SessionId): ChatSnapshot | undefined
  checkpoints(): SummaryProvider | undefined
}

export async function readShare(source: ShareSource, sessionId: SessionId, messageId: string, whole: boolean, signal: AbortSignal) {
  const binding = source.binding(sessionId)
  if (!binding) throw new Error('history')
  if (whole) {
    if (binding.session.getSnapshot().openState !== 'open') throw new Error('history')
    for (let page = 0; binding.session.getSnapshot().hasMore; page++) {
      signal.throwIfAborted()
      const previous = binding.eventSource.getSnapshot()
      if (page >= 64 || previous.entries.length > 120_000) throw new Error('limit')
      await binding.session.loadOlder()
      signal.throwIfAborted()
      if (binding.session.getSnapshot().hasMore && (binding.session.getSnapshot().historyLoadStatus === 'error'
        || binding.eventSource.getSnapshot() === previous)) throw new Error('history')
    }
  }
  signal.throwIfAborted()
  const snapshot = source.snapshot(sessionId)
  if (!snapshot || source.binding(sessionId) !== binding || whole && binding.session.getSnapshot().openState !== 'open') throw new Error('history')
  const rows = shareTranscript(snapshot, whole ? undefined : messageId)
  let checkpointError = false
  const provider = whole ? source.checkpoints() : undefined
  if (provider) {
    try {
      const anchors = new Map([...snapshot.timeline.turns].map(([turn, item]) => [turn, item.end?.seq ?? item.start?.seq]))
      const checkpoints = await provider.list(sessionId, signal)
      signal.throwIfAborted()
      for (const point of checkpoints) {
        const seq = anchors.get(point.turn)
        if (seq === undefined || !/^[a-f0-9-]{36}$/iu.test(point.id)) continue
        const counts = [point.files, point.added, point.deleted]
        if (!Number.isSafeInteger(point.time) || counts.some(n => !Number.isSafeInteger(n) || n < 0)) continue
        const entry: LocatedRow = { seq, row: { kind: 'checkpoint', time: point.time, turn: point.turn,
          checkpoint: point.id, changes: { files: point.files, added: point.added, deleted: point.deleted } } }
        rows.push(entry)
      }
      rows.sort((a, b) => a.seq - b.seq || a.row.time - b.row.time)
    } catch {
      signal.throwIfAborted()
      checkpointError = true
    }
  }
  if (source.binding(sessionId) !== binding) throw new Error('history')
  return { rows, checkpointError }
}
