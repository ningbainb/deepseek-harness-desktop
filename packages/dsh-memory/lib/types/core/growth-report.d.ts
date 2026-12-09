export declare const GROWTH_REPORT_PATH = "/api/dsh-task-board/v3/growth-report";
export declare const GROWTH_REPORT_MEMORY_SERVICE = "dshMemoryGrowthReport";
export type GrowthReportPeriod = 'day' | 'week' | 'month';
export interface GrowthReportWindow {
    period: GrowthReportPeriod;
    startAt: number;
    asOf: number;
}
export declare function isGrowthReportPeriod(value: unknown): value is GrowthReportPeriod;
export declare function growthReportWindow(period: GrowthReportPeriod, asOf: number): GrowthReportWindow;
export declare function isGrowthReportWindow(value: unknown): value is GrowthReportWindow;
export interface GrowthReportDailyCount {
    day: string;
    count: number;
}
export interface MemoryGrowthReport {
    decisions?: {
        confirmed: number;
        dismissed: number;
    };
    dailyConfirmed?: GrowthReportDailyCount[];
    conversation?: {
        corrections: number;
        memoryRequests: number;
    };
}
export interface GrowthReportSnapshot<T> {
    report: T;
    isCurrent: () => boolean;
}
export type GrowthReportMemorySource = (principalId: string, window: GrowthReportWindow) => Promise<GrowthReportSnapshot<MemoryGrowthReport> | undefined>;
export interface GrowthReportSkillChange {
    name: string;
    kind: 'stable' | 'rollback' | 'paused';
    version: number;
    restoredVersion?: number;
    occurredAt: number;
}
export interface GrowthReportFailureAttribution {
    category: string;
    count: number;
}
export interface GrowthReportTrendPoint {
    day: string;
    accepted: number;
    needsWork: number;
    confirmedMemories: number;
    skillReused: number;
}
export interface TaskBoardGrowthReport {
    tasks?: {
        accepted: number;
        needsWork: number;
        firstAccepted: number;
        firstReviewed: number;
        acceptedDuration?: {
            medianMs: number;
            samples: number;
        };
    };
    skills?: {
        reused: number;
        verified: number;
        failed: number;
        rolledBack: number;
        changes?: GrowthReportSkillChange[];
    };
    evaluation?: {
        requests: number;
        meteredRequests: number;
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
    };
    trends?: GrowthReportTrendPoint[];
}
export interface GrowthReport extends TaskBoardGrowthReport {
    window: GrowthReportWindow;
    memory?: MemoryGrowthReport;
    automation?: {
        succeeded: number;
        failed: number;
    };
    failureAttribution?: GrowthReportFailureAttribution[];
    unavailable?: ('memory' | 'taskBoard')[];
}
//# sourceMappingURL=growth-report.d.ts.map