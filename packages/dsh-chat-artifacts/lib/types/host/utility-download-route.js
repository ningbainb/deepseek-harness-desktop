import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { UTILITY_DOWNLOAD_HEADER, UTILITY_DOWNLOAD_PATH, UTILITY_FILE_TOOL, readUtilityDelivery } from "../core/utility-download.js";
const utilityIndex = {
    key: 'utilityDownloads',
    stateVersion: 1,
    stateSchema: z.object({
        calls: z.record(z.string(), z.literal(true)),
        results: z.record(z.string(), z.object({ callId: z.string(), delivery: z.custom(value => !!readUtilityDelivery(value)) })),
    }),
    init: () => ({ calls: {}, results: {} }),
    apply(state, event) {
        if (event.type === 'tool/call') {
            const { name, turn, step, callId } = event.data;
            if (name !== UTILITY_FILE_TOOL)
                return state;
            return { ...state, calls: { ...state.calls, [[turn, step, callId].join('/')]: true } };
        }
        if (event.type !== 'tool/result')
            return state;
        const { message, meta, turn, step } = event.data;
        const key = [turn, step, message.toolCallId].join('/');
        if (!Object.hasOwn(state.calls, key))
            return state;
        const calls = { ...state.calls };
        delete calls[key];
        const delivery = message.isError ? undefined : readUtilityDelivery(meta);
        return delivery
            ? { calls, results: { ...state.results, [event.seq]: { callId: message.toolCallId, delivery } } }
            : { ...state, calls };
    },
};
async function keyBytes(path) {
    const parent = dirname(path);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if (!(await lstat(parent)).isDirectory())
        throw new Error('Utility delivery storage is unavailable.');
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const read = async () => {
        const before = await lstat(path, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n || before.size !== 32n)
            throw new Error('Utility delivery storage is unavailable.');
        const file = await open(path, flags);
        try {
            const actual = await file.stat({ bigint: true });
            if (!actual.isFile() || actual.dev !== before.dev || actual.ino !== before.ino || actual.size !== 32n) {
                throw new Error('Utility delivery storage is unavailable.');
            }
            const bytes = Buffer.alloc(33);
            const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
            if (bytesRead !== 32)
                throw new Error('Utility delivery storage is unavailable.');
            return bytes.subarray(0, 32);
        }
        finally {
            await file.close();
        }
    };
    try {
        return await read();
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    const temporary = path + '.' + randomUUID();
    await writeFile(temporary, randomBytes(32), { mode: 0o600, flag: 'wx', flush: true });
    try {
        await link(temporary, path).catch(error => { if (error.code !== 'EEXIST')
            throw error; });
    }
    finally {
        await unlink(temporary);
    }
    return read();
}
class UtilityGrants {
    path;
    #key;
    constructor(path) {
        this.path = path;
    }
    async issue(sessionId, principal, callId, files) {
        this.#key ??= keyBytes(this.path).catch(error => { this.#key = undefined; throw error; });
        const key = await this.#key;
        return createHmac('sha256', key).update(JSON.stringify([
            'utility-delivery-v1', sessionId, principal, callId, files.map(({ attachmentId, name, bytes }) => [attachmentId, name, bytes]),
        ])).digest('hex');
    }
}
const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function utilityDownloadRoute(ctx, grants, stateOf) {
    function owner(session) {
        const authority = ctx.userScope;
        if (authority.availabilityState() !== 'ready' || session.header.origin === 'subagent')
            return;
        const scope = authority.desktopScope();
        if (!scope || scope.source !== 'desktop' || authority.localPrincipal().id !== scope.principalId
            || !authority.canAccess(scope, { kind: 'session', sessionId: String(session.id) }).allowed
            || !authority.visibleSessions(scope).some(entry => String(entry.sessionId) === String(session.id) && entry.createdByPrincipalId === scope.principalId))
            return;
        return scope.principalId;
    }
    return {
        kind: 'exact', path: UTILITY_DOWNLOAD_PATH, auth: 'required',
        async handler(req, res, peer) {
            if (peer?.principal.kind !== 'owner' || !LOCAL.has(req.socket.remoteAddress ?? '')
                || req.headers[UTILITY_DOWNLOAD_HEADER] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
                res.writeHead(403).end();
                return;
            }
            const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
            const sessionId = params.get('sessionId');
            const seq = params.get('seq');
            const ordinal = params.get('file');
            if (req.method !== 'GET' || !sessionId || sessionId.length > 160 || !seq || !/^(0|[1-9][0-9]{0,15})$/u.test(seq)
                || ordinal === null || !/^(0|[1-9][0-9]?)$/u.test(ordinal)) {
                res.writeHead(404).end();
                return;
            }
            const abort = new AbortController();
            const cancel = () => abort.abort();
            req.once('aborted', cancel);
            res.once('close', cancel);
            const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(25_000)]);
            try {
                if (req.headers.origin !== undefined && new URL(req.headers.origin).host !== req.headers.host) {
                    res.writeHead(403).end();
                    return;
                }
                const session = ctx.sessions.get(sessionId);
                const principal = session && owner(session);
                if (!session || !principal) {
                    res.writeHead(404).end();
                    return;
                }
                const record = stateOf(session).results[seq];
                const file = record?.delivery.files[Number(ordinal)];
                if (!file) {
                    res.writeHead(404).end();
                    return;
                }
                const proof = await grants.issue(String(session.id), principal, record.callId, record.delivery.files);
                if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(record.delivery.proof, 'hex'))
                    || ctx.sessions.get(session.id) !== session || owner(session) !== principal) {
                    res.writeHead(404).end();
                    return;
                }
                const attachments = ctx.get('attachments', false);
                if (!attachments) {
                    res.writeHead(404).end();
                    return;
                }
                res.writeHead(200, {
                    'content-type': 'application/octet-stream', 'content-length': file.bytes,
                    'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
                });
                await pipeline(Readable.from(attachments.readFileStream(file, signal)), res, { signal });
            }
            catch {
                if (res.destroyed || res.writableEnded)
                    return;
                if (res.headersSent)
                    res.destroy();
                else
                    res.writeHead(404).end();
            }
            finally {
                req.off('aborted', cancel);
                res.off('close', cancel);
            }
        },
    };
}
export function mountUtilityDownloads(ctx) {
    const profile = process.env.DSH_PROFILE ?? 'desktop';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profile))
        return;
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
    ctx.inject(['webServer', 'userScope'], async (scope) => {
        const index = await scope.sessionProjections.register(utilityIndex);
        const grants = new UtilityGrants(join(home, 'profiles', profile, 'state', 'utility-download.key'));
        const stop = scope.webServer.register(utilityDownloadRoute(scope, grants, index.stateOf.bind(index)));
        const release = scope.provide('utilityDownloadGrants', grants);
        return async () => { stop(); await release(); await index.dispose(); };
    });
}
