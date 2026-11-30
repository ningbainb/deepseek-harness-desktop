import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { type TargetView } from './ningbaiuse-observation.ts';
/** Scoped, one-action authority. Retain only the displayed native locators, never page contents. */
export declare function targetEvidence(): {
    start: (exec: ToolExecution, focused: boolean) => void;
    finish: (exec: ToolExecution, view?: TargetView, nativeText?: string, resultValue?: unknown) => void;
    check: (exec: ToolExecution, dispatch?: boolean, plan?: "ordered" | "planned" | "blocked") => string | undefined;
    consumed: (exec: ToolExecution) => boolean;
    revoke: (session: object) => void;
};
