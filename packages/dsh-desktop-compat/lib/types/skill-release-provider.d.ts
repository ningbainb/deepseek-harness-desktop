import type { Context } from '@deepseek-ai/cordis';
interface SkillReference {
    name: string;
    version: number;
    digest: string;
    revision: number;
    description: string;
}
export interface SkillReleaseSource {
    catalog(sessionId: string): Promise<SkillReference[] | undefined>;
    load(sessionId: string, reference: Omit<SkillReference, 'description'>): Promise<{
        skill: SkillReference;
        body: string;
    } | undefined>;
    subscribe(listener: () => void): () => void;
}
export declare function installSkillReleaseProviders(ctx: Context, source: SkillReleaseSource): () => Promise<void>;
export {};
