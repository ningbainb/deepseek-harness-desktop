import { AsyncLocalStorage } from 'node:async_hooks';
export const VALUE_MODE_SUBAGENT_REQUEST_LIMIT = 'VALUE_MODE_SUBAGENT_REQUEST_LIMIT';
const SPAWN_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_teammate_role']);
function limitMessage(limit) {
    return `Value Mode's shared subagent model request limit (${limit}) has been reached for this user task.`;
}
function relayParent(agent, message) {
    const { origin, parentSession } = agent.session.header;
    const source = message.source;
    if (origin === 'subagent' && parentSession !== undefined && parentSession !== agent.id
        && source.kind === 'agent-message' && source.form === 'relay' && source.senderSessionId === parentSession)
        return parentSession;
}
/** Share a live user task's model-request allowance across its local delegated work. */
export function installSubagentRequestBudget(ctx, limitForController, onBlocked) {
    const turns = new WeakMap();
    const latestControllerBudgets = new WeakMap();
    const queued = new WeakMap();
    const toolOrigin = new AsyncLocalStorage();
    function currentBudget(agent) {
        const turn = turns.get(agent.session);
        if (!turn?.signal?.aborted)
            return turn?.budget;
    }
    ctx.on('agent/pre-step', async ({ agent, turn, messages, signal }, next) => {
        const session = agent.session;
        const active = turns.get(session);
        if (active?.number === turn) {
            active.signal = signal;
            return next();
        }
        if (session.header.origin === 'subagent' || signal.aborted)
            return next();
        const decision = await next();
        if (decision.kind !== 'enter' || signal.aborted)
            return decision;
        let budget = latestControllerBudgets.get(session);
        // A result notice can open a new SDK turn while continuing the same user task.
        if (messages.some(message => message.source.kind === 'user'
            && decision.messages.some(admitted => admitted.id === message.id && admitted.source.kind === 'user'))) {
            const limit = limitForController(agent);
            budget = limit === undefined ? undefined : { limit, used: 0 };
            if (budget === undefined)
                latestControllerBudgets.delete(session);
            else
                latestControllerBudgets.set(session, budget);
        }
        turns.set(session, { number: turn, budget, signal });
        return decision;
    });
    // A native workflow can start a local child asynchronously after its caller's
    // turn closes. Match the original tool owner to the SDK's durable relay.
    ctx.on('tools/execute', async ({ agent }, next) => agent === undefined
        ? next()
        : toolOrigin.run({ agent, budget: currentBudget(agent) }, next));
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
        const parentId = relayParent(agent, message);
        if (parentId === undefined)
            return;
        const parent = ctx.agents.get(parentId);
        if (parent === undefined)
            return;
        const origin = toolOrigin.getStore();
        const budget = origin?.agent === parent ? origin.budget : currentBudget(parent);
        if (budget === undefined)
            return;
        let pending = queued.get(agent.session);
        if (pending === undefined) {
            pending = new Map();
            queued.set(agent.session, pending);
        }
        pending.set(message.id, budget);
    });
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const session = agent.session;
        const pending = queued.get(session);
        if (pending === undefined)
            return;
        const budget = pending.get(message.id);
        pending.delete(message.id);
        if (pending.size === 0)
            queued.delete(session);
        // Once bound, further steering in the same worker turn keeps that budget.
        if (budget !== undefined && turns.get(session)?.number !== turn)
            turns.set(session, { number: turn, budget });
    });
    ctx.on('agent/inbox/discarded', ({ agent, message }) => {
        const pending = queued.get(agent.session);
        if (pending?.delete(message.id) && pending.size === 0)
            queued.delete(agent.session);
    });
    ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end' && turns.get(session)?.number === event.data.turn)
            turns.delete(session);
    });
    function release(session) {
        turns.delete(session);
        latestControllerBudgets.delete(session);
        queued.delete(session);
    }
    ctx.on('agent/disposed', ({ agent }) => release(agent.session));
    ctx.on('session/disposed', release);
    ctx.on('tools/pre-execute', async ({ agent, name, signal }, next) => {
        if (agent === undefined || signal.aborted || !SPAWN_TOOLS.has(name))
            return next();
        const budget = currentBudget(agent);
        if (budget === undefined || budget.used < budget.limit)
            return next();
        return { kind: 'deny', reason: `${VALUE_MODE_SUBAGENT_REQUEST_LIMIT}: ${limitMessage(budget.limit)}`,
            info: { name: 'ValueModeSubagentRequestLimit', code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT } };
    }, { prepend: true });
    // Run after prepended middleware that can deny or redispatch a detached
    // request (such as Privacy Shield), and before the provider starts.
    ctx.on('llm/stream', async function* (request, next) {
        const { sessionId, signal, purpose } = request;
        if (sessionId !== undefined && purpose === undefined && signal !== undefined && !signal.aborted) {
            const agent = ctx.agents.get(sessionId);
            const turn = agent?.session.header.origin === 'subagent' ? turns.get(agent.session) : undefined;
            const budget = turn?.signal === signal ? turn.budget : undefined;
            if (budget !== undefined) {
                if (budget.used >= budget.limit) {
                    yield { type: 'finish', reason: { kind: 'error',
                            failure: { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT, message: limitMessage(budget.limit) } } };
                    return;
                }
                // New dispatches and retries reserve synchronously before yielding.
                budget.used++;
            }
        }
        yield* next();
    }, { global: true });
    ctx.on('agent/request-error', async (attempt, next) => {
        if (attempt.failure.code !== VALUE_MODE_SUBAGENT_REQUEST_LIMIT)
            return next();
        onBlocked?.(attempt);
        return undefined;
    }, { prepend: true });
}
