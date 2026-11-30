import type { Context } from '@deepseek-ai/cordis';
import { type AgentLike, type ToolRegistrationSpec } from '../core/host-types.ts';
import type { WorkspaceWriteCheck } from './workspace-writes.ts';
export declare function resolveCodeWorkspace(ctx: Context, agent?: AgentLike, signal?: AbortSignal): Promise<string | undefined>;
export declare function withEditWorkspace(ctx: Context, exec: Parameters<ToolRegistrationSpec['execute']>[1], preview: boolean, run: (root: string, agent: AgentLike, checkWrite: WorkspaceWriteCheck) => Promise<unknown>): Promise<unknown>;
//# sourceMappingURL=edit-workspace.d.ts.map