import type { Context } from '@deepseek-ai/cordis';
import type { LlmFailure, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm';
type Route = {
    provider: string;
    model: string;
};
/** One bounded cache per Desktop host. No probing with user content or speculative model calls. */
export declare function createModelCapabilities(ctx: Context): {
    read: (route: Route) => LlmResolvedModelInfo | undefined;
    resolve: (provider: string, model: string) => Promise<LlmResolvedModelInfo | undefined>;
    observeFailure: (route: Route, failure: LlmFailure) => void;
    waitForRoute: (route: Route, signal?: AbortSignal) => Promise<void> | undefined;
    stats(): {
        known: number;
        vision: number;
        failed: number;
        restoredLookups: number;
        delayedRequests: number;
    };
    dispose(): void;
};
export {};
