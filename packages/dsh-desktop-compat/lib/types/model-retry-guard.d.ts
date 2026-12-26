import type { Context } from '@deepseek-ai/cordis';
/** The SDK freezes the route per step. Never replay a failed step on a stale
 * route, or silently resubmit its input to a different provider. */
export declare function installModelRetryGuard(ctx: Context): void;
