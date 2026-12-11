import { type JsonRecord } from './mcp-apps.ts';
import type { PrivateAppKind } from './private-app.ts';
export interface Entry {
    id: string;
    text: string;
    detail?: string;
    cents?: number;
    currency?: string;
    stage?: number;
    done?: boolean;
    due?: number;
    repetitions?: number;
    fsrs?: JsonRecord;
}
export interface AppState {
    entries: Entry[];
    deadline?: number;
}
export declare function readAppState(kind: PrivateAppKind, raw: unknown): AppState | undefined;
export declare function updateEntry(state: AppState, id: string, stage: number, kind: PrivateAppKind): AppState;
//# sourceMappingURL=private-app-state.d.ts.map