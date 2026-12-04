import type { Context } from '@deepseek-ai/cordis';
interface Selection {
    provider: string;
    model: string;
}
export declare function foldHome(text: string, home: string): string;
export declare function loopback(ctx: Context, selection?: Selection): boolean;
export declare function createOutboundPromptDlp(ctx: Context): {
    withExternalDelivery<T>(sessionId: string, run: () => Promise<T>): Promise<T>;
    shouldRestore(sessionId: string): boolean;
    protectAcpPrompt(text: string, approve?: () => Promise<boolean>): Promise<{
        text: string;
        decoder?: undefined;
    } | {
        text: string;
        decoder: {
            restore: (text: string) => string;
            flush: (index: number) => string;
            indexes: () => MapIterator<number>;
            clear: () => void;
            push(index: number, value: string): string;
        };
    } | undefined>;
    prepare(selection: Selection, texts: readonly string[], { unattended }?: {
        unattended?: boolean | undefined;
    }): readonly string[] | undefined;
    restore(parts: readonly string[], answer: string): string;
};
export declare function sessionLlmSelection(ctx: Context, sessionId: string): Promise<Selection | undefined>;
export declare function isSessionLoopback(ctx: Context, sessionId: string): Promise<boolean>;
export declare function installPromptPrivacy(ctx: Context): void;
export {};
//# sourceMappingURL=prompt-privacy.d.ts.map