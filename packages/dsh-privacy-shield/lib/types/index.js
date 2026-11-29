import { asSessionId } from '@ningbainb/dsh-user-scope';
import { privacyRoute } from "./core/types.js";
import { installSensitiveReads } from "./sensitive-reads.js";
import { createOutboundPromptDlp, installPromptPrivacy, isSessionLoopback } from "./prompt-privacy.js";
export const inject = ['desktopPrivacyShield', 'webServer', 'userScope'];
async function readObject(request) {
    const chunks = [];
    let size = 0;
    for await (const part of request) {
        const bytes = Buffer.from(part);
        size += bytes.length;
        if (size > 32768)
            throw new RangeError('body-too-large');
        chunks.push(bytes);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object')
        throw new TypeError('invalid-input');
    return value;
}
export function apply(ctx) {
    ctx.provide('outboundPromptDlp', createOutboundPromptDlp(ctx));
    installSensitiveReads(ctx);
    installPromptPrivacy(ctx);
    if (ctx.webServer.port !== 0)
        return;
    const service = ctx.desktopPrivacyShield;
    const handler = async (req, res, peer) => {
        const send = (status, data) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        const current = ctx.userScope.currentScope();
        const local = ctx.userScope.desktopScope();
        if (!local || current?.source !== 'desktop' || current.principalId !== local.principalId ||
            ctx.userScope.availabilityState() !== 'ready' || peer?.principal.kind !== 'owner' ||
            req.headers['x-dsh-privacy-shield'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site' ||
            req.socket.remoteAddress !== '127.0.0.1') {
            send(403, { error: 'forbidden' });
            return;
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const action = url.pathname.slice(privacyRoute.length + 1);
        try {
            switch (req.method + ' ' + action) {
                case 'GET state':
                    send(200, service.state());
                    return;
                case 'PUT config':
                    await service.update(await readObject(req));
                    break;
                case 'POST reset-anonymous-id':
                    await service.resetAnonymousId();
                    break;
                case 'POST clear-audit':
                    await service.clearAudit();
                    break;
                case 'POST self-check':
                    send(200, await service.selfCheck());
                    return;
                case 'GET send-policy': {
                    const id = asSessionId(url.searchParams.get('sessionId') ?? '');
                    const loopback = id !== undefined && ctx.userScope.canAccess(local, { kind: 'session', sessionId: id }).allowed
                        && await isSessionLoopback(ctx, id);
                    send(200, { dlp: service.getConfig().dlp, loopback });
                    return;
                }
                case 'POST dlp-event': {
                    const { decision } = await readObject(req);
                    if (typeof decision !== 'string' || !['redacted', 'sent-original', 'cancelled', 'loopback-bypass'].includes(decision)) {
                        send(400, { error: 'invalid-decision' });
                        return;
                    }
                    service.record('dlp', decision === 'redacted' ? 'scrubbed' : decision === 'loopback-bypass' ? 'allowed' : 'prompted', 'composer', decision);
                    send(200, { accepted: true });
                    return;
                }
                default:
                    send(404, { error: 'not-found' });
                    return;
            }
            send(200, service.state());
        }
        catch (error) {
            const invalid = error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError;
            send(invalid ? 400 : 503, { error: invalid ? 'invalid-input' : 'operation-failed' });
        }
    };
    ctx.effect(() => ctx.webServer.register({ path: privacyRoute, kind: 'prefix', auth: 'required', handler }));
}
