export type MemoryReviewMode = 'off' | 'active' | 'paused'

export interface MemoryReviewStats {
  mode: MemoryReviewMode
  revision: number
  confirmed: number
  dismissed: number
}

export const DEFAULT_MEMORY_REVIEW_STATS: Readonly<MemoryReviewStats> = {
  mode: 'off', revision: 0, confirmed: 0, dismissed: 0,
}

export function isMemoryReviewMode(value: unknown): value is MemoryReviewMode {
  return value === 'off' || value === 'active' || value === 'paused'
}
