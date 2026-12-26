import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { getHostService } from "../../core/host-types.js";
import { workspaceDirectory } from "../workspace-directory.js";
export class ImWorkspaceUnavailableError extends Error {
    constructor() {
        super('没有可用的已登记工作区。请在桌面端检查工作区和访问权限。');
    }
}
export function getWorkspaceScope(ctx) {
    const service = getHostService(ctx, 'userScope');
    if (!service?.canAccess || !service.run)
        throw new ImWorkspaceUnavailableError();
    return service;
}
function canonicalDirectory(path) {
    if (!isAbsolute(path))
        return undefined;
    try {
        const resolved = realpathSync.native(path);
        return statSync(resolved).isDirectory() ? resolved : undefined;
    }
    catch {
        return undefined;
    }
}
export function admitWorkspace(ctx, requested) {
    const service = getWorkspaceScope(ctx);
    const desktop = service.desktopScope?.();
    const scope = service.currentScope?.() ?? desktop;
    if (!scope || scope.source !== 'desktop' || scope.principalId !== desktop?.principalId) {
        throw new ImWorkspaceUnavailableError();
    }
    const registry = getHostService(ctx, 'workspaceRegistry');
    const requestedPath = requested ? canonicalDirectory(requested) : undefined;
    if (requested && !requestedPath)
        throw new ImWorkspaceUnavailableError();
    for (const workspace of registry?.list?.() ?? []) {
        // The official registry supplies the workspace identity across plugin scopes.
        const workspaceId = workspace.id;
        if (!service.canAccess(scope, { kind: 'workspace', workspaceId }).allowed)
            continue;
        const root = workspaceDirectory(registry, workspace);
        if (!root)
            continue;
        const path = canonicalDirectory(root);
        if (path && relative(path, resolve(root)) === '' && (!requestedPath || relative(path, requestedPath) === ''))
            return { path, scope, service };
    }
    throw new ImWorkspaceUnavailableError();
}
