import type { Context } from '../sdk-adapter.ts';
export declare function trackComposer(ctx: Context): {
    capture: () => {
        sessionId: import("@deepseek-ai/dsh-session/types").SessionId | undefined;
        hasSelection: boolean;
        origin: {
            id: import("@deepseek-ai/dsh-session/types").SessionId;
            workspaceId: string;
            view: {
                range: {
                    anchor: {
                        path: number[];
                        offset: number;
                    };
                    focus: {
                        path: number[];
                        offset: number;
                    };
                    length: number;
                } | undefined;
                top: number | null;
                inputTop: number | undefined;
            };
        } | undefined;
        append(text: string): boolean;
        restore(signal: AbortSignal): void;
    };
    bookmark: (sessionId: string | undefined) => {
        range: {
            anchor: {
                path: number[];
                offset: number;
            };
            focus: {
                path: number[];
                offset: number;
            };
            length: number;
        } | undefined;
        top: number | null;
        inputTop: number | undefined;
    };
    resume(sessionId: string, workspaceId: string, view: ReturnType<(sessionId: string | undefined) => {
        range: {
            anchor: {
                path: number[];
                offset: number;
            };
            focus: {
                path: number[];
                offset: number;
            };
            length: number;
        } | undefined;
        top: number | null;
        inputTop: number | undefined;
    }>, signal: AbortSignal): void;
    dispose(): void;
};
