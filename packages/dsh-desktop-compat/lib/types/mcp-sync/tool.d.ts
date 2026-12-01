import type { Context } from '@deepseek-ai/cordis';
import { McpSync } from './transaction.ts';
export declare function createDesktopMcpSyncTool(ctx: Context, sync: McpSync): import("@deepseek-ai/dsh-tools").ToolDefinition;
export declare function registerDesktopMcpSyncTool(ctx: Context): () => void;
