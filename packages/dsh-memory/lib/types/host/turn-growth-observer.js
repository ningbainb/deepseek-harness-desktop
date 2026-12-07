import { extractDirectUserText } from "../core/query.js";
import { MAX_MEMORY_QUERY_LENGTH } from "../core/schema.js";
const CORRECTION = /^ {0,3}(?:纠正一下|更正一下|correction)[：:，,][ \t]*(\S.*)$/iu;
const MEMORY_REQUEST = /^ {0,3}(?:(?:请记住|记住)[：:，,]|(?:please[ \t]+)?remember(?:[：:,]|[ \t]+(?:that|to)\b))[ \t]*(\S.*)$/iu;
const MAX_PENDING_CAPTURES = 32;
function validLocator(value) {
    return Number.isSafeInteger(value) && value >= 0;
}
function normalHeader(header) {
    return header.origin === undefined && header.parentSession === undefined && !header.isSeeded && (header.delegationDepth ?? 0) === 0;
}
function parseDirectGrowthInput(event) {
    const { id, source, content } = event.data;
    if (source.kind !== 'user' || ('principal' in source && source.principal !== undefined)
        || !('rpcId' in source) || typeof source.rpcId !== 'string' || !source.rpcId
        || !id || !validLocator(event.seq) || !validLocator(event.time))
        return undefined;
    const [input] = content;
    if (content.length !== 1 || input?.type !== 'text' || input.text.length > MAX_MEMORY_QUERY_LENGTH)
        return undefined;
    const text = extractDirectUserText(event.data).trimEnd();
    if (/[\r\n?？]/u.test(text))
        return undefined;
    const correction = CORRECTION.exec(text);
    const body = correction?.[1] ?? MEMORY_REQUEST.exec(text)?.[1];
    if (!body || /^[>"'“‘<`]/u.test(body) || !/[\p{L}\p{N}]/u.test(body))
        return undefined;
    return {
        body,
        observation: {
            kind: correction === null ? 'memory-request' : 'correction',
            seq: event.seq, time: event.time, id, rpcId: source.rpcId,
        },
    };
}
function attributableInput(event) {
    return parseDirectGrowthInput(event)?.observation;
}
export function directGrowthMemoryRequestBody(event) {
    const input = parseDirectGrowthInput(event);
    return input?.observation.kind === 'memory-request' ? input.body.trim() : undefined;
}
export async function readExactGrowthEvent(readEvent, sessionId, seq, time, signal) {
    const request = { sessionId, seq, before: 0, after: 0 };
    const result = signal === undefined ? await readEvent(request) : await readEvent(request, signal);
    if (result.session.id === sessionId && normalHeader(result.session)
        && result.inheritedEventCount === 0 && result.target.seq === seq && result.target.time === time)
        return result.target;
    return undefined;
}
function currentOwner(context, session) {
    return context?.scope.source === 'desktop' && context.scope.deviceId === undefined && context.sessionId === String(session.id);
}
/** Capture only exact, durable ends of locally authorized live user turns. */
export function createGrowthTurnObserver(options) {
    const active = new WeakMap();
    const lastStart = new WeakMap();
    const pending = new WeakMap();
    let pendingCaptures = 0;
    function stillAuthorized(session, { context, revision }) {
        const current = options.contextFor(session);
        if (!currentOwner(current, session) || current.scope.principalId !== context.scope.principalId
            || current.workspaceId !== context.workspaceId)
            return false;
        const grant = options.getGrant(current);
        return grant?.mode === 'active' && grant.revision === revision;
    }
    async function capture(session, seq, time, live, input) {
        const { context, revision } = live;
        const isCurrent = () => stillAuthorized(session, live);
        if (!isCurrent() || !await options.flush(session) || !isCurrent())
            return;
        if (!await options.verifyGrant(context, revision) || !isCurrent())
            return;
        const end = await readExactGrowthEvent(options.readEvent, session.id, seq, time);
        if (end?.type !== 'turn/end' || end.data.turn !== live.turn || end.data.reason.kind !== 'completed' || !isCurrent())
            return;
        const sourceInput = await readExactGrowthEvent(options.readEvent, session.id, input.seq, input.time);
        if (sourceInput?.type !== 'user/message' || !isCurrent())
            return;
        const persisted = attributableInput(sourceInput);
        if (persisted?.kind !== input.kind || persisted.id !== input.id || persisted.rpcId !== input.rpcId)
            return;
        const source = {
            ...(context.workspaceId === undefined ? {} : { workspaceId: context.workspaceId }),
            sessionId: String(session.id), seq, time,
            inputSeq: input.seq, inputTime: input.time, kind: input.kind,
        };
        await options.record(context, source, revision, isCurrent);
    }
    return (session, event) => {
        if (event.type === 'turn/start') {
            if (!validLocator(event.seq) || event.seq <= (lastStart.get(session) ?? -1))
                return;
            active.delete(session);
            if (!options.hasActiveGrant() || !normalHeader(session.header))
                return;
            const context = options.contextFor(session);
            if (!currentOwner(context, session))
                return;
            const grant = options.getGrant(context);
            if (grant?.mode !== 'active')
                return;
            lastStart.set(session, event.seq);
            active.set(session, { seq: event.seq, turn: event.data.turn, context, revision: grant.revision });
            return;
        }
        if (event.type !== 'user/message' && event.type !== 'turn/end')
            return;
        const live = active.get(session);
        if (live === undefined || event.seq <= live.seq)
            return;
        if (event.type === 'user/message') {
            if (event.data.source.kind !== 'user')
                return;
            const input = live.input === undefined && stillAuthorized(session, live) ? attributableInput(event) : undefined;
            if (input === undefined)
                active.delete(session);
            else
                live.input = input;
            return;
        }
        active.delete(session);
        const { input } = live;
        const { seq, time } = event;
        if (input === undefined || !validLocator(seq) || !validLocator(time) || input.seq >= seq
            || event.data.turn !== live.turn || event.data.reason.kind !== 'completed' || pendingCaptures >= MAX_PENDING_CAPTURES
            || !stillAuthorized(session, live))
            return;
        pendingCaptures++;
        const previous = pending.get(session) ?? Promise.resolve();
        const next = previous.then(() => capture(session, seq, time, live, input)).catch(() => { }).finally(() => {
            pendingCaptures--;
            if (pending.get(session) === next)
                pending.delete(session);
        });
        pending.set(session, next);
    };
}
