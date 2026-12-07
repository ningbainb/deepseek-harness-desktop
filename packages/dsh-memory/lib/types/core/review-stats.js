export const DEFAULT_MEMORY_REVIEW_STATS = {
    mode: 'off', revision: 0, confirmed: 0, dismissed: 0,
};
export function isMemoryReviewMode(value) {
    return value === 'off' || value === 'active' || value === 'paused';
}
