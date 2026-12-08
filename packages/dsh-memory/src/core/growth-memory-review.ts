import type { GrowthObservationSource } from './growth-observations.ts'

export interface GrowthMemoryReviewState {
  enabled: boolean
  revision: number
  pending: number
}

export interface GrowthMemoryReviewWork {
  source: GrowthObservationSource
  growthRevision: number
  reviewRevision: number
}

export interface GrowthMemoryReviewCandidate {
  id: string
  key: string
  source: GrowthObservationSource
  createdAt: number
  contentDigest: string
  reviewRevision: number
}

export function sameGrowthMemoryReviewSource(left: GrowthObservationSource, right: GrowthObservationSource): boolean {
  return left.sessionId === right.sessionId && left.workspaceId === right.workspaceId && left.seq === right.seq
    && left.time === right.time && left.inputSeq === right.inputSeq && left.inputTime === right.inputTime && left.kind === right.kind
}

export function sameGrowthMemoryReviewCandidate(left: GrowthMemoryReviewCandidate, right: GrowthMemoryReviewCandidate): boolean {
  return left.id === right.id && left.key === right.key && left.reviewRevision === right.reviewRevision
    && left.createdAt === right.createdAt && left.contentDigest === right.contentDigest
    && sameGrowthMemoryReviewSource(left.source, right.source)
}

export type GrowthMemoryReviewDecision =
  | { kind: 'ready'; contentDigest: string }
  | { kind: 'unusable' }
  | { kind: 'retry' }

export type GrowthMemoryReviewRead =
  | { kind: 'ready'; content: string; contentDigest: string }
  | { kind: 'unusable' }
  | { kind: 'deferred' }
  | { kind: 'retry' }

export const DEFAULT_GROWTH_MEMORY_REVIEW_STATE: Readonly<GrowthMemoryReviewState> = {
  enabled: false, revision: 0, pending: 0,
}
