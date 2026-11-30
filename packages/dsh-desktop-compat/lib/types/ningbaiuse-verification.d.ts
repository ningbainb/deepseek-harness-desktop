import type { ToolExecution } from '@deepseek-ai/dsh-tools';
/** Bind one explicit status check to the final result of one admitted action and the next native read. */
export declare function nativeStatusChecks(): {
    arm: (exec: ToolExecution, goal?: string) => void;
    start: (exec: ToolExecution) => void;
    finish: (exec: ToolExecution, failed: boolean) => void;
    read: (exec: ToolExecution, text: string, value: unknown) => string | undefined;
    clear: (session: object) => boolean;
};
