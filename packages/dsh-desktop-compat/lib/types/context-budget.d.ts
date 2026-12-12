/**
 * Unified Context Budget Manager & CJK-aware per-model token estimator.
 * Provides dynamic allocation across system prompt, memory, tools, history,
 * and output reserve relative to the active model's context window.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import { createModelCapabilities } from './model-capabilities.ts';
export type ModelTokenizerFamily = 'deepseek' | 'claude' | 'gpt' | 'gemini' | 'generic';
export type ContextPressureLevel = 'normal' | 'elevated' | 'critical';
export interface ContextBudgetStats {
    capabilities?: ReturnType<ReturnType<typeof createModelCapabilities>['stats']>;
    monitoredRequests: number;
    elevatedCount: number;
    criticalCount: number;
    maxUtilization: number;
    latestLevel: ContextPressureLevel;
}
export interface ContextBudgetAllocation {
    family: ModelTokenizerFamily;
    contextWindow: number;
    outputReserve: number;
    systemBudget: number;
    memoryBudget: number;
    toolsBudget: number;
    historyBudget: number;
    compressionThreshold: number;
}
export interface ContextPressureReport {
    level: ContextPressureLevel;
    usedTokens: number;
    usableTokens: number;
    utilization: number;
    shouldCompact: boolean;
    trimMemoryHint: boolean;
}
export interface ContextBudgetService {
    resolveModel?: ReturnType<typeof createModelCapabilities>['resolve'];
    readModel?: ReturnType<typeof createModelCapabilities>['read'];
    classifyFamily(modelId?: string): ModelTokenizerFamily;
    estimateTextTokens(text: string, modelId?: string): number;
    allocate(contextWindow: number, modelId?: string, maxOutputTokens?: number): ContextBudgetAllocation;
    assessPressure(usedTokens: number, allocation: ContextBudgetAllocation): ContextPressureReport;
    pressureForSession(sessionId: string): ContextPressureReport | undefined;
    stats(): ContextBudgetStats;
}
/** A zero-filled trailer is not a replacement for a measured prompt in the same stream. */
export declare function reportedPromptUsage(usage: TokenUsage): {
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    total: number;
} | undefined;
export declare function classifyModelFamily(modelId?: string): ModelTokenizerFamily;
/** Estimate tokens distinguishing CJK, code syntax, and Latin prose per model family. */
export declare function estimateTextTokensForModel(text: string, modelId?: string): number;
export declare function allocateContextBudget(contextWindow: number, modelId?: string, maxOutputTokens?: number): ContextBudgetAllocation;
export declare function assessContextPressure(usedTokens: number, allocation: ContextBudgetAllocation): ContextPressureReport;
export declare function createContextBudgetService(readStats?: () => ContextBudgetStats, readSessionPressure?: (sessionId: string) => ContextPressureReport | undefined): ContextBudgetService;
export declare function installContextBudgetService(ctx: Context): () => void;
