import { isAbsolute, relative } from 'node:path';
import { getHostService, } from "../core/host-types.js";
function agentDirectory(agent) {
    return agent.session?.header?.cwd || agent.workspace?.path || agent.cwd;
}
async function resolveAgentWorkspace(ctx, agent, signal) {
    try {
        signal?.throwIfAborted();
        const sessionAllowed = localWorkspaceCheck(ctx, agent);
        if (!sessionAllowed())
            return undefined;
        const directory = getHostService(ctx, 'workingDirectory');
        const root = directory ? await directory.ensure(agent, signal) : agentDirectory(agent);
        signal?.throwIfAborted();
        if (typeof root !== 'string' || !isAbsolute(root) || !sessionAllowed())
            return undefined;
        return { root, sessionAllowed };
    }
    catch {
        signal?.throwIfAborted();
        return undefined;
    }
}
export async function resolveCodeWorkspace(ctx, agent, signal) {
    return agent ? (await resolveAgentWorkspace(ctx, agent, signal))?.root : undefined;
}
function localWorkspaceCheck(ctx, agent) {
    const users = () => getHostService(ctx, 'userScope');
    const { source, principalId, deviceId } = users()?.currentScope?.() ?? {};
    const session = agent.session;
    const sessionId = session?.id;
    return () => {
        // ensure() still returns a local path when the session targets an execution host.
        if (agent.session && getHostService(ctx, 'workingDirectory')?.host?.(agent.session))
            return false;
        const service = users();
        const active = service?.currentScope?.();
        if (source === 'remote' && (active?.source !== 'remote'
            || active.principalId !== principalId || active.deviceId !== deviceId))
            return false;
        return active?.source !== 'remote' || Boolean(sessionId && agent.session === session && agent.session?.id === sessionId
            && service?.canAccess?.(active, { kind: 'session', sessionId }).allowed);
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
    const hadPolicy = Boolean(getHostService(ctx, 'sandboxPolicy'));
    const hadDirectory = Boolean(getHostService(ctx, 'workingDirectory'));
    const workspace = await resolveAgentWorkspace(ctx, agent, exec?.signal);
    if (!workspace)
        return unavailable;
    const { root, sessionAllowed } = workspace;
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
