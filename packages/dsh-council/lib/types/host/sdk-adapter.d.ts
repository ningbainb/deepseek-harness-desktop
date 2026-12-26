import type { Context } from '@deepseek-ai/cordis';
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands';
import type { LlmRuntime } from '@deepseek-ai/dsh-llm';
import { type CouncilInput, type ModelRoute } from '../core/protocol.ts';
import { type CouncilModel } from '../core/conduct.ts';
export type { CommandInvocation, CommandResult, Context };
declare module '@deepseek-ai/dsh-llm/types' {
    interface LlmRequestPurposeMap {
        'community-council': true;
    }
}
export declare function watchRelayCredential(ctx: Context, changed: AbortController): () => void;
export declare function selectCouncilRoutes(llm: LlmRuntime, current: ModelRoute | undefined, input: CouncilInput, signal: AbortSignal): Promise<ModelRoute[]>;
export declare function makeCouncilModel(ctx: Context, invocation: CommandInvocation): CouncilModel;
