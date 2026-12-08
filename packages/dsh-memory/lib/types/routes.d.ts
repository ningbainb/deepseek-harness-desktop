import { isLoopbackRequest } from './loopback-request.ts';
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver';
import { MemoryService } from './core/service.ts';
export declare const MEMORY_API_PREFIX = "/api/dsh-memory";
export declare const MEMORY_ITEMS_PATH: string;
export declare const MEMORY_PENDING_PATH: string;
export declare const MEMORY_TURN_EVIDENCE_PATH: string;
export { isLoopbackRequest as isTrustedMemoryRequest };
export declare function makeMemoryRoutes(options: {
    service: MemoryService;
    enabled?: () => boolean;
    suggestTurn?: (context: NonNullable<ReturnType<MemoryService['localContext']>>) => Promise<boolean>;
    getTurnEvidence?: (sessionId: string) => Record<string, unknown>;
}): WebRoute[];
//# sourceMappingURL=routes.d.ts.map