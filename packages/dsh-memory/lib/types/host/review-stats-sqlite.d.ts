import type { DatabaseSync } from 'node:sqlite';
import { type MemoryReviewMode, type MemoryReviewStats } from '../core/review-stats.ts';
export declare function initializeMemoryReview(db: DatabaseSync): void;
export declare function openMemoryReview(db: DatabaseSync): {
    read: (now: number) => MemoryReviewStats;
    readReport(startAt: number, asOf: number): {
        confirmed: number;
        dismissed: number;
    } | undefined;
    readDailyConfirmed(startAt: number, asOf: number): {
        day: string;
        count: number;
    }[];
    setMode(mode: MemoryReviewMode, expectedRevision: number, now: number): MemoryReviewStats;
    record(now: number, decision: "confirmed" | "dismissed"): void;
};
//# sourceMappingURL=review-stats-sqlite.d.ts.map