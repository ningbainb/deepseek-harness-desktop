export const GROWTH_MEMORY_REVIEW_IDLE_SERVICE = 'growthMemoryReviewWhenIdle'

export type GrowthMemoryReviewWhenIdle = (allowsIdleWork: () => boolean | Promise<boolean>) => Promise<boolean>
