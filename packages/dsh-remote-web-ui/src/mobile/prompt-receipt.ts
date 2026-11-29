import type { HistoryEntry } from '../mobile-contract.ts'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Same durable input provenance that the Session controller uses for admission. */
export function hasPromptReceipt(entries: readonly HistoryEntry[], requestId: string): boolean {
  for (const { event } of entries) {
    const data: unknown = event.data
    if (!record(data)) continue
    const inserted = event.type === 'agent/inbox/spliced' ? data.inserted : undefined
    const messages = event.type === 'user/message' ? [data] : Array.isArray(inserted) ? inserted : []
    for (const item of messages) {
      if (!record(item) || !record(item.source)) continue
      if ((item.source.kind === 'user' || item.source.kind === 'retry') && item.source.rpcId === requestId) return true
    }
  }
  return false
}
