import type { ChatSnapshot, SessionId } from './sdk-adapter.ts';
import { type LocatedRow } from './share-transcript.ts';
interface CheckpointSummary {
    turn: number;
    id: string;
    time: number;
    files: number;
    added: number;
    deleted: number;
}
type SummaryProvider = {
    list(sessionId: string, signal: AbortSignal): Promise<readonly CheckpointSummary[]>;
};
interface ShareSource {
    binding(id: SessionId): {
        session: {
            getSnapshot(): {
                hasMore: boolean;
                historyLoadStatus: string;
                openState: string;
            };
            loadOlder(): Promise<void>;
        };
        eventSource: {
            getSnapshot(): {
                entries: readonly unknown[];
            };
        };
    } | undefined;
    snapshot(id: SessionId): ChatSnapshot | undefined;
    checkpoints(): SummaryProvider | undefined;
}
export declare function readShare(source: ShareSource, sessionId: SessionId, messageId: string, whole: boolean, signal: AbortSignal): Promise<{
    rows: LocatedRow[];
    checkpointError: boolean;
}>;
export {};
//# sourceMappingURL=share-reader.d.ts.map