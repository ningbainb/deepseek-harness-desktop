import { createHash, randomBytes } from 'node:crypto';
import { scanDlp } from "../core/dlp-scanner.js";
const MAX_PROJECTED_TEXT = 16 * 1024 * 1024;
const MAX_PLACEHOLDERS = 4096;
const MAX_GRANTS = 64;
const GRANT_DURATION = 30_000;
export function createOriginalSendGrants(now = Date.now) {
    const grants = new Map();
    return {
        authorize(session, provider, model, digest) {
            if (!/^[a-f0-9]{64}$/u.test(digest))
                throw new TypeError('invalid-approval-digest');
            const time = now();
            for (const [id, grant] of grants) {
                if (grant.expires <= time || grants.size >= MAX_GRANTS)
                    grants.delete(id);
            }
            grants.set(session, { provider, model, digest, expires: time + GRANT_DURATION });
        },
        consume(session, provider, model, text) {
            const grant = grants.get(session);
            if (!grant || grant.expires <= now() || grant.provider !== provider || grant.model !== model
                || grant.digest !== createHash('sha256').update(text).digest('hex'))
                return false;
            grants.delete(session);
            return true;
        },
    };
}
/** Build a detached provider projection. Message identities and durable inputs are unchanged. */
export function projectOutboundPrompt(request, rules, allowDirectUser = () => false) {
    const replacements = new Map();
    const reuse = new Map();
    const salt = randomBytes(8).toString('hex');
    let scanned = 0;
    let needsApproval = false;
    let unapprovedUserText = false;
    let unprojectable = false;
    function text(value, approveUser = false, allowReplace = true) {
        scanned += value.length;
        if (scanned > MAX_PROJECTED_TEXT) {
            unprojectable = needsApproval = true;
            return value;
        }
        const findings = scanDlp(value, rules);
        if (!findings.length || approveUser && allowDirectUser(value))
            return value;
        needsApproval = true;
        if (approveUser)
            unapprovedUserText = true;
        if (!allowReplace) {
            unprojectable = true;
            return value;
        }
        let result = '';
        let offset = 0;
        for (const hit of findings) {
            const original = value.slice(hit.start, hit.end);
            let marker = reuse.get(original);
            if (!marker) {
                if (replacements.size >= MAX_PLACEHOLDERS) {
                    unprojectable = true;
                    return value;
                }
                marker = '{{DSH-SECRET-' + salt + '.' + (replacements.size + 1) + '}}';
                replacements.set(marker, original);
                reuse.set(original, marker);
            }
            result += value.slice(offset, hit.start) + marker;
            offset = hit.end;
        }
        return result + value.slice(offset);
    }
    function json(value, depth = 0) {
        if (typeof value === 'string')
            return text(value);
        if (!value || typeof value !== 'object')
            return value;
        if (depth >= 64) {
            unprojectable = needsApproval = true;
            return value;
        }
        if (Array.isArray(value)) {
            const output = value.map(item => json(item, depth + 1));
            return output.some((item, index) => item !== value[index]) ? output : value;
        }
        const entries = Object.entries(value);
        const output = entries.map(([key, item]) => {
            text(key, false, false);
            if (typeof item !== 'string' || !/^(?:api[_-]?key|token|secret|password|authorization|cloudflare_api_token)$/iu.test(key)) {
                return [key, json(item, depth + 1)];
            }
            // Keep labeled patterns effective when a structured schema splits the
            // label and value across JSON nodes.
            const prefix = key + '=';
            return [key, text(prefix + item).slice(prefix.length)];
        });
        return output.some((entry, index) => entry[1] !== entries[index]?.[1]) ? Object.fromEntries(output) : value;
    }
    function content(block, allowDirect = false) {
        if (block.type === 'text' || block.type === 'reasoning') {
            const value = text(block.text, allowDirect && block.type === 'text');
            return value === block.text ? block : { ...block, text: value };
        }
        if (block.type === 'tool-call') {
            text(block.name, false, false);
            let args = block.arguments;
            try {
                const parsed = JSON.parse(args);
                const projected = json(parsed);
                if (projected !== parsed)
                    args = JSON.stringify(projected);
            }
            catch {
                text(args, false, false);
            }
            return args === block.arguments ? block : { ...block, arguments: args };
        }
        if (block.type === 'file' || block.type === 'image') {
            if (block.attachment.name)
                text(block.attachment.name, false, false);
            return block;
        }
        return json(block);
    }
    // A user message stops being the current input once the model or a tool has replied.
    const last = request.messages.findLastIndex(message => message.role !== 'system' && message.role !== 'developer');
    const directUser = request.messages[last]?.role === 'user' && request.messages[last].source?.kind === 'user' ? last : -1;
    const messages = request.messages.map((message, index) => {
        const parts = message.content.map((block) => content(block, index === directUser));
        return (parts.some((block, position) => block !== message.content[position])
            ? { ...message, content: parts } : message);
    });
    const projectTools = (tools) => tools.map(tool => ({
        ...tool,
        description: text(tool.description),
        parameters: json(tool.parameters),
    }));
    const tools = request.tools && projectTools(request.tools);
    const toolHistory = request.toolHistory && {
        tools: projectTools(request.toolHistory.tools),
        updates: request.toolHistory.updates.map(update => ({ ...update, additions: projectTools(update.additions) })),
    };
    const system = request.system === undefined ? undefined : text(request.system);
    const stop = request.stop?.map(value => text(value));
    // Adapter-private replay after a projected call can contain placeholders or
    // raw wire text. Rebuild it from the logical history on later calls.
    const sanitizedMessages = replacements.size ? messages.map(message => {
        if (message.role !== 'assistant' || message.source.replayState === undefined)
            return message;
        const { replayState: _discarded, ...source } = message.source;
        return { ...message, source };
    }) : messages;
    return { needsApproval, unapprovedUserText, unprojectable, replacements,
        request: { ...request, messages: sanitizedMessages, tools, toolHistory, system, stop } };
}
export function createOutboundAnswerDecoder(replacements) {
    const first = replacements.keys().next().value;
    const matcher = /\{\{DSH-SECRET-[a-f0-9]{16}\.\d{1,4}\}\}/gu;
    const prefix = first?.slice(0, first.lastIndexOf('.') + 1);
    const partials = new Map();
    const restore = (text) => text.replace(matcher, mark => replacements.get(mark) ?? mark);
    const flush = (index) => {
        const tail = partials.get(index) ?? '';
        partials.delete(index);
        return restore(tail);
    };
    return {
        restore,
        flush,
        indexes: () => partials.keys(),
        clear: () => { partials.clear(); replacements.clear(); },
        push(index, value) {
            if (!prefix)
                return value;
            const text = (partials.get(index) ?? '') + value;
            partials.delete(index);
            let keep = 0;
            const end = Math.min(text.length, prefix.length + 5);
            for (let n = 1; n <= end; n++) {
                const tail = text.slice(-n);
                if (prefix.startsWith(tail) || tail.startsWith(prefix) && /^(?:\d{0,4}|\d{1,4}\})$/u.test(tail.slice(prefix.length))) {
                    keep = n;
                }
            }
            if (keep)
                partials.set(index, text.slice(-keep));
            return restore(text.slice(0, text.length - keep));
        },
    };
}
/** Restore only user-visible prose, including placeholders split across deltas. */
export async function* restoreOutboundAnswer(stream, replacements) {
    const decoder = createOutboundAnswerDecoder(replacements);
    try {
        for await (const chunk of stream) {
            if (chunk.type === 'text-delta' && replacements.size) {
                const text = decoder.push(chunk.index, chunk.text);
                if (text)
                    yield { ...chunk, text };
            }
            else if (chunk.type === 'block-end' && chunk.block.type === 'text') {
                const tail = decoder.flush(chunk.index);
                if (tail)
                    yield { type: 'text-delta', index: chunk.index, text: tail };
                yield { ...chunk, block: { ...chunk.block, text: decoder.restore(chunk.block.text) } };
            }
            else if (chunk.type === 'finish') {
                for (const index of decoder.indexes())
                    yield { type: 'text-delta', index, text: decoder.flush(index) };
                const { replayState: _discarded, ...terminal } = chunk;
                yield terminal;
            }
            else {
                yield chunk;
            }
        }
    }
    finally {
        decoder.clear();
    }
}
function blocked(signal) {
    const failure = { code: 'OUTBOUND_DLP', message: 'Privacy Shield withheld sensitive model input.' };
    return { type: 'finish', reason: { kind: signal?.aborted ? 'aborted' : 'error', failure } };
}
export function installGlobalOutboundDlp(ctx, grants, isLoopback, shouldRestore = () => true) {
    const redispatched = new WeakSet();
    ctx.on('llm/stream', async function* (request, next) {
        const shield = ctx.desktopPrivacyShield;
        const policy = shield.getConfig().dlp;
        if (redispatched.delete(request) || !policy || policy.mode === 'off' || policy.bypassForLoopbackModels && isLoopback(request)) {
            yield* next();
            return;
        }
        const { sessionId, provider, model, signal } = request;
        const confirm = policy.mode === 'warn-confirm';
        const reviewedText = new Set();
        let projected = projectOutboundPrompt(request, policy.rules, confirm && sessionId ? value => {
            reviewedText.add(value);
            return grants.consume(sessionId, provider, model, value);
        } : undefined);
        if (!projected.needsApproval) {
            yield* next();
            return;
        }
        let decision = 'unavailable';
        if (confirm && (projected.unapprovedUserText || projected.unprojectable) && sessionId && !signal?.aborted) {
            const controller = ctx.get('sessionController', false);
            const service = ctx.get('approval');
            try {
                const agent = (await controller?.resolveAgent(sessionId))?.agent;
                if (service && agent && String(agent.session.id) === sessionId && !signal?.aborted) {
                    const en = projected.unprojectable
                        ? 'Privacy Shield could not safely mask this entire request. Send the assembled request to the selected model once?'
                        : 'Send the sensitive text in your current message to the selected model once? History and tool results will stay masked.';
                    const zh = projected.unprojectable
                        ? '隐私守护无法完整脱敏这次请求。是否允许将完整请求发送给当前模型一次？'
                        : '是否允许将当前消息中的敏感文本发送给当前模型一次？历史消息和工具结果仍会脱敏。';
                    shield.record('dlp', 'prompted', 'model-request', 'outbound-confirmation');
                    const answer = await service.request({ agent, toolName: 'privacy-outbound-request', signal, reason: en,
                        displayReason: { en, zh, 'zh-CN': zh } });
                    if (answer !== 'unavailable')
                        decision = answer === 'allowed-once' ? 'approved' : 'declined';
                }
            }
            catch { /* An unavailable owner can still use a masked request. */ }
        }
        if (decision === 'approved' && !signal?.aborted) {
            projected.replacements.clear();
            const sameRoute = request.provider === provider && request.model === model && request.sessionId === sessionId;
            if (sameRoute && projected.unprojectable) {
                yield* next();
                return;
            }
            projected = projectOutboundPrompt(request, policy.rules, value => sameRoute && reviewedText.has(value));
            if (!projected.needsApproval) {
                yield* next();
                return;
            }
        }
        if (!projected.unprojectable && !signal?.aborted && decision !== 'declined') {
            shield.record('dlp', 'scrubbed', 'model-request', confirm ? 'outbound-background-redacted' : 'outbound-redacted');
            redispatched.add(projected.request);
            // The SDK allows a waterfall listener to short-circuit with its own
            // stream. Only the detached provider view is passed on this invocation.
            const current = ctx.get('userScope')?.currentScope();
            if (confirm || current?.source === 'remote' || sessionId && !shouldRestore(sessionId))
                projected.replacements.clear();
            yield* restoreOutboundAnswer(this.stream(projected.request), projected.replacements);
            return;
        }
        projected.replacements.clear();
        shield.record('dlp', 'blocked-by-config', 'model-request', 'outbound-denied');
        yield blocked(signal);
    }, { prepend: true });
}
