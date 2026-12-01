import type { Context } from '@deepseek-ai/cordis';
import type { AccessScope, UserScopeService } from '@ningbainb/dsh-user-scope';
export declare class ImWorkspaceUnavailableError extends Error {
    constructor();
}
type WorkspaceScope = Pick<UserScopeService, 'currentScope' | 'desktopScope' | 'canAccess' | 'ready' | 'run'>;
export declare function getWorkspaceScope(ctx: Context): WorkspaceScope;
export declare function admitWorkspace(ctx: Context, requested?: string): {
    path: string;
    scope: AccessScope;
    service: WorkspaceScope;
};
export {};
//# sourceMappingURL=workspace-admission.d.ts.map