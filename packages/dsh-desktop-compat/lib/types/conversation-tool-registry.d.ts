import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
/**
 * RC1 reads included definitions at each model step and again at dispatch.
 * Consent and the local principal can change within the lifetime of an Agent.
 * Keep the definitions stable, but never cache a decision across those reads.
 */
export declare function includeConversationTools(ctx: Context, definitions: readonly ToolDefinition[], eligible: (agent: Agent) => boolean): () => void;
