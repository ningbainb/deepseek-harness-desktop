import type { Context } from '@deepseek-ai/cordis';
import { type ToolExecution } from '@deepseek-ai/dsh-tools';
type Scope = {
    principalId: string;
    source: string;
};
export declare function routineScope(ctx: Context, exec: Pick<ToolExecution, 'agent'>): Scope | undefined;
export declare function desktopWorkspaceAllowed(ctx: Context, owner: string, workspaceId: string): boolean;
export declare function createPersonalRoutineWorkspaceResolver(ctx: Context): (owner: string) => Promise<{
    id: string;
    path: string;
} | undefined>;
export declare function preparePersonalRoutinePrompt(ctx: Context, selection: {
    provider: string;
    model: string;
}, prompt: string): string | undefined;
export declare function registerPersonalRoutineTool(ctx: Context): () => void;
export {};
