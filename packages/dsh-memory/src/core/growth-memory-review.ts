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

export type GrowthMemoryReviewDecision =
  | { kind: 'ready'; contentDigest: string }
  | { kind: 'unusable' }
  | { kind: 'retry' }

export const DEFAULT_GROWTH_MEMORY_REVIEW_STATE: Readonly<GrowthMemoryReviewState> = {
  enabled: false, revision: 0, pending: 0,
}
