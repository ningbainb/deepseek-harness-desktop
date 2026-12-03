import type { Context } from '@deepseek-ai/cordis';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { type DlpRules } from '../core/dlp-scanner.ts';
export declare function createOriginalSendGrants(now?: () => number): {
    authorize(session: string, provider: string, model: string, digest: string): void;
    consume(session: string, provider: string, model: string, text: string): boolean;
};
export type OriginalSendGrants = ReturnType<typeof createOriginalSendGrants>;
interface OutboundProjection {
    needsApproval: boolean;
    unapprovedUserText: boolean;
    unprojectable: boolean;
    replacements: Map<string, string>;
    request: GenerateOptions;
}
/** Build a detached provider projection. Message identities and durable inputs are unchanged. */
export declare function projectOutboundPrompt(request: GenerateOptions, rules: DlpRules, allowDirectUser?: (text: string) => boolean): OutboundProjection;
export declare function createOutboundAnswerDecoder(replacements: Map<string, string>): {
    restore: (text: string) => string;
    flush: (index: number) => string;
    indexes: () => MapIterator<number>;
    clear: () => void;
    push(index: number, value: string): string;
};
/** Restore only user-visible prose, including placeholders split across deltas. */
export declare function restoreOutboundAnswer(stream: AsyncIterable<StreamChunk>, replacements: Map<string, string>): AsyncIterable<StreamChunk>;
export declare function installGlobalOutboundDlp(ctx: Context, grants: OriginalSendGrants, isLoopback: (options: GenerateOptions) => boolean, shouldRestore?: (sessionId: string) => boolean): void;
export {};
//# sourceMappingURL=outbound-dlp.d.ts.map