import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type MemoryConfig } from './core/config.ts';
import type { MemorySyncService } from './core/memory-sync.ts';
import { type GrowthReportMemorySource } from './core/growth-report.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        memorySync: MemorySyncService;
        dshMemoryGrowthReport?: GrowthReportMemorySource;
    }
}
export declare const name = "memory";
export declare const inject: string[];
export * from './core/config.ts';
export * from './core/schema.ts';
export * from './core/rank.ts';
export { MAX_MEMORY_L0_INJECTION_LENGTH, MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH, type MemoryRecallSummary } from './core/recall.ts';
export * from './core/query.ts';
export * from './core/service.ts';
export { MemoryStore, MemoryStoreError } from './store.ts';
export { makeMemoryRoutes, MEMORY_API_PREFIX } from './routes.ts';
export { createMemoryTool } from './tools.ts';
export type { MemorySyncSelection, MemorySyncTarget, MemorySyncRecord, MemorySyncPayload, MemorySyncImportResult, MemorySyncService } from './core/memory-sync.ts';
export type { MemoryTurnSource } from './core/turn-queue.ts';
export type { MemorySessionLifecycle } from './host/turn-growth-durable-source.ts';
export declare const Config: z<MemoryConfig>;
export interface TurnReuseMemoryItem {
    id: string;
    scope: string;
    preview: string;
    updatedAt: number;
    reason?: string;
}
export interface TurnReuseEvidenceRecord {
    turn: number;
    memories: TurnReuseMemoryItem[];
    skills: string[];
    recordedAt: number;
}
/** Register owner-safe memory prompt, tool, settings and local routes. */
export declare function apply(ctx: Context, initialConfig?: MemoryConfig): void;
//# sourceMappingURL=index.d.ts.map