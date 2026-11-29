import type { Context } from '@deepseek-ai/cordis';
interface Selection {
    provider: string;
    model: string;
}
export declare function foldHome(text: string, home: string): string;
export declare function createOutboundPromptDlp(ctx: Context): {
    prepare(selection: Selection, texts: readonly string[]): readonly string[] | undefined;
};
export declare function isSessionLoopback(ctx: Context, sessionId: string): Promise<boolean>;
export declare function installPromptPrivacy(ctx: Context): void;
export {};
//# sourceMappingURL=prompt-privacy.d.ts.map