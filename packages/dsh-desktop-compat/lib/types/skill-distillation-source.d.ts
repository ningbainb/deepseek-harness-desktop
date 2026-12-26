import type { Context } from '@deepseek-ai/cordis';
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import { type WorkspaceDirectories } from './workspace-directory.ts';
export interface SkillDistillationStep {
    kind: 'calendar-all-day' | 'calendar-timed' | 'calendar-mixed' | 'epub' | 'zip' | 'file-ops' | 'shell-test' | 'spreadsheet' | 'document' | 'code-review';
    recovered: boolean;
}
interface SkillDistillationInput {
    sessionId: string;
    workspaceId: string;
    requestId: string;
    promptDigest: string;
    afterSeq: number;
    startedAt: number;
    finishedAt: number;
}
export interface DesktopSkillDistillationSource {
    read(input: SkillDistillationInput, signal?: AbortSignal): Promise<readonly SkillDistillationStep[] | undefined>;
}
type Services = {
    sessionQuery: Pick<SessionQueryEngine, 'readEvent'>;
    sessions: Pick<Context['sessions'], 'get'>;
    workspaceRegistry: Pick<Context['workspaceRegistry'], 'list'> & WorkspaceDirectories;
};
export declare function createDesktopSkillDistillationSource({ sessionQuery, sessions, workspaceRegistry }: Services): DesktopSkillDistillationSource;
export {};
