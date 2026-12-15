import type { IslandController } from './controller.ts';
import { boardFailure, type BoardLink, type BoardTask } from './board-link.ts';
import { type SessionSignals } from './session-signals.ts';
import { type WorkRequest } from './work-state.ts';
type Review = {
    source: BoardTask;
    latest?: BoardTask;
    failed?: ReturnType<typeof boardFailure>;
};
export declare function useWorkbench(controller: IslandController, blocked: boolean): {
    request: WorkRequest | undefined;
    open: (intent: WorkRequest) => void;
    close: () => void;
    play: () => void;
    openBoard: (id?: string) => boolean;
    openSession: (key: string) => Promise<boolean>;
    signals: SessionSignals;
    pulse: {
        focus?: {
            state: "ready" | "active";
            species: number;
        } | undefined;
        state: import("./session-signals.ts").SessionState;
        running: number;
        waiting: number;
        board: boolean;
    };
    board: BoardLink | undefined;
    explore: number;
    trip: import("./work-state.ts").Trip | undefined;
    journey: import("./work-state.ts").Journey;
    revision: Review | undefined;
    recheck: () => void;
    append: (text: string) => boolean;
    connected: boolean;
};
export type Workbench = ReturnType<typeof useWorkbench>;
export {};
