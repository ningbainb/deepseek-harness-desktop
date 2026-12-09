/**
 * Task-adaptive reasoning effort selector for Value Mode.
 * Always honors explicit user/route reasoning effort (including `max` compatibility),
 * and when none is pinned, chooses a balanced effort supported by the target model
 * based on strategy (saver/balanced/powerful), agent role (controller/subagent),
 * and task complexity.
 */
import type { ValueModeStrategy } from './config.ts';
export type AdaptiveComplexity = 'simple' | 'standard' | 'complex';
export interface AdaptiveReasoningInput<Effort extends string = string> {
    role: 'controller' | 'subagent';
    strategy: ValueModeStrategy;
    complexity?: AdaptiveComplexity;
    reasoning?: {
        efforts: readonly {
            id: Effort;
        }[];
    };
}
/**
 * Lightweight deterministic prompt/turn complexity classifier so Value Mode
 * adapts reasoning effort dynamically without adding model latency.
 */
export declare function classifyTaskComplexity(prompt?: string, options?: {
    step?: number;
}): AdaptiveComplexity;
export declare function selectAdaptiveReasoningEffort<Effort extends string>(input: AdaptiveReasoningInput<Effort>): Effort | undefined;
//# sourceMappingURL=adaptive-effort.d.ts.map