import { isAbsolute, relative } from 'node:path';
import { getHostService, } from "../core/host-types.js";
function agentDirectory(agent) {
    return agent.session?.header?.cwd || agent.workspace?.path || agent.cwd;
}
export async function resolveCodeWorkspace(ctx, agent, signal) {
    if (!agent)
        return undefined;
    const directory = getHostService(ctx, 'workingDirectory');
    try {
        signal?.throwIfAborted();
        const root = directory ? await directory.ensure(agent, signal) : agentDirectory(agent);
        return typeof root === 'string' && isAbsolute(root) ? root : undefined;
    }
    catch {
        signal?.throwIfAborted();
        return undefined;
    }
}
function remoteSessionCheck(ctx, session) {
    const users = () => getHostService(ctx, 'userScope');
    const caller = users()?.currentScope?.();
    return () => {
        const service = users();
        const active = service?.currentScope?.();
        if (caller?.source === 'remote' && (active?.source !== 'remote'
            || active.principalId !== caller.principalId || active.deviceId !== caller.deviceId))
            return false;
        return active?.source !== 'remote' || Boolean(session?.id && service?.canAccess?.(active, { kind: 'session', sessionId: session.id }).allowed);
    };
}
function sameDirectory(root, current) {
    return typeof current === 'string' && isAbsolute(current) && relative(root, current) === '';
}
function writePolicyError(ctx, session, root, hadPolicy) {
    const policy = getHostService(ctx, 'sandboxPolicy');
    if (policy) {
        const { mode, workspaceRoot } = policy.resolve({ session });
        if (mode !== 'workspace-write' && mode !== 'danger-full-access')
            return 'workspace-read-only';
        return sameDirectory(root, workspaceRoot) ? undefined : 'workspace-unavailable';
    }
    // The official tool-fs requires a policy resolver on a confining filesystem.
    if (hadPolicy || getHostService(ctx, 'fs')?.sandboxMode !== undefined)
        return 'workspace-read-only';
    const presets = getHostService(ctx, 'permissionPresets');
    const sessionMode = presets?.current && presets.resolve ? presets.resolve(presets.current(session)).sandbox
        : presets?.permissionState?.(session)?.sandbox;
    const mode = sessionMode ?? getHostService(ctx, 'shell')?.sandboxMode;
    return mode === undefined || mode === 'workspace-write' || mode === 'danger-full-access' ? undefined : 'workspace-read-only';
}
export async function withEditWorkspace(ctx, exec, preview, run) {
    const agent = exec?.agent;
    const session = agent?.session;
    const unavailable = { ok: false, error: 'workspace-unavailable' };
    if (!agent || (!preview && !session?.id))
        return unavailable;
    let sessionAllowed;
    try {
        sessionAllowed = remoteSessionCheck(ctx, session);
        if (!sessionAllowed())
            return unavailable;
    }
    catch {
        return unavailable;
    }
    const hadPolicy = Boolean(getHostService(ctx, 'sandboxPolicy'));
    const hadDirectory = Boolean(getHostService(ctx, 'workingDirectory'));
    const root = await resolveCodeWorkspace(ctx, agent, exec?.signal);
    if (!root)
        return unavailable;
    const checkWrite = purpose => {
        if (purpose !== 'rollback' && exec?.signal?.aborted)
            return 'cancelled';
        try {
            if (!session || session !== agent.session || !sessionAllowed())
                return 'workspace-unavailable';
            const directory = getHostService(ctx, 'workingDirectory');
            if (hadDirectory && !directory)
                return 'workspace-unavailable';
            const current = directory
                ? directory.get ? directory.get(session) : root
                : session.header?.cwd || agent.workspace?.path;
            if (!sameDirectory(root, current))
                return 'workspace-unavailable';
            return writePolicyError(ctx, session, root, hadPolicy);
        }
        catch {
            return 'workspace-read-only';
        }
    };
    const error = preview ? undefined : checkWrite();
    return error ? { ok: false, error } : run(root, agent, checkWrite);
}
