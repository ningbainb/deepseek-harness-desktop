import { makeCouncilModel, selectCouncilRoutes, watchRelayCredential, } from "./host/sdk-adapter.js";
import { conductCouncil } from "./core/conduct.js";
import { councilCommand, encodeCouncilResult, parseCouncilInput } from "./core/protocol.js";
export const name = councilCommand;
export const inject = ['commands', 'llm'];
const activeLimit = 4;
const usesRelay = (route) => route.provider === 'project-relay';
export function apply(ctx) {
    const active = new Map();
    ctx.effect(() => ctx.commands.register({
        name,
        description: 'Ask several models to answer, anonymously review, or debate in this conversation',
        input: { hint: '[quick | deep | debate] <question>' },
        recordInput: false,
        handler: invoke,
    }), 'council command');
    ctx.effect(() => () => {
        for (const controller of active.values())
            controller.abort();
    }, 'council cancellation');
    async function invoke(invocation) {
        const input = parseCouncilInput(invocation.rawInput);
        if (!input)
            return { kind: 'error', text: 'Usage: /council [quick | deep | debate] <question>' };
        const sessionId = invocation.agent.session.id;
        if (active.has(sessionId) || active.size >= activeLimit) {
            return { kind: 'error', text: 'Another council is running. Try again when it finishes.' };
        }
        const cancellation = new AbortController();
        let signal = AbortSignal.any([invocation.signal, cancellation.signal]);
        let stopWatching;
        active.set(sessionId, cancellation);
        try {
            // Each phase resolves credentials independently. Include rotations during
            // discovery, but only cancel a council that actually seats a relay model.
            const changed = new AbortController();
            if (!input.routes || input.routes.some(usesRelay))
                stopWatching = watchRelayCredential(ctx, changed);
            const routes = await selectCouncilRoutes(invocation.agent.ctx.llm, invocation.agent.model.current(), input, signal);
            if (routes.length === 0 || input.routes && routes.length !== input.routes.length) {
                return { kind: 'error', text: 'The selected council model routes are unavailable.' };
            }
            if (routes.some(usesRelay))
                signal = AbortSignal.any([signal, changed.signal]);
            const result = await conductCouncil(input, routes, makeCouncilModel(ctx, invocation), signal);
            signal.throwIfAborted();
            return result
                ? { kind: 'success', text: encodeCouncilResult(result) }
                : { kind: 'error', text: 'The council did not receive a usable answer.' };
        }
        catch {
            return { kind: 'error', text: signal.aborted ? 'Council cancelled.' : 'Council unavailable.' };
        }
        finally {
            active.delete(sessionId);
            stopWatching?.();
        }
    }
}
