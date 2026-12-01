import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Client } from '@modelcontextprotocol/client';
type ReadAuthorization = (revision: string) => Promise<string | undefined>;
type StillOwned = (agent: Agent) => boolean;
export declare function withTencentDocsClient<T>(authorization: string, signal: AbortSignal, run: (client: Client, signal: AbortSignal) => Promise<T>): Promise<T>;
export declare function tencentDocsDefinitions(ctx: Context, agent: Agent, revision: string, signal: AbortSignal, authorizationFor: ReadAuthorization, stillOwned: StillOwned, withClient?: typeof withTencentDocsClient): Promise<ToolDefinition[]>;
export {};
