import { makeCouncilModel, selectCouncilRoutes, } from "./host/sdk-adapter.js";
import { conductCouncil } from "./core/conduct.js";
import { councilCommand, encodeCouncilResult, parseCouncilInput } from "./core/protocol.js";
export const name = councilCommand;
export const inject = ['commands', 'llm'];
const activeLimit = 4;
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
        const signal = AbortSignal.any([invocation.signal, cancellation.signal]);
        active.set(sessionId, cancellation);
        try {
            const routes = await selectCouncilRoutes(invocation.agent.ctx.llm, invocation.agent.model.current(), input, signal);
            if (routes.length === 0 || input.routes && routes.length !== input.routes.length) {
                return { kind: 'error', text: 'The selected council model routes are unavailable.' };
            }
            const result = await conductCouncil(input, routes, makeCouncilModel(ctx, invocation), signal);
            return result
                ? { kind: 'success', text: encodeCouncilResult(result) }
                : { kind: 'error', text: 'The council did not receive a usable answer.' };
        }
        catch {
            return { kind: 'error', text: signal.aborted ? 'Council cancelled.' : 'Council unavailable.' };
        }
        finally {
            active.delete(sessionId);
        }
    }
}
