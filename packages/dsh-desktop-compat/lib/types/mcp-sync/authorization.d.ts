import type { Context } from '@deepseek-ai/cordis';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
type Agent = NonNullable<ToolRunContext['agent']>;
export declare function localConversationOwner(ctx: Context, agent?: Agent): Agent | undefined;
export declare function requireLocalOwner(ctx: Context, exec: ToolRunContext): Agent;
export declare function approveOnce(ctx: Context, exec: ToolRunContext, toolName: string, en: string, zh: string): Promise<void>;
export {};
