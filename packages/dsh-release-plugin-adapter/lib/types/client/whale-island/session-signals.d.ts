import type { Context, HostObservable } from '../sdk-adapter.ts';
export type SessionState = 'idle' | 'running' | 'waiting' | 'completed' | 'failed' | 'stopped';
type ReviewKind = 'question' | 'approval' | 'plan-review';
export type SessionTarget = {
    key: string;
    label: string;
    state: SessionState;
    current: boolean;
    review?: ReviewKind;
};
/** Workspace identity, labels and target keys belong to the trusted workbench, never the scene. */
export type SessionSignals = {
    state: SessionState;
    running: number;
    waiting: number;
    workspaceId?: string;
    targets: SessionTarget[];
};
type SessionId = Parameters<Context['sessions']['binding']>[0];
type WorkspaceList = HostObservable<{
    readonly phase: 'pending' | 'ready';
    readonly state: 'idle' | 'loading' | 'error';
    readonly items: readonly {
        workspaceId: string;
        sessionIds: readonly SessionId[];
    }[];
    readonly archivedSessionIds: readonly SessionId[];
}>;
export declare function mainSessionId(catalog: ReturnType<Context['sessions']['list']['getSnapshot']>): SessionId | undefined;
export declare function sessionWorkspace(id: SessionId, registry: ReturnType<WorkspaceList['getSnapshot']>): {
    workspaceId: string;
    sessionIds: readonly SessionId[];
} | null | undefined;
/** One watch per mounted island. Workbench navigation is only called from the parent picker. */
export declare function watchSessionSignals(ctx: Context, notify: (signals: SessionSignals) => void): {
    open: (key: string, onOpened?: (id: string) => void) => Promise<boolean>;
    dispose: () => void;
};
export {};
