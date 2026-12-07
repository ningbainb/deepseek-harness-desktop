import type { MemoryItem } from './schema.ts'

export const TURN_CANDIDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000

export interface RetainedTurnCandidate {
  item: MemoryItem
  key: string
}

export interface TurnRetention {
  enabled: boolean
  revision: number
}

export interface TurnQueueState extends TurnRetention {
  candidates: RetainedTurnCandidate[]
}
