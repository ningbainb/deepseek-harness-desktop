import type { Context } from '@deepseek-ai/cordis';
import { type ModelTokenizerFamily } from './context-budget.ts';
export interface CacheFamilyMetrics {
    requests: number;
    cacheHitRequests: number;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
}
export interface CacheOptimizerSnapshot {
    totalRequests: number;
    totalInputTokens: number;
    totalCacheReadTokens: number;
    totalCacheWriteTokens: number;
    hitRatio: number;
    prefixBustCount: number;
    byFamily: Record<ModelTokenizerFamily, CacheFamilyMetrics>;
}
export interface CacheOptimizerService {
    snapshot(): CacheOptimizerSnapshot;
    reset(): void;
}
export declare function installCacheOptimizer(ctx: Context): () => void;
