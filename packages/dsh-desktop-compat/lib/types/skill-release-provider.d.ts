import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type TokenUsage } from '@deepseek-ai/dsh-llm';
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
    recordTrialUse?(sessionId: string, evidence: SkillTrialUseEvidence): Promise<void>;
    subscribe(listener: () => void): () => void;
}
export interface SkillTrialUseEvidence {
    id: string;
    references: Omit<SkillReference, 'description'>[];
    inputIds: string[];
    inputRequestIds: string[];
    startedAt: number;
    finishedAt: number;
    outcome: 'completed' | 'cancelled' | 'failed';
    provider: string;
    model: string;
    usage?: TokenUsage;
}
export declare function installSkillReleaseProviders(ctx: Context, source: SkillReleaseSource): {
    ensureProvider: (agent: Agent) => Promise<void>;
    dispose(): Promise<void>;
};
export {};
