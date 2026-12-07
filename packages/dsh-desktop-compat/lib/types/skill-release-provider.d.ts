import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
interface SkillReference {
    name: string;
    version: number;
    digest: string;
    revision: number;
    description: string;
}
export interface SkillReleaseSource {
    hasActiveTrial?(sessionId: string): Promise<boolean>;
    catalog(sessionId: string): Promise<SkillReference[] | undefined>;
    load(sessionId: string, reference: Omit<SkillReference, 'description'>): Promise<{
        skill: SkillReference;
        body: string;
    } | undefined>;
    subscribe(listener: () => void): () => void;
}
export declare function installSkillReleaseProviders(ctx: Context, source: SkillReleaseSource): {
    ensureProvider: (agent: Agent) => Promise<void>;
    dispose(): Promise<void>;
};
export {};
