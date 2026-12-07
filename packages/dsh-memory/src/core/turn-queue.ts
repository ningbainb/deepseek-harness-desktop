import { isSafeMemoryId, type MemoryItem } from './schema.ts'

export const TURN_CANDIDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000

export interface RetainedTurnCandidate {
  item: MemoryItem
  key: string
}

export interface MemoryTurnSource {
  sessionId: string
  seq: number
  time: number
}

export function parseTurnSource(key: string): MemoryTurnSource | undefined {
  let value: unknown
  try { value = JSON.parse(key) } catch { return undefined }
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [sessionId, seq, time] = value
  if (!isSafeMemoryId(sessionId) || !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(time) || time < 0) return undefined
  return { sessionId, seq, time }
}

export interface TurnRetention {
  enabled: boolean
  revision: number
}

export interface TurnQueueState extends TurnRetention {
  candidates: RetainedTurnCandidate[]
}
