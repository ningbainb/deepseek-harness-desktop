import type { ChatSnapshot } from './sdk-adapter.ts';
export type ReplayKind = 'user' | 'assistant' | 'started' | 'completed' | 'failed' | 'interrupted' | 'blocked' | 'limited' | 'forked' | 'toolStarted' | 'toolCompleted' | 'toolFailed' | 'toolRejected' | 'checkpoint';
export interface ReplayRow {
    readonly kind: ReplayKind;
    readonly time: number;
    readonly text?: string;
    readonly durationMs?: number;
    readonly turn?: number;
    readonly changes?: {
        readonly files: number;
        readonly added: number;
        readonly deleted: number;
    };
    readonly checkpoint?: string;
}
export interface LocatedRow {
    seq: number;
    messageId?: string;
    row: ReplayRow;
}
/** The Chat target has already applied replacements, compaction and visibility. */
export declare function shareTranscript(snapshot: ChatSnapshot, singleMessage?: string): LocatedRow[];
export declare function selectShareRows(rows: LocatedRow[], first: number, last: number): ReplayRow[];
//# sourceMappingURL=share-transcript.d.ts.map