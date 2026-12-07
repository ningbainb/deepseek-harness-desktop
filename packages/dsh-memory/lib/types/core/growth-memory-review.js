export function sameGrowthMemoryReviewSource(left, right) {
    return left.sessionId === right.sessionId && left.workspaceId === right.workspaceId && left.seq === right.seq
        && left.time === right.time && left.inputSeq === right.inputSeq && left.inputTime === right.inputTime && left.kind === right.kind;
}
export function sameGrowthMemoryReviewCandidate(left, right) {
    return left.id === right.id && left.key === right.key && left.reviewRevision === right.reviewRevision
        && left.createdAt === right.createdAt && left.contentDigest === right.contentDigest
        && sameGrowthMemoryReviewSource(left.source, right.source);
}
export const DEFAULT_GROWTH_MEMORY_REVIEW_STATE = {
    enabled: false, revision: 0, pending: 0,
};
