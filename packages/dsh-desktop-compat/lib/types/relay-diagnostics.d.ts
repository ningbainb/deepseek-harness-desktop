import type { Context } from '@deepseek-ai/cordis';
import { type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { type RelayHistory } from './relay-delivery.ts';
type Request = GenerateOptions<string>;
/** Keep only a small in-memory projection of relay attempts. Never use
 * diagnostic metadata to decide whether or how to send an inference. */
export declare function installRelayDiagnostics(ctx: Context, stepGroup: (request: Request) => object | undefined): RelayHistory;
export {};
