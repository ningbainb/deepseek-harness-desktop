import type { GrowthMemoryReviewDecision, GrowthMemoryReviewWork } from '../core/growth-memory-review.ts';
import { type GrowthObservationSource } from '../core/growth-observations.ts';
import type { MemorySessionLifecycle } from '../index.ts';
import { type GrowthCapturePersistence } from './turn-growth-durable-source.ts';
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
export type ReadGrowthMemoryRequest = (source: GrowthObservationSource, isAllowed: ReviewPermission, signal?: AbortSignal) => Promise<GrowthMemoryReviewRead>;
interface GrowthMemoryRequestReader {
    readEvent: MemorySessionLifecycle['readEvent'];
    isAllowed: ReviewPermission;
    persistence?: GrowthCapturePersistence;
    signal?: AbortSignal;
}
interface IdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork> {
    read: ReadGrowthMemoryRequest;
    next(): Promise<Work | undefined>;
    verify(work: Work): boolean | Promise<boolean>;
    hasSourceAccess(work: Work): boolean | Promise<boolean>;
    finish(work: Work, decision: GrowthMemoryReviewDecision): Promise<boolean>;
    signal?: AbortSignal;
}
/** Recover the authorized exact request body for this review only. */
export declare function readGrowthMemoryRequest(evidence: GrowthObservationSource, { readEvent, isAllowed, persistence, signal }: GrowthMemoryRequestReader): Promise<GrowthMemoryReviewRead>;
/** Process one due source using the existing idle lease and the ledger's atomic publication. */
export declare function createIdleGrowthMemoryReview<Work extends GrowthMemoryReviewWork>({ read, next, verify, hasSourceAccess, finish, signal, }: IdleGrowthMemoryReview<Work>): (allowsIdleWork: ReviewPermission) => Promise<boolean>;
export {};
//# sourceMappingURL=growth-memory-review.d.ts.map