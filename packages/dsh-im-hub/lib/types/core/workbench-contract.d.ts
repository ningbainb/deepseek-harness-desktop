/** In-process Cordis contracts. Hosts own all identifiers and access decisions. */
export type ActivityStatus = 'running' | 'approval' | 'question' | 'completed' | 'failed' | 'interrupted' | 'blocked';
export interface ActivityRow {
    hostId: string;
    sessionId: string;
    eventId: string;
    eventType: string;
    status: ActivityStatus;
    sequence?: number;
    timestamp: number;
    taskId?: string;
    requestId?: string;
    title?: string;
    model?: string;
    detailRef?: string;
}
export interface WorkbenchSnapshot {
    host: {
        id: string;
        name: string;
        platform: string;
        kind: 'local';
        capabilities: string[];
    };
    rows: ActivityRow[];
    cursor: string;
    more: boolean;
    boardFailed?: boolean;
}
export interface WorkbenchService {
    approvals?: {
        canReview(request: object): boolean;
        claim(request: object, decision: 'allowed-once' | 'rejected'): boolean;
        confirm(request: object, decision: 'allowed-once' | 'rejected'): Promise<boolean>;
        observe(request: object, listener: (outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable') => void): () => void;
    };
    snapshot(): Promise<WorkbenchSnapshot>;
    wait(cursor: string, signal: AbortSignal): Promise<WorkbenchSnapshot | null>;
    detail(id: string): {
        sessionId: string;
        toolName: string;
        arguments: string;
        reviewId: string;
    } | undefined;
    decide(id: string, decision: 'rejected' | 'allowed-once', reviewId: string): boolean | Promise<boolean>;
}
export interface BoardActivitySource {
    read(): Promise<ReadonlyArray<Pick<ActivityRow, 'sessionId' | 'taskId' | 'title' | 'timestamp' | 'status' | 'eventId'>>>;
}
//# sourceMappingURL=workbench-contract.d.ts.map