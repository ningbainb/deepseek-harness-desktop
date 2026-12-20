import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
export function signWebhookPayload(secret, timestamp, rawBody) {
    const mac = createHmac('sha256', secret)
        .update(`${timestamp}.${rawBody}`, 'utf8')
        .digest('hex');
    return `sha256=${mac}`;
}
export function verifyWebhookSignature(options) {
    const { secret, timestamp, signature, rawBody } = options;
    if (!secret)
        return { ok: false, reason: 'signing secret not configured' };
    if (!timestamp || !signature)
        return { ok: false, reason: 'missing timestamp or signature header' };
    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum))
        return { ok: false, reason: 'invalid timestamp' };
    const nowSec = (options.nowMs ?? Date.now()) / 1000;
    const tsSec = tsNum > 1e12 ? tsNum / 1000 : tsNum;
    const windowSec = Math.max(30, options.replayWindowSec ?? 300);
    if (Math.abs(nowSec - tsSec) > windowSec) {
        return { ok: false, reason: 'timestamp outside replay window' };
    }
    const expected = signWebhookPayload(secret, timestamp, rawBody);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return { ok: false, reason: 'signature mismatch' };
    }
    return { ok: true };
}
function headerValue(headers, name) {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() !== target)
            continue;
        return Array.isArray(v) ? v[0] : v;
    }
    return undefined;
}
function isPrivateOrLoopbackHost(hostname) {
    const host = hostname.toLowerCase().replace(/^\[|\]$/gu, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || host === '::' || host === '::1') {
        return true;
    }
    const mapped = host.startsWith('::ffff:') ? host.slice('::ffff:'.length) : host;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(mapped);
    if (ipv4) {
        const a = Number(ipv4[1]);
        const b = Number(ipv4[2]);
        if (a === 0 || a === 10 || a === 127)
            return true;
        if (a === 169 && b === 254)
            return true;
        if (a === 172 && b >= 16 && b <= 31)
            return true;
        if (a === 192 && b === 168)
            return true;
        if (a === 100 && b >= 64 && b <= 127)
            return true;
        return false;
    }
    if (/^fc|^fd|^fe80:/u.test(host))
        return true;
    return false;
}
function resolveReplyTarget(rawReplyUrl, configuredOutboundUrl) {
    let configuredOrigin;
    if (configuredOutboundUrl) {
        try {
            configuredOrigin = new URL(configuredOutboundUrl).origin;
        }
        catch { }
    }
    if (!rawReplyUrl) {
        return configuredOutboundUrl ? { url: configuredOutboundUrl, sameOriginAsConfigured: true } : undefined;
    }
    let parsed;
    try {
        parsed = new URL(rawReplyUrl);
    }
    catch {
        return undefined;
    }
    const sameOriginAsConfigured = configuredOrigin !== undefined && parsed.origin === configuredOrigin;
    if (sameOriginAsConfigured) {
        return { url: parsed.toString(), sameOriginAsConfigured: true };
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
        return undefined;
    if (isPrivateOrLoopbackHost(parsed.hostname))
        return undefined;
    return { url: parsed.toString(), sameOriginAsConfigured: false };
}
export class GenericWebhookAdapter {
    id = 'webhook';
    getConfig;
    onMessage;
    onEvent;
    fetchImpl;
    nowMs;
    dedupIds = new Set();
    status = {
        id: 'webhook',
        enabled: false,
        state: 'disabled',
        messageCount: 0,
    };
    constructor(options) {
        this.getConfig = options.getConfig;
        this.onMessage = options.onMessage;
        this.onEvent = options.onEvent;
        this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
        this.nowMs = options.nowMs ?? (() => Date.now());
    }
    getStatus() {
        return { ...this.status };
    }
    async start() {
        const cfg = this.getConfig();
        if (!cfg.enabled) {
            this.status = { id: 'webhook', enabled: false, state: 'disabled', messageCount: this.status.messageCount };
            return;
        }
        if (!cfg.signingSecret) {
            this.status = {
                id: 'webhook',
                enabled: true,
                state: 'error',
                lastError: 'missing signingSecret',
                messageCount: this.status.messageCount,
            };
            return;
        }
        this.status = {
            id: 'webhook',
            enabled: true,
            state: 'webhook-ready',
            detail: 'hmac-sha256 webhook ready',
            messageCount: this.status.messageCount,
        };
    }
    async stop() {
        const cfg = this.getConfig();
        this.status = {
            id: 'webhook',
            enabled: cfg.enabled,
            state: cfg.enabled ? 'idle' : 'disabled',
            messageCount: this.status.messageCount,
        };
    }
    async send(conversationId, reply) {
        const cfg = this.getConfig();
        const rawReplyUrl = typeof reply.replyContext?.replyUrl === 'string' && reply.replyContext.replyUrl
            ? reply.replyContext.replyUrl
            : undefined;
        const target = resolveReplyTarget(rawReplyUrl, cfg.outboundUrl);
        if (!target) {
            if (rawReplyUrl)
                throw new Error('webhook replyUrl rejected');
            return;
        }
        const timestamp = String(Math.floor(this.nowMs() / 1000));
        const payload = JSON.stringify({
            conversationId,
            title: reply.title ?? 'DeepSeek Harness',
            text: reply.text,
            timestamp,
        });
        const headers = {
            ...(target.sameOriginAsConfigured ? cfg.outboundHeaders : {}),
            'content-type': 'application/json; charset=utf-8',
            'x-im-hub-timestamp': timestamp,
        };
        if (cfg.signingSecret) {
            headers['x-im-hub-signature'] = signWebhookPayload(cfg.signingSecret, timestamp, payload);
        }
        const response = await this.fetchImpl(target.url, {
            method: 'POST',
            headers,
            body: payload,
        });
        if (!response.ok) {
            throw new Error(`webhook outbound HTTP ${response.status}`);
        }
    }
    async handleWebhook(req) {
        const cfg = this.getConfig();
        if (!cfg.enabled) {
            return {
                status: 404,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'webhook channel disabled' }),
            };
        }
        if (req.method.toUpperCase() !== 'POST') {
            return {
                status: 405,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'method not allowed' }),
            };
        }
        const timestamp = headerValue(req.headers, 'x-im-hub-timestamp');
        const signature = headerValue(req.headers, 'x-im-hub-signature') ?? headerValue(req.headers, 'x-signature-256');
        const check = verifyWebhookSignature({
            secret: cfg.signingSecret,
            timestamp,
            signature,
            rawBody: req.rawBody,
            nowMs: this.nowMs(),
            replayWindowSec: cfg.replayWindowSec,
        });
        if (!check.ok) {
            return {
                status: 401,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: check.reason ?? 'unauthorized' }),
            };
        }
        let body;
        try {
            body = JSON.parse(req.rawBody);
        }
        catch {
            return {
                status: 400,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'invalid JSON body' }),
            };
        }
        const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
        const senderId = typeof body.senderId === 'string' ? body.senderId.trim() : '';
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!conversationId || !senderId || !text) {
            return {
                status: 400,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'conversationId, senderId, and text are required' }),
            };
        }
        const messageId = typeof body.messageId === 'string' && body.messageId.trim()
            ? body.messageId.trim()
            : randomUUID();
        if (this.recordSeen(messageId)) {
            return {
                status: 202,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ accepted: true, duplicate: true, messageId }),
            };
        }
        const chatType = body.chatType === 'group' ? 'group' : 'direct';
        const rawReplyUrl = typeof body.replyUrl === 'string' ? body.replyUrl.trim() : undefined;
        const validatedReply = rawReplyUrl ? resolveReplyTarget(rawReplyUrl, cfg.outboundUrl) : undefined;
        if (rawReplyUrl && !validatedReply) {
            return {
                status: 400,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'invalid replyUrl' }),
            };
        }
        this.status.lastEventAt = this.nowMs();
        this.status.messageCount += 1;
        try {
            const result = this.onMessage({
                channel: 'webhook',
                messageId,
                conversationId,
                chatType,
                senderId,
                senderName: typeof body.senderName === 'string' ? body.senderName : undefined,
                text,
                mentioned: typeof body.mentioned === 'boolean' ? body.mentioned : chatType === 'direct',
                replyContext: validatedReply ? { replyUrl: validatedReply.url } : undefined,
                receivedAt: this.nowMs(),
            });
            void Promise.resolve(result).catch((error) => {
                this.onEvent?.('error', `webhook message handler failed: ${error instanceof Error ? error.message : String(error)}`);
            });
        }
        catch (error) {
            this.onEvent?.('error', `webhook message admission failed: ${error instanceof Error ? error.message : String(error)}`);
            return {
                status: 503,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'message queue unavailable' }),
            };
        }
        return {
            status: 202,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ accepted: true, messageId }),
        };
    }
    async testConnection() {
        const cfg = this.getConfig();
        if (!cfg.signingSecret) {
            return { ok: false, detail: '入站签名密钥 (signingSecret) 为空' };
        }
        if (!cfg.outboundUrl) {
            return { ok: true, detail: 'HMAC-SHA256 签名密钥已就绪（仅入站回调模式）' };
        }
        try {
            const timestamp = String(Math.floor(this.nowMs() / 1000));
            const payload = JSON.stringify({ type: 'ping', source: 'dsh-im-hub', timestamp });
            const response = await this.fetchImpl(cfg.outboundUrl, {
                method: 'POST',
                headers: {
                    ...cfg.outboundHeaders,
                    'content-type': 'application/json; charset=utf-8',
                    'x-im-hub-timestamp': timestamp,
                    'x-im-hub-signature': signWebhookPayload(cfg.signingSecret, timestamp, payload),
                },
                body: payload,
            });
            if (!response.ok) {
                return { ok: false, detail: `出站回调返回 HTTP ${response.status}` };
            }
            return { ok: true, detail: `出站回调探测成功 (HTTP ${response.status})` };
        }
        catch (error) {
            this.onEvent?.('warn', `webhook ping failed: ${error instanceof Error ? error.message : String(error)}`);
            return { ok: false, detail: error instanceof Error ? error.message : String(error) };
        }
    }
    recordSeen(messageId) {
        if (this.dedupIds.has(messageId))
            return true;
        this.dedupIds.add(messageId);
        if (this.dedupIds.size > 512) {
            const oldest = this.dedupIds.values().next().value;
            if (oldest !== undefined)
                this.dedupIds.delete(oldest);
        }
        return false;
    }
}
