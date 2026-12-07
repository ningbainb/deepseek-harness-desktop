import type { GrowthMemoryReviewDecision, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts';
import { type GrowthObservationSource } from '../core/growth-observations.ts';
import type { MemorySessionLifecycle } from '../index.ts';
type ReviewPermission = () => boolean | Promise<boolean>;
export type GrowthMemoryReviewRead = {
    kind: 'ready';
    content: string;
    contentDigest: string;
} | {
    kind: 'unusable';
} | {
    kind: 'deferred';
} | {
    kind: 'retry';
};
interface GrowthMemoryRequestReader {
    readEvent: MemorySessionLifecycle['readEvent'];
    isAllowed: ReviewPermission;
    signal?: AbortSignal;
}
interface IdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork> {
    readEvent: GrowthMemoryRequestReader['readEvent'];
    next(): Promise<Work | undefined>;
    verify(work: Work): boolean | Promise<boolean>;
    hasSourceAccess(work: Work): boolean | Promise<boolean>;
    finish(work: Work, decision: GrowthMemoryReviewDecision): Promise<boolean>;
    signal?: AbortSignal;
}
/** Recover the authorized exact request body for this review only. */
export declare function readGrowthMemoryRequest(evidence: GrowthObservationSource, { readEvent, isAllowed, signal }: GrowthMemoryRequestReader): Promise<GrowthMemoryReviewRead>;
/** Process one due source using the existing idle lease and the ledger's atomic publication. */
export declare function createIdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork>({ readEvent, next, verify, hasSourceAccess, finish, signal, }: IdleGrowthMemoryReview<Work>): (allowsIdleWork: ReviewPermission) => Promise<boolean>;
export {};
//# sourceMappingURL=growth-memory-review.d.ts.map