import { councilCommand, decodeCouncilResult } from '../core/protocol.ts'

export interface CouncilOutcome {
  kind: 'success' | 'error'
  text?: string
}

export interface CouncilHistoryRow {
  id: string
  outcome: CouncilOutcome | null
}

interface SessionEntry {
  type: string
  event: { type: string; data?: unknown }
}

export interface CouncilEventSource {
  subscribe(listener: () => void): () => void
  getSnapshot(): {
    entries: readonly SessionEntry[]
    revision?: number
    change?: { kind: string; entries?: readonly SessionEntry[] }
  }
}

export function councilHistoryReader(source: CouncilEventSource): () => CouncilHistoryRow[] {
  let previous: ReturnType<CouncilEventSource['getSnapshot']> | undefined
  let rows: CouncilHistoryRow[] = []
  return () => {
    const snapshot = source.getSnapshot()
    if (previous === snapshot) return rows
    const contiguous = previous?.revision !== undefined && snapshot.revision === previous.revision + 1
    previous = snapshot
    const { change } = snapshot
    // The SDK materializes the whole event window on first access to entries.
    if (contiguous && change?.kind === 'append' && change.entries?.every(entry => entry.type === 'transient')) return rows
    rows = recentCouncils(snapshot.entries)
    return rows
  }
}

export function recentCouncils(entries: readonly SessionEntry[]): CouncilHistoryRow[] {
  const councilRows = new Map<string, CouncilHistoryRow>()
  let start = entries.length
  let remaining = 1200
  while (start > 0 && remaining > 0) {
    if (entries[--start]!.type === 'event') remaining--
  }
  for (let i = start; i < entries.length; i++) {
    const entry = entries[i]!
    if (entry.type !== 'event') continue
    const { type, data } = entry.event
    if (type !== 'command/run' && type !== 'command/done' || !data || typeof data !== 'object') continue
    const fields = data as { commandId?: unknown; name?: unknown; kind?: unknown; text?: unknown }
    const { commandId: id } = fields
    if (typeof id !== 'string') continue
    if (type === 'command/run' && fields.name === councilCommand) councilRows.set(id, { id, outcome: null })
    if (type !== 'command/done' || fields.kind !== 'success' && fields.kind !== 'error') continue
    const { kind } = fields
    const text = typeof fields.text === 'string' ? fields.text : undefined
    if (!councilRows.has(id) && !decodeCouncilResult(text)) continue
    councilRows.set(id, { id, outcome: { kind, ...(text === undefined ? {} : { text }) } })
  }
  return [...councilRows.values()].slice(-8).reverse()
}
