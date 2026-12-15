import type { Context } from '@deepseek-ai/cordis';
import { type Session, type SessionStore } from '@deepseek-ai/dsh-session';
import { type SessionDataService } from '@deepseek-ai/dsh-session-data';
import type { SessionHandle, SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection';
import type { SessionProjectionCache } from '@deepseek-ai/dsh-session-projection-cache';
type CheckpointSource = Pick<Session, 'id' | 'header' | 'inheritedEventCount' | 'readonlyView'>;
export interface SessionCheckpointRecoveryServices {
    persistence: Pick<SessionPersistence, 'list' | 'stat'> & {
        open: (...args: Parameters<SessionPersistence['open']>) => Promise<Pick<SessionHandle, 'header' | 'inheritedEventCount' | 'read' | 'close'>>;
    };
    cache: {
        write(source: CheckpointSource): ReturnType<SessionProjectionCache['write']>;
    };
    projections: Pick<SessionProjectionRegistry, 'getProjectionsFromCache' | 'getProjections'>;
    sessionData: SessionDataService;
    sessions: Pick<SessionStore, 'get' | 'messageProjections'>;
}
export declare function installSessionCheckpointRecovery(ctx: Context): void;
export declare function refreshBlankSessionCheckpoints(services: SessionCheckpointRecoveryServices, signal: AbortSignal): Promise<{
    scanned: number;
    refreshed: number;
    failed: number;
}>;
export {};
