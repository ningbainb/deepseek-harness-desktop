import type { Context } from '@deepseek-ai/cordis';
import type { ToolCallId } from '@deepseek-ai/dsh-llm';
import { type ToolExecution } from '@deepseek-ai/dsh-tools';
import { type ToolRunContext } from './ningbaiuse-registry.ts';
import { type TargetView } from './ningbaiuse-observation.ts';
import { type Play, type PlayDriver, type PlayStep } from './ningbaiuse-play-store.ts';
type Agent = NonNullable<ToolExecution['agent']>;
type Session = Agent['session'];
type WindowIdentity = {
    window_id: number;
    pid: number;
};
type NativeView = {
    driver: PlayDriver;
    text: string;
    surface: string;
    window?: WindowIdentity & {
        snapshot_id: string;
    };
};
type Grounded = {
    ref: string;
    view: TargetView;
    group: string;
    control: string;
    locator: string;
};
type ReplayObservation = {
    kind: 'step';
    step: PlayStep;
    value?: string;
} | {
    kind: 'verify';
};
type ReplayCall = {
    id: ToolCallId;
    name: string;
    observation?: ReplayObservation;
    view?: NativeView;
    grounded?: Grounded;
    verified?: boolean;
    statusAlreadyVisible?: boolean;
};
type Running = {
    owner: Agent;
    scope: string;
    signal: AbortSignal;
    abort: AbortController;
    play?: Play;
    call?: ReplayCall;
    window?: WindowIdentity;
};
export declare function recordingGoal(text: string): string | undefined;
export declare function semanticReplay(ctx: Context, root?: string): {
    clear: (session: Session) => void;
    admit: (session: Session, message: string, count?: number, status?: string) => void;
    capturing: (exec: ToolExecution) => boolean;
    start: (exec: ToolExecution) => void;
    action: (exec: ToolExecution) => void;
    observe: (exec: ToolExecution, view: TargetView | undefined, text: string, value: unknown) => void;
    verify: (exec: ToolExecution, text: string, value: unknown) => string | undefined;
    finish: (exec: ToolExecution, failed: boolean) => void;
    current: (exec: ToolExecution) => Running | undefined;
    guard: (exec: ToolExecution) => string | undefined;
    read: (exec: ToolExecution, text: string, value: unknown) => {
        view?: TargetView;
        native?: NativeView;
    };
    execute: (exec: ToolRunContext, id: string, surface: "browser" | "computer", revoke: () => void) => Promise<string>;
};
export {};
