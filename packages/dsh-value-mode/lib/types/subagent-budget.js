import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { hasReportedUsage } from "./core/routed-call.js";
export const VALUE_MODE_SUBAGENT_REQUEST_LIMIT = 'VALUE_MODE_SUBAGENT_REQUEST_LIMIT';
export const VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE = 'VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE';
export function isSubagentBudgetDenial(reason) {
    return (reason.kind === 'error' || reason.kind === 'aborted')
        && (reason.failure.code === VALUE_MODE_SUBAGENT_REQUEST_LIMIT
            || reason.failure.code === VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE);
}
const SPAWN_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_teammate_role']);
const unavailableBudget = Symbol('unavailable budget');
const unavailableFailure = {
    code: VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE,
    message: 'Value Mode could not verify the shared allowance for this delegated request.',
};
function cancelledRequest() {
    return { type: 'finish', reason: { kind: 'aborted',
            failure: { code: 'ABORTED', message: 'The delegated model request was cancelled.' } } };
}
function exhaustedFailure(limit) {
    return { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT,
        message: `Value Mode's shared subagent model request limit (${limit}) has been reached for this user task.` };
}
function finishOutcome(reason) {
    if (reason.kind === 'aborted')
        return 'cancelled';
    if (reason.kind === 'error')
        return 'failed';
    return reason.kind === 'max-tokens' ? 'truncated' : 'completed';
}
function relayParent(agent, message) {
    const { origin, parentSession } = agent.session.header;
    const source = message.source;
    if (origin === 'subagent' && parentSession !== undefined && parentSession !== agent.id
        && source.kind === 'agent-message' && source.form === 'relay' && source.senderSessionId === parentSession)
        return parentSession;
}
/** Share a user's task allowance across local delegated work and Host restarts. */
export function installSubagentRequestBudget(ctx, limitForController, resolveLedger, onBlocked, flushController, tariffForRequest) {
    const turns = new WeakMap();
    const latestControllerBudgets = new WeakMap();
    const queued = new WeakMap();
    const toolOrigin = new AsyncLocalStorage();
    ctx.effect(() => () => toolOrigin.disable());
    function currentBudget(agent) {
        const turn = turns.get(agent.session);
        if (!turn?.signal?.aborted)
            return turn?.budget;
    }
    function restoreControllerBudget(agent, turn) {
        const saved = latestControllerBudgets.get(agent.session);
        if (saved === unavailableBudget || saved === null)
            return saved ?? undefined;
        try {
            const current = resolveLedger(false)?.currentTask(agent.id);
            if (current !== undefined)
                return current.turn < turn ? current : unavailableBudget;
            if (saved !== undefined)
                return unavailableBudget;
        }
        catch {
            if (saved !== undefined || limitForController(agent) !== undefined)
                return unavailableBudget;
        }
    }
    ctx.on('agent/pre-step', async ({ agent, turn, step, messages, signal }, next) => {
        const session = agent.session;
        const active = turns.get(session);
        if (active?.number === turn) {
            if (active.step !== step)
                active.nextAttempt = 0;
            active.step = step;
            active.signal = signal;
            return next();
        }
        if (session.header.origin === 'subagent' || signal.aborted)
            return next();
        const decision = await next();
        if (decision.kind !== 'enter' || signal.aborted)
            return decision;
        // A result notice can open a new SDK turn while continuing the same user task.
        const input = messages.find(message => message.source.kind === 'user'
            && decision.messages.some(admitted => admitted.id === message.id && admitted.source.kind === 'user'));
        let budget;
        if (input === undefined) {
            budget = restoreControllerBudget(agent, turn);
        }
        else {
            const limit = limitForController(agent);
            try {
                const ledger = resolveLedger(limit !== undefined);
                if (ledger && (limit !== undefined || ledger.currentTask(agent.id) !== undefined)) {
                    // Anchor the grant to the SDK's claimed input before publishing its
                    // durable pointer. At this hook the inbox claim is already in the log.
                    await flushController?.(session);
                    if (signal.aborted)
                        return decision;
                    budget = ledger.openTask(agent.id, turn, input.id, limit);
                }
                if (limit !== undefined && budget === undefined)
                    budget = unavailableBudget;
            }
            catch {
                if (limit !== undefined)
                    budget = unavailableBudget;
            }
            latestControllerBudgets.set(session, budget ?? null);
        }
        turns.set(session, { number: turn, step, nextAttempt: 0, budget, signal });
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
        let budget = origin?.agent === parent ? origin.budget : currentBudget(parent);
        if (budget !== undefined && budget !== unavailableBudget) {
            try {
                const ledger = resolveLedger(false);
                if (!ledger)
                    budget = unavailableBudget;
                else {
                    ledger.bindRelay(agent.id, message.id, parentId, budget);
                    budget = ledger.readRelay(agent.id, message.id, parentId) ?? unavailableBudget;
                }
            }
            catch {
                budget = unavailableBudget;
            }
        }
        let pending = queued.get(agent.session);
        if (pending === undefined) {
            pending = new Map();
            queued.set(agent.session, pending);
        }
        pending.set(message.id, budget ?? null);
    });
    function restoreRelayBudget(agent, message) {
        const parentId = relayParent(agent, message);
        if (parentId === undefined)
            return undefined;
        const parent = ctx.agents.get(parentId);
        const managed = parent !== undefined && currentBudget(parent) !== undefined;
        try {
            const ledger = resolveLedger(false);
            const bound = ledger?.readRelay(agent.id, message.id, parentId);
            if (bound !== undefined)
                return bound;
            // The SDK persists its inbox before publishing the live insertion event.
            // Never assign a recovered but unbound relay to a different user task.
            if (managed || ledger?.currentTask(parentId) !== undefined)
                return unavailableBudget;
        }
        catch {
            if (managed || limitForController(agent) !== undefined)
                return unavailableBudget;
        }
    }
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const session = agent.session;
        const pending = queued.get(session);
        const cached = pending?.get(message.id);
        if (pending?.delete(message.id) && pending.size === 0)
            queued.delete(session);
        // Once bound, further steering in the same worker turn keeps that budget.
        if (turns.get(session)?.number === turn)
            return;
        const budget = cached === undefined ? restoreRelayBudget(agent, message) : cached ?? undefined;
        if (budget !== undefined) {
            turns.set(session, { number: turn, step: 0, nextAttempt: 0, budget, relayId: message.id });
        }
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
        if (budget === undefined)
            return next();
        let failure = unavailableFailure;
        if (budget !== unavailableBudget) {
            try {
                const ledger = resolveLedger(false);
                if (ledger) {
                    if (ledger.remaining(budget) > 0)
                        return next();
                    failure = exhaustedFailure(budget.limit);
                }
            }
            catch {
                // A failed read cannot establish that the next worker has allowance.
            }
        }
        return { kind: 'deny', reason: `${failure.code}: ${failure.message}`,
            info: { name: 'ValueModeSubagentBudget', code: failure.code } };
    }, { prepend: true });
    // Run after prepended middleware that can deny or redispatch a detached
    // request (such as Privacy Shield), and before the provider starts.
    ctx.on('llm/stream', async function* (request, next) {
        const { sessionId, signal, purpose } = request;
        const agent = sessionId === undefined ? undefined : ctx.agents.get(sessionId);
        const turn = agent?.session.header.origin === 'subagent' ? turns.get(agent.session) : undefined;
        if (purpose !== undefined || signal === undefined || turn?.signal !== signal
            || turn.budget === undefined || turn.relayId === undefined || sessionId === undefined) {
            yield* next();
            return;
        }
        if (signal.aborted) {
            yield cancelledRequest();
            return;
        }
        const budget = turn.budget;
        const id = createHash('sha256').update(JSON.stringify([
            sessionId, turn.relayId, turn.number, turn.step, turn.nextAttempt++,
        ])).digest('hex');
        let ledger;
        let failure = unavailableFailure;
        if (budget !== unavailableBudget) {
            try {
                ledger = resolveLedger(false);
                const tariff = tariffForRequest?.(request.provider, request.model);
                const admission = ledger?.admit(budget, {
                    id, childId: sessionId, workerTurn: turn.number, step: turn.step, provider: request.provider, model: request.model,
                    ...(tariff === undefined ? {} : { tariff }),
                });
                if (admission === 'admitted')
                    failure = undefined;
                else if (admission === 'exhausted')
                    failure = exhaustedFailure(budget.limit);
            }
            catch {
                // No confirmed durable admission, including a failed disk write.
            }
        }
        if (failure !== undefined || ledger === undefined || budget === unavailableBudget) {
            yield { type: 'finish', reason: { kind: 'error', failure: failure ?? unavailableFailure } };
            return;
        }
        const admittedLedger = ledger;
        const admittedBudget = budget;
        let usage;
        let terminal;
        let savedUsage = false;
        function settle(outcome) {
            // A late receipt may fill previously unknown usage for this exact admission.
            if (terminal && (savedUsage || !usage))
                return;
            terminal ??= outcome;
            savedUsage = usage !== undefined;
            try {
                admittedLedger.settle(admittedBudget, id, terminal, usage);
            }
            catch {
                ctx.logger?.warn?.('Value Mode could not settle a delegated model request. Its admission remains counted.');
            }
        }
        function receive(item) {
            if (item.done || item.value.type !== 'usage' || !hasReportedUsage(item.value.usage))
                return;
            usage = { ...item.value.usage };
            if (signal?.aborted)
                settle('cancelled');
        }
        // Keep only one abort listener and one pending read. Racing every token
        // against a single cancellation promise would retain past reads.
        let interrupt;
        const wait = (pending) => {
            const demand = Promise.withResolvers();
            interrupt = () => demand.resolve(undefined);
            if (signal.aborted)
                interrupt();
            void pending.then(demand.resolve, demand.reject);
            return demand.promise;
        };
        const onAbort = () => { settle('cancelled'); interrupt?.(); };
        signal.addEventListener('abort', onAbort, { once: true });
        let unfinished = 'cancelled';
        let iterator;
        let finished = false;
        try {
            iterator = next()[Symbol.asyncIterator]();
            while (!signal.aborted) {
                const pending = iterator.next();
                const item = await wait(pending);
                interrupt = undefined;
                if (!item) {
                    // The outstanding read may still supply one receipt for this admission.
                    void pending.then(receive).catch(() => { });
                    break;
                }
                receive(item);
                if (signal.aborted)
                    break;
                if (item.done) {
                    iterator = undefined;
                    unfinished = 'failed';
                    return;
                }
                if (item.value.type === 'finish') {
                    finished = true;
                    settle(finishOutcome(item.value.reason));
                }
                yield item.value;
            }
            if (!finished)
                yield cancelledRequest();
        }
        catch (error) {
            unfinished = 'failed';
            throw error;
        }
        finally {
            settle(signal.aborted ? 'cancelled' : unfinished);
            try {
                // Async generators can block inside return() or queue it behind next().
                const close = iterator?.return?.bind(iterator);
                if (close)
                    await wait(Promise.resolve().then(() => close()));
            }
            finally {
                signal.removeEventListener('abort', onAbort);
            }
        }
    }, { global: true });
    ctx.on('agent/request-finish', async (attempt, next) => {
        if (!isSubagentBudgetDenial(attempt.reason))
            return next();
        onBlocked?.(attempt);
        return undefined;
    }, { prepend: true });
}
