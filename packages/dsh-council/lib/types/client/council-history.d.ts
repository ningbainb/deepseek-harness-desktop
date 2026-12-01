export interface CouncilOutcome {
    kind: 'success' | 'error';
    text?: string;
}
export interface CouncilHistoryRow {
    id: string;
    outcome: CouncilOutcome | null;
}
interface SessionEntry {
    type: string;
    event: {
        type: string;
        data?: unknown;
    };
}
export interface CouncilEventSource {
    subscribe(listener: () => void): () => void;
    getSnapshot(): {
        entries: readonly SessionEntry[];
    };
}
export declare function recentCouncils(entries: readonly SessionEntry[]): CouncilHistoryRow[];
export {};
