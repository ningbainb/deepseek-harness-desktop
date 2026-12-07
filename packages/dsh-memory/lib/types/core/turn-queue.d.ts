import { type MemoryItem } from './schema.ts';
export declare const TURN_CANDIDATE_RETENTION_MS: number;
export interface RetainedTurnCandidate {
    item: MemoryItem;
    key: string;
}
export interface MemoryTurnSource {
    sessionId: string;
    seq: number;
    time: number;
}
export declare function parseTurnSource(key: string): MemoryTurnSource | undefined;
export interface TurnRetention {
    enabled: boolean;
    revision: number;
}
export interface TurnQueueState extends TurnRetention {
    candidates: RetainedTurnCandidate[];
}
//# sourceMappingURL=turn-queue.d.ts.map