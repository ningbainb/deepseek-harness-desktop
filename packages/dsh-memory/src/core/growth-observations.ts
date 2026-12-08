import type { MemoryReviewMode } from './review-stats.ts'
import { isSafeMemoryId } from './schema.ts'

export interface GrowthObservationGrant {
  mode: MemoryReviewMode
  revision: number
}

export interface GrowthObservationState extends GrowthObservationGrant {
  corrections: number
  memoryRequests: number
  lastObservedAt?: number
}

export interface GrowthObservationSource {
  workspaceId?: string
  sessionId: string
  seq: number
  time: number
  inputSeq: number
  inputTime: number
  kind: 'correction' | 'memory-request'
}

export interface GrowthCaptureReference {
  source: GrowthObservationSource
  startSeq: number
  startTime: number
  turn: number
  inputDigest: string
}

export interface GrowthCaptureJob extends GrowthCaptureReference {
  revision: number
}

export interface GrowthCaptureQueue {
  jobs: GrowthCaptureJob[]
  nextRetryAt?: number
}

export const DEFAULT_GROWTH_OBSERVATION_STATE: Readonly<GrowthObservationState> = {
  mode: 'off', revision: 0, corrections: 0, memoryRequests: 0,
}

export function growthCaptureRetryDelay(attempt: number): number {
  return Math.min(1_000 * 2 ** attempt, 60_000)
}

function isPosition(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseGrowthObservationSource(value: unknown): GrowthObservationSource | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { workspaceId, sessionId, seq, time, inputSeq, inputTime, kind } = value as Record<string, unknown>
  if (!isSafeMemoryId(sessionId) || (workspaceId !== undefined && !isSafeMemoryId(workspaceId))
    || !isPosition(seq) || !isPosition(time) || !isPosition(inputSeq) || !isPosition(inputTime)
    || inputSeq >= seq || inputTime > time || (kind !== 'correction' && kind !== 'memory-request')) return undefined
  return { workspaceId, sessionId, seq, time, inputSeq, inputTime, kind }
}

export function parseGrowthCaptureReference(value: unknown): GrowthCaptureReference | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const { source, startSeq, startTime, turn, inputDigest } = value as Record<string, unknown>
  const item = parseGrowthObservationSource(source)
  if (!item || !isPosition(startSeq) || startSeq >= item.inputSeq || !isPosition(startTime) || startTime > item.inputTime
    || !isPosition(turn) || typeof inputDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(inputDigest)) return undefined
  return { source: item, startSeq, startTime, turn, inputDigest }
}
