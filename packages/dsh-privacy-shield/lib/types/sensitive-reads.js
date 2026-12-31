import { scopeTarget } from "./host/sdk-adapter.js";
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { sensitivePath, absoluteInput } from "./core/sensitive-paths.js";
import { decorateMethod } from "./core/service-method.js";
async function previewRule(scope, location, baseFile) {
    const { path, hostId } = typeof location === 'string' ? { path: location, hostId: undefined } : location;
    let cwd;
    if ('roots' in scope) {
        const root = scope.roots.find(({ host }) => host.kind === 'local'
            ? hostId === undefined : host.id === hostId && !!hostId);
        if (!root)
            throw new Error('Workspace host is not authorized');
        // Local realpath cannot validate a remote path or follow its symlinks.
        if (root.host.kind === 'exec-host')
            return 'remote-file';
        cwd = root.rootDir;
    }
    else {
        if (hostId !== undefined)
            throw new Error('Workspace host is not authorized');
        cwd = scope.workspaceRoot;
    }
    if (baseFile === undefined)
        return protectedRule(path, cwd);
    // Match the SDK's relative byte reads, including symlinked documents.
    const base = dirname(await realpath(resolve(cwd, baseFile)));
    return protectedRule(resolve(base, path.replaceAll('\\', '/')), base);
}
function pathFields(args) {
    if (!args || typeof args !== 'object')
        return [];
    const record = args;
    const paths = [
        record.file_path,
        record.filePath,
        record.path,
        record.filename,
        record.localPath,
        record.local_path,
        record.compareWith,
        record.compare_with,
    ].filter((s) => typeof s === 'string');
    for (const list of [record.files, record.paths]) {
        if (Array.isArray(list))
            for (const item of list) {
                if (typeof item === 'string')
                    paths.push(item);
                else
                    paths.push(...pathFields(item));
            }
    }
    return paths;
}
export async function protectedRule(path, cwd) {
    const home = homedir();
    const scope = { home, dshHome: process.env.DSH_HOME || join(home, '.dsh'), windows: process.platform === 'win32', cwd };
    const lexical = sensitivePath(path, scope);
    if (lexical)
        return lexical;
    const canonical = await realpath(absoluteInput(path, scope)).catch((error) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
            return undefined;
        throw error;
    });
    return canonical && sensitivePath(canonical, scope);
}
export function installSensitiveReads(ctx) {
    const enabled = () => ctx.desktopPrivacyShield.getConfig().environment.protectSensitivePaths;
    async function approval(rule, agent, toolName, signal, preview = false) {
        const audit = ctx.desktopPrivacyShield;
        audit.record('path-guard', 'prompted', rule, 'sensitive-read');
        const displayReason = rule === 'remote-file'
            ? { en: 'Allow this file access on the remote execution host once?', zh: '允许本次访问远程执行主机上的文件？' }
            : { en: 'Allow this read of protected data (' + rule + ') once?', zh: '允许本次读取受保护的数据（' + rule + '）？' };
        const service = ctx.get('approval');
        let result;
        if (agent && service && !signal?.aborted) {
            const request = { agent, toolName, signal, reason: displayReason.en, displayReason };
            if (!preview)
                result = await service.request(request);
            else if ((service.overrideOf(agent.session) ?? service.config.policy) === 'ask') {
                // File previews can happen between turns. The native answerers accept
                // the same scoped waterfall here; the session log only admits tool asks
                // inside a turn. Record this preview's decision in the privacy audit.
                result = await ctx.waterfall(scopeTarget(agent, agent), 'approval/request', request, async () => 'unavailable');
            }
        }
        if (signal?.aborted)
            result = 'cancelled';
        audit.record('path-guard', result === 'allowed-once' ? 'allowed' : 'blocked-by-config', rule, 'sensitive-read');
        if (result !== 'allowed-once')
            throw new Error('Protected read was not approved');
    }
    const services = ctx;
    ctx.on('tools/execute', async (exec, next) => {
        if (!enabled())
            return next();
        const paths = pathFields(exec.arguments);
        if (!paths.length)
            return next();
        if (exec.host) {
            await approval('remote-file', exec.agent, exec.name, exec.signal);
            return next();
        }
        const directory = services.get('workingDirectory');
        const cwd = exec.agent && directory ? directory.get(exec.agent.session) : process.cwd();
        const approved = new Set();
        for (const path of paths) {
            if (approved.has(path))
                continue;
            const rule = await protectedRule(path, cwd);
            if (rule)
                await approval(rule, exec.agent, exec.name, exec.signal);
            approved.add(path);
        }
        return next();
    });
    services.inject(['workspaceFiles'], child => {
        const files = child.get('workspaceFiles');
        for (const key of ['read', 'readBytes'])
            child.effect(() => decorateMethod(files, key, original => async function (scope, location, options, signal) {
                if (enabled()) {
                    const rule = await previewRule(scope, location, key === 'readBytes' ? options?.baseFile : undefined);
                    if (rule) {
                        const controller = services.get('sessionController');
                        await approval(rule, (await controller?.resolveAgent(scope.sessionId))?.agent, 'workspaceFiles.' + key, signal, true);
                    }
                }
                return original.call(this, scope, location, options, signal);
            }));
    });
}
