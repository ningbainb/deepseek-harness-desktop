import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { FILE_ORGANIZER_API, FILE_ORGANIZER_APPROVAL, FILE_ORGANIZER_HEADER, isMoveJournalId } from "../core/file-organizer-undo.js";
const APPROVAL_KEY = 'DSH_DESKTOP_ACP_GESTURE_PUBLIC_KEY';
const MAX_PENDING = 32;
const MAX_REQUEST = 2048;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function desktopKey(encoded = process.env[APPROVAL_KEY]) {
    if (!encoded || encoded.length > 256)
        return;
    try {
        const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki' });
        return key.asymmetricKeyType === 'ed25519' ? key : undefined;
    }
    catch {
        return undefined;
    }
}
function validApproval(value, id, key, now) {
    if (typeof value !== 'string' || value.length > 512 || !/^[\w-]+\.[\w-]+$/u.test(value))
        return false;
    try {
        const [payload, signature] = value.split('.');
        const bytes = Buffer.from(payload, 'base64url');
        if (!verify(null, bytes, key, Buffer.from(signature, 'base64url')))
            return false;
        const proof = JSON.parse(bytes.toString('utf8'));
        return proof.kind === FILE_ORGANIZER_APPROVAL && proof.challengeId === id
            && typeof proof.issuedAt === 'number' && Number.isSafeInteger(proof.issuedAt)
            && proof.issuedAt <= now + 1000 && now - proof.issuedAt <= 10_000;
    }
    catch {
        return false;
    }
}
function authorized(req, peer) {
    if (peer?.principal.kind !== 'owner' || !LOOPBACK.has(req.socket.remoteAddress ?? '')
        || req.headers[FILE_ORGANIZER_HEADER] !== '1' || req.headers['sec-fetch-site'] === 'cross-site')
        return false;
    if (req.headers.origin === undefined)
        return true;
    try {
        return new URL(req.headers.origin).host === req.headers.host;
    }
    catch {
        return false;
    }
}
function send(res, status, body) {
    if (res.destroyed || res.writableEnded)
        return;
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    }).end(JSON.stringify(body));
}
async function readBody(req) {
    if (!req.headers['content-type']?.startsWith('application/json'))
        throw new TypeError('JSON required');
    const chunks = [];
    let total = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const part = Buffer.from(chunk);
        total += part.length;
        if (total > MAX_REQUEST)
            throw new TypeError('Request too large');
        chunks.push(part);
    }
    const value = JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new TypeError('JSON object required');
    return value;
}
export function fileOrganizerUndoRoute(ctx, key = desktopKey(), now = Date.now) {
    const challenges = new Map();
    const getService = () => ctx.get('documentIngest', false)?.fileUndo;
    return {
        kind: 'prefix', path: FILE_ORGANIZER_API, auth: 'required',
        async handler(req, res, peer) {
            if (!authorized(req, peer)) {
                send(res, 403, { error: 'forbidden' });
                return;
            }
            if (!key) {
                send(res, 503, { error: 'unavailable' });
                return;
            }
            const service = getService();
            if (!service) {
                send(res, 503, { error: 'unavailable' });
                return;
            }
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const path = url.pathname.slice(FILE_ORGANIZER_API.length);
            const isStatus = req.method === 'GET' && path === '/status';
            if (!isStatus && !(req.method === 'POST' && (path === '/prepare' || path === '/restore'))) {
                send(res, 404, { error: 'unavailable' });
                return;
            }
            const controller = new AbortController();
            const close = () => controller.abort();
            req.once('aborted', close);
            res.once('close', close);
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
            try {
                let body;
                try {
                    body = isStatus ? Object.fromEntries(url.searchParams) : await readBody(req);
                }
                catch {
                    send(res, 400, { error: 'invalid' });
                    return;
                }
                if (path === '/restore') {
                    const { challengeId, approvalProof } = body;
                    const challenge = isMoveJournalId(challengeId) ? challenges.get(challengeId) : undefined;
                    if (!challenge || challenge.expires <= now() || typeof challengeId !== 'string'
                        || !validApproval(approvalProof, challengeId, key, now())) {
                        send(res, 403, { error: 'approval-required' });
                        return;
                    }
                    challenges.delete(challengeId);
                    const { sessionId, session, journalId, moves: approved } = challenge;
                    if (challenge.service !== service || ctx.sessions.get(sessionId) !== session) {
                        send(res, 409, { error: 'unavailable' });
                        return;
                    }
                    const moves = await service.inspect(session, journalId, signal);
                    if (ctx.sessions.get(sessionId) !== session || getService() !== service) {
                        send(res, 409, { error: 'unavailable' });
                        return;
                    }
                    if (!moves.length) {
                        send(res, 200, { restored: 0 });
                        return;
                    }
                    if (approved.length !== moves.length || approved.some((move, i) => move.from !== moves[i]?.from || move.to !== moves[i]?.to)) {
                        send(res, 409, { error: 'changed' });
                        return;
                    }
                    const { restored } = await service.restore(session, journalId, signal, approved);
                    send(res, 200, { restored });
                    return;
                }
                const { sessionId, journalId } = body;
                if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 160 || !isMoveJournalId(journalId)) {
                    send(res, 400, { error: 'invalid' });
                    return;
                }
                const id = sessionId;
                const session = ctx.sessions.get(id);
                if (!session) {
                    send(res, 409, { error: 'unavailable' });
                    return;
                }
                const moves = await service.inspect(session, journalId, signal);
                if (ctx.sessions.get(id) !== session || getService() !== service) {
                    send(res, 409, { error: 'unavailable' });
                    return;
                }
                if (isStatus || !moves.length) {
                    send(res, 200, { pending: moves.length });
                    return;
                }
                for (const [nonce, challenge] of challenges) {
                    if (challenge.expires <= now() || challenge.sessionId === id && challenge.journalId === journalId)
                        challenges.delete(nonce);
                }
                if (challenges.size >= MAX_PENDING) {
                    send(res, 429, { error: 'busy' });
                    return;
                }
                const challengeId = randomUUID();
                challenges.set(challengeId, {
                    sessionId: id, session, service, journalId,
                    moves: moves.map(({ from, to }) => ({ from, to })), expires: now() + 60_000,
                });
                send(res, 200, { challengeId, pending: moves.length, moves: moves.slice(0, 6) });
            }
            catch {
                send(res, 409, { error: 'unavailable' });
            }
            finally {
                req.off('aborted', close);
                res.off('close', close);
            }
        },
    };
}
export function mountFileOrganizerUndo(ctx) {
    ctx.inject(['webServer'], scope => scope.webServer.register(fileOrganizerUndoRoute(scope)));
}
