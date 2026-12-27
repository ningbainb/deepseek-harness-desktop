import type { Context } from '@deepseek-ai/cordis';
import { type GenerateOptions } from '@deepseek-ai/dsh-llm';
type HeaderRequest = Readonly<Pick<GenerateOptions<string>, 'provider' | 'model' | 'sessionId'> & {
    baseURL: string;
    purpose?: string;
}>;
export interface PiAiEvents {
    on(name: 'llm-pi-ai/request-headers', listener: (request: HeaderRequest, headers: Headers, next: () => Headers) => Headers): void;
}
/** The SDK freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export declare function installModelRetryGuard(ctx: Context): (request: GenerateOptions<string>) => object | undefined;
export {};
