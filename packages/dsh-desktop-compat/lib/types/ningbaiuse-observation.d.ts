import type { FieldRequest } from './ningbaiuse-form.ts';
/** A view of an already rendered, authorized native observation. References belong to the driver. */
export interface ObservationOptions {
    query?: string;
    offset?: number;
    limit?: number;
}
export declare const MAX_OBSERVATION_ROWS = 40;
export declare const NO_SELECTION = "Stop. ref=NONE index=-1";
/** Detach a retained row or locator from its potentially much larger native snapshot. */
export declare function detachObservationText(value: string): string;
export interface TargetView {
    state: 'ready' | 'none' | 'ambiguous';
    refs: string[];
    selectors: string[];
    field?: FieldRequest;
    checked?: boolean;
    plannedGoal?: string;
    semantic?: SemanticControl;
}
export interface SemanticControl {
    label: string;
    group: string;
}
export declare const hasNativeNotice: (text: string) => boolean;
/** Match only explicit native formats. Unknown output, notices and image blocks remain with their provider. */
export declare function projectObservation(text: string, options?: ObservationOptions, selection?: (view: TargetView) => void, goal?: string, captureSemantic?: boolean): string;
export declare function projectPlannedObservation(text: string, options: ObservationOptions | undefined, selection: (view: TargetView) => void, goal: string): string;
export declare function findSemanticControl(text: string, matches: (control: SemanticControl) => boolean, field?: FieldRequest): TargetView | undefined;
