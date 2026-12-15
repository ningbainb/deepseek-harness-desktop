/** Loopback-only Host route for importing an external transcript as a DSH session. */
import type { Context } from '@deepseek-ai/cordis';
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver';
import { SessionId, type Session, type SessionEvent, type SessionStore } from '@deepseek-ai/dsh-session';
import type { SessionDataService } from '@deepseek-ai/dsh-session-data';
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence';
export declare const DESKTOP_CONVERSATION_IMPORT_PATH = "/desktop/conversation-import";
type ImportFailure = {
    ok: false;
    error: {
        code: string;
        message: string;
    };
};
type ImportSuccess = {
    ok: true;
    workspaceId: string;
    sessionId: string;
    projectCwd: string;
    title: string;
    seedEventCount: number;
    eventCount: number;
    reused?: true;
};
/**
 * @deepseek-ai/dsh-base mounts the official log-backed title service, but
 * Desktop Compat keeps it optional so the route also works in a minimal Host
 * composition. The structural type avoids importing a runtime package solely
 * for a Cordis context augmentation.
 */
type SessionTitleAuthority = {
    get(session: unknown): {
        title?: string;
    } | undefined;
    rename(session: unknown, title: string): {
        title?: string;
    };
};
type ImportSessionOptions = {
    seed: readonly SessionEvent[];
    meta: {
        cwd: string;
        createdAt?: number;
    };
};
type LegacyStore = Pick<SessionStore, 'get' | 'flush'> & Partial<Pick<SessionStore, 'enter' | 'announce'>> & {
    prepare?(id: SessionId | undefined, options: ImportSessionOptions): Session;
    create?(id: SessionId | undefined, options: ImportSessionOptions): Session;
};
type ConversationImportContext = Pick<Context, 'workspaceRegistry'> & {
    sessions: SessionStore | LegacyStore;
    get?: (name: string, strict?: boolean) => unknown;
    sessionTitle?: SessionTitleAuthority;
    sessionPersistence?: SessionPersistence;
    sessionData?: Pick<SessionDataService, 'create'>;
};
declare function normalizeRequest(value: unknown): {
    projectCwd: string;
    title?: string;
    importId?: string;
    sessionId?: string;
    createdAt?: number;
    seed: readonly SessionEvent[];
} | undefined;
export declare function importConversationIntoHost(ctx: ConversationImportContext, request: ReturnType<typeof normalizeRequest>, requirePersistence?: boolean): Promise<ImportSuccess | ImportFailure>;
export declare function createDesktopConversationImportRoute(ctx: ConversationImportContext, { capabilityToken, requirePersistence }?: {
    capabilityToken?: string;
    requirePersistence?: boolean;
}): WebRoute;
export declare function registerDesktopConversationImportRoute(ctx: Context): () => void;
export {};
