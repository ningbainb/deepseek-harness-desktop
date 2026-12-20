import type { Context } from '@deepseek-ai/cordis';
import { type AgentLike } from '../core/host-types.ts';
import type { FastOpsSettings } from '../core/settings.ts';
import { ResultCache, type StorageReference } from './result-cache.ts';
export { ALL_FAST_OPS_TOOLS, RESIDENT_TOOLS, SPECIALIZED_TOOLS } from '../core/tool-names.ts';
export interface FastOpsCounters {
    toolCalls: number;
    batchCalls: number;
    filesReadInBatches: number;
    cacheSpills: number;
    toolsActivated: number;
    astCalls: number;
    denoiseTokensSaved: number;
    spillTokensSaved: number;
}
export declare const FAST_OPS_RESULTS_SERVICE = "fastOpsResults";
export interface FastOpsResultsService {
    putText(input: {
        agent?: AgentLike;
        producerTool: string;
        text: string;
        preview?: string;
    }): StorageReference | undefined;
}
export declare class FastOpsController implements FastOpsResultsService {
    readonly cache: ResultCache;
    readonly counters: FastOpsCounters;
    private readonly activated;
    private readonly suggested;
    private readonly applied;
    private readonly liveAgents;
    private applying;
    private childEnvironment;
    private readonly ctx;
    private readonly getSettings;
    constructor(options: {
        ctx: Context;
        getSettings: () => FastOpsSettings;
    });
    private cacheScope;
    isAstAvailable(): Promise<boolean>;
    tableAnalysisState(agent: AgentLike): 'available' | 'connected' | 'unavailable';
    enableTableAnalysis(agent: AgentLike): boolean;
    putText(input: Parameters<FastOpsResultsService['putText']>[0]): StorageReference | undefined;
    private recordSpill;
    private revealTool;
    private projectCommandResult;
    private recordSpillSavings;
    private activatedSetFor;
    private denyListFor;
    private releaseAgent;
    applyToAgent(agent: AgentLike | undefined): void;
    reapply(agent?: AgentLike): void;
    mount(): () => void;
}
//# sourceMappingURL=tool-registry.d.ts.map