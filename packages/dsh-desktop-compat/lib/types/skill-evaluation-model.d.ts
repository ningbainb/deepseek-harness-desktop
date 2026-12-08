import type { Context } from '@deepseek-ai/cordis';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
declare module '@deepseek-ai/dsh-llm/types' {
    interface LlmRequestPurposeMap {
        'community-skill-evaluation': true;
    }
}
declare const artifactGraders: readonly ["calendar-ics", "book-epub"];
type ArtifactGrader = typeof artifactGraders[number];
interface EvaluationSample {
    prompt: string;
    skill?: string;
    grader?: ArtifactGrader;
    signal: AbortSignal;
    canDispatch?: () => boolean | Promise<boolean>;
}
interface EvaluationCompletion {
    outcome: 'stop' | 'truncated' | 'failed' | 'cancelled';
    text?: string;
    calendarArguments?: string;
    epubArguments?: string;
    usage?: TokenUsage;
    controlsDigest?: string;
}
export declare function createSkillEvaluationModel(ctx: Context): {
    artifactGraders: readonly ["calendar-ics", "book-epub"];
    providers: () => string[];
    models: (provider: string, signal?: AbortSignal) => Promise<string[]>;
    authorizationKey: (provider: string, model: string) => string | undefined;
    prepare: (provider: string, model: string, maxTokens: number, signal: AbortSignal) => Promise<{
        invalidated: AbortSignal;
        authorizationKey: string | undefined;
        complete(sample: EvaluationSample): Promise<EvaluationCompletion>;
    }>;
};
export {};
