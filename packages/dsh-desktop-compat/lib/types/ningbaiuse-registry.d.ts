import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools';
export { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
export type { ToolRunContext } from '@deepseek-ai/dsh-tools';
/** Read the Agent's root outside registry callbacks. A PTC root exposes only its program entry. */
export declare function rootTools(ctx: Context, agent: Agent): readonly ToolDefinition[];
/** A live entry must be the exact one the model saw, including after a provider remount. */
export declare function admittedTools(ctx: Context, exec: ToolExecution): readonly ToolDefinition[];
/** Scope a helper to exact Agents, retaining the root's own restrictions on both it and the native tools. */
export declare function registerAgentTool(ctx: Context, tool: ToolDefinition, eligible: (agent: Agent) => boolean): {
    refresh: (session: Agent["session"]) => void;
    refreshAll: () => void;
};
