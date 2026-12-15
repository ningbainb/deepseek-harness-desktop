import { type IslandRecord } from '../../core/island.ts';
import type { BoardTask } from './board-link.ts';
import type { SessionSignals } from './session-signals.ts';
export declare const specimens: readonly ["butterfly", "bee", "ladybird", "moth", "dragonfly", "star"];
export type Specimen = typeof specimens[number];
export type WorkRequest = {
    action: 'sessions';
} | {
    action: 'focus';
    taskId?: string;
} | {
    action: 'task';
    text: string;
} | {
    action: 'skill';
    species: number;
};
/** A scene can request a host preview, never identify a task or choose a conversation. */
export declare function sceneRequest(input: unknown): WorkRequest | undefined;
/** Local suggestion only. The user may choose any accessible target before starting. */
export declare function suggestedTarget(title: string): number;
export interface Trip {
    workspaceId: string;
    task: BoardTask;
    species: number;
    ready: boolean;
    note: string;
}
type JourneySnapshot = {
    trip?: Trip;
    invitation?: string;
};
type StationNote = {
    note: string;
    includeReport: boolean;
};
/** Window-local only. A return to chat, a scene switch, or a store refresh need not end a trip. */
export declare class Journey {
    private listeners;
    private snapshot;
    private parked;
    private stationNotes;
    getSnapshot: () => JourneySnapshot;
    subscribe: (listener: () => void) => () => void;
    private set;
    /** Leave other projects' drafts in their own window-local slot. Never put them in the game record. */
    select(workspaceId?: string): void;
    /** Only game-authored input may return to the same workspace's station. */
    station(workspaceId?: string): StationNote | undefined;
    remember(workspaceId: string | undefined, note: unknown, includeReport: unknown): void;
    invite(id: string): void;
    accept(): string | undefined;
    start(workspaceId: string, task: BoardTask, species: number): void;
    review(task: BoardTask): void;
    note(value: string): void;
    /** Called only for accepted scene saves, never while importing or restoring a backup. */
    caught(before: IslandRecord, after: IslandRecord): void;
    end(): void;
    dispose: () => void;
}
/** Construct by allowlist. Do not project titles, workspace keys, draft text or session lists. */
export declare function islandPulse(signals: SessionSignals, board: boolean, trip?: Trip): {
    focus?: {
        state: "ready" | "active";
        species: number;
    } | undefined;
    state: import("./session-signals.ts").SessionState;
    running: number;
    waiting: number;
    board: boolean;
};
export type IslandPulse = ReturnType<typeof islandPulse>;
export {};
