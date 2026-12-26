/**
 * @module @ningbainb/dsh-value-mode
 * Value Mode (性价比模式) DSH Plugin
 *
 * Balances coding performance and model cost by using the expert model as the
 * top-level controller and the configured executor model for delegated child
 * agents.
 */
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VALUE_MODE_RESTRICTED_PROVIDERS, isEffectivelyActive, isCompleteModelRoute, resolveEffectiveConfig, resolveResolvedConfig, resolveSessionConfig, } from "./core/config.js";
import { buildSystemPromptGuidance, VALUE_MODE_SECTION_NAME, VALUE_MODE_SECTION_ORDER, } from "./core/policy.js";
import { createConsultExpertTool } from "./core/expert.js";
import { valueModeState } from "./core/state.js";
import { installSubagentRequestBudget, isSubagentBudgetDenial } from "./subagent-budget.js";
import { openSubagentBudgetLedger } from "./subagent-budget-ledger.js";
import { createSessionControlTools, createSessionUsage } from "./core/session-controls.js";
import { resolveRequestTariff } from "./core/request-tariff.js";
import { DELEGATED_COST_SERVICE, DELEGATED_TASK_COST_SERVICE } from "./core/delegated-cost.js";
import { readOwnerDelegatedCost, readOwnerDelegatedTaskCost } from "./owner-delegated-cost.js";
import { readValueModeHealth } from "./core/model-selection.js";
import { createRouteReasoningCache, hasReportedUsage, sameModel, sameSelection, selectRoutedModel } from "./core/routed-call.js";
import { classifyTaskComplexity } from "./core/adaptive-effort.js";
import { emitValueModeRuntimeTelemetry, routeErrorType, routeParameters } from "./core/runtime-telemetry.js";
import { dshHome } from "./dsh-home.js";
import { syncPresetTrees } from "./sync.js";
import { declareBundledPreset } from "./preset-registry.js";
export const name = 'value-mode';
export const inject = ['tools', 'systemPrompt', 'settings', 'llm', 'agentDefaultModel'];
export * from "./core/config.js";
export * from "./core/schema.js";
export * from "./core/policy.js";
export * from "./core/expert.js";
export * from "./core/state.js";
export * from "./core/model-selection.js";
export * from "./core/runtime-telemetry.js";
export { dshHome } from "./dsh-home.js";
/** Absolute path of the bundled Value Mode agent-preset tree. */
export function bundledPresetsRoot() {
    return fileURLToPath(new URL('../presets/', import.meta.url));
}
const MAX_TRACKED_SESSION_PRESETS = 4_096;
/**
 * Resolve the effective agent preset for a session: live session projection
 * (authoritative across reloads and blank-window switches) -> live selection
 * event cache -> creation-time frozen header fallback.
 */
export function resolveSessionAgentPreset(ctx, agent, presetBySessionId) {
    const ctxLike = ctx;
    const registry = (ctxLike.get?.('agentPresets') ?? ctxLike.agentPresets);
    if (agent?.session !== undefined && typeof registry?.presetForSession === 'function') {
        try {
            const projected = registry.presetForSession(agent.session);
            if (typeof projected === 'string' || projected === null) {
                return projected;
            }
        }
        catch {
            // Fall through when synthetic/mock sessions have no projection handle.
        }
    }
    if (typeof agent?.id === 'string' && presetBySessionId.has(agent.id)) {
        return presetBySessionId.get(agent.id);
    }
    return agent?.session?.header?.agentPreset;
}
function readDefaultExpert(ctx) {
    const service = ctx.agentDefaultModel;
    try {
        const selection = service?.currentSelection?.();
        if (!isCompleteModelRoute(selection))
            return undefined;
        if (VALUE_MODE_RESTRICTED_PROVIDERS.has(selection.provider.trim()))
            return undefined;
        return { ...selection };
    }
    catch {
        return undefined;
    }
}
/**
 * Copy the bundled preset into the DSH discovery root. The preset must be
 * available even when the settings switch is off: users need to be able to
 * select Value Mode in the conversation header before configuring its models.
 */
function syncBundledPreset(ctx) {
    const targetRoot = join(dshHome(), '.agent-presets');
    try {
        mkdirSync(targetRoot, { recursive: true });
        const result = syncPresetTrees(bundledPresetsRoot(), targetRoot);
        for (const { id, error } of result.failed) {
            ctx.logger?.warn?.(`dsh-value-mode: preset ${id} sync failed: ${error}`);
        }
        if (result.synced.length > 0) {
            ctx.logger?.info?.(`dsh-value-mode: presets synced into ${targetRoot}: ${result.synced.join(', ')}`);
        }
    }
    catch (error) {
        ctx.logger?.warn?.(`dsh-value-mode: preset sync failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}
/**
 * Apply the Value Mode host plugin to Cordis context.
 */
export function apply(ctx, initialConfig = {}) {
    const currentSource = () => Object.fromEntries(Object.entries(initialConfig).map(([key, field]) => [key,
        typeof field === 'object' && field !== null && 'get' in field && typeof field.get === 'function'
            ? field.get() : field]));
    const configuredTariff = (provider, model) => {
        const tariffs = currentSource().requestTariffs;
        // An explicit but ambiguous route is unpriced. A live price must not
        // silently replace the user's own rate for that route.
        if (Array.isArray(tariffs) && tariffs.some(row => row?.provider === provider && row?.model === model)) {
            return resolveRequestTariff(tariffs, provider, model);
        }
        const liveBai = ctx
            .get?.('baiLiveTariffSource', false);
        return liveBai?.(provider, model);
    };
    ctx.provide('configuredModelRequestTariff', configuredTariff);
    const routedRequestAttempts = new Map();
    const lastSettlement = new WeakMap();
    const streams = new Map();
    const presetBySessionId = new Map();
    const complexityBySessionId = new Map();
    let readDelegatedCost;
    const extractPromptText = (content) => {
        if (typeof content === 'string')
            return content;
        if (!Array.isArray(content))
            return '';
        return content
            .map(part => (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
            ? part.text
            : ''))
            .filter(Boolean)
            .join('\n');
    };
    const recordSessionComplexity = (sessionId, promptText, step) => {
        const complexity = classifyTaskComplexity(promptText, { step });
        complexityBySessionId.delete(sessionId);
        complexityBySessionId.set(sessionId, complexity);
        while (complexityBySessionId.size > MAX_TRACKED_SESSION_PRESETS) {
            const oldest = complexityBySessionId.keys().next().value;
            if (typeof oldest !== 'string')
                break;
            complexityBySessionId.delete(oldest);
        }
    };
    ctx.on('session/disposed', session => {
        const sessionId = String(session.id);
        valueModeState.releaseSession(sessionId);
        presetBySessionId.delete(sessionId);
        complexityBySessionId.delete(sessionId);
        for (const [key, attempt] of routedRequestAttempts) {
            if (attempt.sessionId === sessionId)
                routedRequestAttempts.delete(key);
        }
        for (const [key, { attempt }] of streams) {
            if (attempt.sessionId === sessionId)
                streams.delete(key);
        }
    });
    ctx.on('agent-preset/selected', (sessionId, agentPreset) => {
        if (typeof sessionId !== 'string' || sessionId.length === 0)
            return;
        if (typeof agentPreset !== 'string' && agentPreset !== null)
            return;
        presetBySessionId.delete(sessionId);
        presetBySessionId.set(sessionId, agentPreset);
        while (presetBySessionId.size > MAX_TRACKED_SESSION_PRESETS) {
            const oldest = presetBySessionId.keys().next().value;
            if (typeof oldest !== 'string')
                break;
            presetBySessionId.delete(oldest);
        }
    });
    const requestKey = (id, { turn, step }) => {
        if (typeof id !== 'string' || !Number.isSafeInteger(turn) || !Number.isSafeInteger(step))
            return undefined;
        return `${id}:${turn}:${step}`;
    };
    function pendingAttempt(key, session, attemptId) {
        const attempt = key === undefined ? undefined : routedRequestAttempts.get(key);
        if (!attempt || attempt.owner.deref() !== session)
            return;
        // The previous finish may arrive again before its retry opens a stream.
        if (attemptId !== undefined && (lastSettlement.get(session) === attemptId
            || (attempt.attemptId !== undefined && attempt.attemptId !== attemptId)))
            return;
        return attempt;
    }
    const pruneRoutedRequestAttempts = (now) => {
        for (const [key, { timestamp }] of routedRequestAttempts) {
            if (now - timestamp > 10 * 60_000)
                routedRequestAttempts.delete(key);
        }
        while (routedRequestAttempts.size > 2_048) {
            const oldest = routedRequestAttempts.keys().next().value;
            if (typeof oldest !== 'string')
                break;
            routedRequestAttempts.delete(oldest);
        }
        for (const [stream, { key, attempt }] of streams) {
            if (routedRequestAttempts.get(key) !== attempt)
                streams.delete(stream);
        }
    };
    // Register the named agent preset independently of the settings switch so
    // it appears beside the other modes in dsh-mode-switcher immediately after
    // startup. Routing below remains session-scoped to this preset.
    syncBundledPreset(ctx);
    declareBundledPreset(ctx, 'value-mode', join(bundledPresetsRoot(), 'value-mode'));
    const liveExpertTurns = new WeakMap();
    const failureSessions = new WeakSet();
    ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/start')
            liveExpertTurns.set(session, event.data.turn);
        else if (event.type === 'step/end') {
            // Preparation may fail before start, or a throwing stream may end as
            // assistant/attempt without request-finish. Active streams still own their result.
            const key = requestKey(session.id, event.data);
            const attempt = pendingAttempt(key, session);
            if (key === undefined || !attempt)
                return;
            if (attempt.attemptId === undefined)
                settleRoute(key, attempt, 'undispatched');
            else if (attempt.awaitingFinish)
                settleRoute(key, attempt, attempt.signal.aborted ? 'cancelled' : 'unknown');
        }
        else if (event.type === 'turn/end') {
            if (liveExpertTurns.get(session) === event.data.turn)
                liveExpertTurns.delete(session);
            complexityBySessionId.delete(String(session.id));
            if (failureSessions.delete(session))
                valueModeState.resetExecutorFailure(String(session.id));
        }
        else if (event.type === 'user/message') {
            const text = extractPromptText(event.data?.content);
            if (text)
                recordSessionComplexity(String(session.id), text);
        }
    });
    ctx.tools.register(createConsultExpertTool(ctx, () => currentSource(), session => liveExpertTurns.get(session)));
    ctx.inject(['userScope', 'sessions', 'approval'], ownerCtx => {
        const usage = createSessionUsage();
        ownerCtx.on('session/event', (session, event) => {
            if (event.type === 'assistant/message')
                usage.record(session, event.data.usage);
        });
        for (const tool of createSessionControlTools(ownerCtx, {
            config: currentSource,
            defaultExpert: () => readDefaultExpert(ownerCtx),
            selected: agent => resolveSessionAgentPreset(ownerCtx, agent, presetBySessionId) === 'value-mode',
            usage: usage.read,
            latestDelegatedCost: sessionId => readDelegatedCost?.(sessionId),
        }))
            ownerCtx.tools.register(tool);
    });
    // Inject concise role-specific guidance for the controller and child agents.
    ctx.systemPrompt.section({
        name: VALUE_MODE_SECTION_NAME,
        order: VALUE_MODE_SECTION_ORDER,
        text: (assembly) => {
            if (resolveSessionAgentPreset(ctx, assembly.agent, presetBySessionId) !== 'value-mode') {
                return '';
            }
            const agent = assembly.agent;
            const source = resolveSessionConfig(currentSource(), agent ? valueModeState.getSessionOverride(agent.session.id) : undefined);
            const config = resolveEffectiveConfig(source, readDefaultExpert(ctx));
            if (!isEffectivelyActive(config)) {
                return '';
            }
            const role = assembly.agent?.session.header?.origin === 'subagent' ? 'subagent' : 'controller';
            return buildSystemPromptGuidance(config, { role });
        },
    });
    const standalone = createRouteReasoningCache(ctx.llm);
    ctx.effect(() => standalone.clear, 'value-mode model capability lookups');
    // Optional Desktop service coalesces exact lookups with context budgeting and vision.
    const capabilities = () => ctx.get?.('contextBudget', false);
    const reasoningCache = {
        warm(route) {
            const shared = capabilities();
            return shared?.resolveModel && shared.readModel ? shared.resolveModel(route.provider, route.model) : standalone.warm(route);
        },
        read(route) {
            const shared = capabilities();
            return shared?.resolveModel && shared.readModel ? shared.readModel(route)?.reasoning : standalone.read(route);
        },
    };
    const appliedModels = new WeakMap();
    const effectiveConfigFor = (agent) => resolveEffectiveConfig(resolveSessionConfig(currentSource(), valueModeState.getSessionOverride(agent.id)), readDefaultExpert(ctx));
    function routeFor(agent, config) {
        if (resolveSessionAgentPreset(ctx, agent, presetBySessionId) !== 'value-mode'
            || readValueModeHealth(config, ctx.llm).status !== 'active')
            return undefined;
        const isSubagent = agent.session.header.origin === 'subagent';
        if (!isSubagent && valueModeState.getDepth(agent.id) > 0)
            return undefined;
        const route = isSubagent ? config.executor : config.expert;
        if (!isCompleteModelRoute(route) || VALUE_MODE_RESTRICTED_PROVIDERS.has(route.provider.trim()))
            return undefined;
        return route;
    }
    ctx.inject(['agents', 'sessions'], budgetCtx => {
        let ledger;
        const resolveLedger = (create) => {
            if (ledger !== undefined)
                return ledger;
            const profile = process.env.DSH_PROFILE ?? 'web';
            if (profile === '' || profile === '.' || profile === '..' || /[\\/:]/u.test(profile)) {
                throw new Error('Value Mode budget requires a local profile name.');
            }
            const path = join(dshHome(), 'profiles', profile, 'state', 'value-mode', 'subagent-budget.sqlite');
            if (!create) {
                try {
                    lstatSync(path);
                }
                catch (error) {
                    if (error?.code === 'ENOENT')
                        return undefined;
                    throw error;
                }
            }
            ledger = openSubagentBudgetLedger(path);
            return ledger;
        };
        const readCost = (sessionId) => {
            try {
                return resolveLedger(false)?.latestCostSummary(sessionId);
            }
            catch {
                return undefined;
            }
        };
        readDelegatedCost = readCost;
        const readOwnerCost = () => readOwnerDelegatedCost(budgetCtx, controllerIds => resolveLedger(false)?.costSummary(controllerIds));
        const readOwnerTaskCost = (sessionId, messageId) => readOwnerDelegatedTaskCost(budgetCtx, sessionId, messageId, (controllerId, taskId) => resolveLedger(false)?.taskCostSummary(controllerId, taskId));
        budgetCtx.effect(() => budgetCtx.provide(DELEGATED_COST_SERVICE, readOwnerCost), 'value-mode owner cost estimates');
        budgetCtx.effect(() => budgetCtx.provide(DELEGATED_TASK_COST_SERVICE, readOwnerTaskCost), 'value-mode owner task cost estimates');
        budgetCtx.effect(() => () => {
            if (readDelegatedCost === readCost)
                readDelegatedCost = undefined;
            ledger?.close();
        }, 'value-mode subagent budget ledger');
        installSubagentRequestBudget(budgetCtx, agent => {
            const config = effectiveConfigFor(agent);
            return routeFor(agent, config) === undefined ? undefined : resolveResolvedConfig(config).maxSubagentRequestsPerTurn;
        }, resolveLedger, payload => {
            const key = requestKey(payload.agent.id, payload);
            const attempt = pendingAttempt(key, payload.agent.session);
            if (key !== undefined && attempt?.params.role === 'subagent')
                settleRoute(key, attempt, 'undispatched');
        }, async (session) => { await budgetCtx.sessions.flush(session); }, configuredTariff);
    });
    function selectModelForStep(agent, effortOnlyFor) {
        const applied = appliedModels.get(agent);
        const config = effectiveConfigFor(agent);
        const route = routeFor(agent, config);
        // A tool outcome may adjust effort on the current route. Defer changes
        // to the provider or model (including restoration) until the next input.
        if (effortOnlyFor && !sameModel(route, effortOnlyFor))
            return;
        if (!route && !applied)
            return;
        const current = agent.model.current();
        const previous = applied && sameSelection(current, applied.selected) ? applied.previous : current;
        if (!route) {
            if (previous && !sameSelection(current, previous))
                agent.model.select(previous);
            appliedModels.delete(agent);
            return;
        }
        void reasoningCache.warm(route);
        const isSubagent = agent.session.header.origin === 'subagent';
        const selected = selectRoutedModel(previous, route, reasoningCache.read(route), {
            role: isSubagent ? 'subagent' : 'controller',
            strategy: config.strategy ?? 'balanced',
            complexity: failureSessions.has(agent.session) &&
                valueModeState.getConsecutiveFailures(agent.id) >= resolveResolvedConfig(config).consecutiveFailuresThreshold
                ? 'complex' : complexityBySessionId.get(agent.id),
        });
        if (!sameSelection(current, selected))
            agent.model.select(selected);
        appliedModels.set(agent, { previous, selected });
    }
    function warmConfiguredModels() {
        const config = resolveEffectiveConfig(currentSource(), readDefaultExpert(ctx));
        if (!config.enabled)
            return;
        for (const route of [config.expert, config.executor]) {
            if (isCompleteModelRoute(route) && !VALUE_MODE_RESTRICTED_PROVIDERS.has(route.provider.trim())) {
                void reasoningCache.warm(route);
            }
        }
    }
    warmConfiguredModels();
    ctx.on('llm/adapters-updated', () => {
        standalone.clear();
        warmConfiguredModels();
    });
    ctx.on('llm/models-updated', () => {
        standalone.clear();
    });
    ctx.on('settings/document-updated', namespace => {
        if (namespace === 'ui-value-mode' || namespace === 'value-mode' || namespace === 'agent-default-model') {
            warmConfiguredModels();
        }
    });
    ctx.on('agent/created', async ({ agent, signal }) => {
        const route = routeFor(agent, effectiveConfigFor(agent));
        if (route) {
            await reasoningCache.warm(route);
            if (!signal?.aborted)
                selectModelForStep(agent);
        }
        return undefined;
    });
    // Both events run synchronously before the loop captures its model selection.
    // Claimed input also covers queued turns while the driver is already running.
    ctx.on('agent/status', ({ agent, status }) => {
        if (status === 'running')
            selectModelForStep(agent);
    });
    ctx.on('agent/inbox/claimed', ({ agent, message }) => {
        const text = extractPromptText(message?.content);
        if (text)
            recordSessionComplexity(agent.id, text);
        selectModelForStep(agent);
    });
    // Respond only at a threshold crossing. Keep the same provider, model, and
    // request allowance. A successful tool restores the task's normal effort.
    ctx.on('tools/result', (exec, result) => {
        const { agent } = exec;
        if (!agent || exec.parent || exec.signal?.aborted)
            return;
        const applied = appliedModels.get(agent);
        if (!applied || !sameSelection(agent.model.current(), applied.selected))
            return;
        if (result.isError && /DENI|APPROVAL|CANCEL|ABORT|PERMISSION/iu.test(result.error?.info?.code ?? ''))
            return;
        if (!result.isError && !failureSessions.has(agent.session))
            return;
        const threshold = resolveResolvedConfig(effectiveConfigFor(agent)).consecutiveFailuresThreshold;
        const wasElevated = valueModeState.getConsecutiveFailures(agent.id) >= threshold;
        if (result.isError) {
            failureSessions.add(agent.session);
            valueModeState.recordExecutorFailure(agent.id);
        }
        else {
            failureSessions.delete(agent.session);
            valueModeState.resetExecutorFailure(agent.id);
        }
        if (wasElevated !== (valueModeState.getConsecutiveFailures(agent.id) >= threshold)) {
            selectModelForStep(agent, applied.selected);
        }
    });
    // The SDK fixes model and effort before this event. Observe the actual route
    // for telemetry without changing the selection that tools and prompts used.
    ctx.on('agent/request', async (payload, next) => {
        const resolved = await next();
        const { agent, signal } = payload;
        const config = effectiveConfigFor(agent);
        const route = routeFor(agent, config);
        if (!route || !sameModel(resolved, route) || signal.aborted)
            return resolved;
        const isSubagent = agent.session.header.origin === 'subagent';
        if (isSubagent)
            valueModeState.recordSubagentCall(agent.id);
        else
            valueModeState.recordControllerCall(agent.id);
        const key = requestKey(agent.id, payload);
        const params = routeParameters(isSubagent ? 'subagent' : 'main', config.strategy ?? 'balanced', resolved.model);
        if (key !== undefined) {
            const now = Date.now();
            pruneRoutedRequestAttempts(now);
            routedRequestAttempts.set(key, { timestamp: now, params, sessionId: agent.id, owner: new WeakRef(agent.session), signal });
        }
        emitValueModeRuntimeTelemetry({
            event: 'cost_mode_route', params, timestamp: new Date().toISOString(),
        });
        return resolved;
    });
    function settleRoute(key, attempt, errorType) {
        if (routedRequestAttempts.get(key) !== attempt)
            return;
        routedRequestAttempts.delete(key);
        const session = attempt.owner.deref();
        if (session && attempt.attemptId !== undefined)
            lastSettlement.set(session, attempt.attemptId);
        if (errorType === 'undispatched') {
            valueModeState.discardUndispatchedCall(attempt.sessionId, attempt.params.role);
            errorType = 'cancelled';
        }
        else if (attempt.usage)
            valueModeState.recordRouteUsage(attempt.sessionId, attempt.params.role, attempt.usage);
        const result = errorType === 'none' ? 'success' : errorType === 'cancelled' ? 'cancelled' : 'failure';
        emitValueModeRuntimeTelemetry({ event: 'cost_mode_route', timestamp: new Date().toISOString(),
            params: { ...attempt.params, result, error_type: errorType } });
    }
    ctx.on('agent/request-finish', async (payload, next) => {
        const key = requestKey(payload.agent.id, payload);
        const attempt = pendingAttempt(key, payload.agent.session, payload.attemptId);
        if (attempt && key !== undefined) {
            // A successful open stream owns its eventual settlement. A finish
            // without frames is itself evidence that the request was dispatched.
            if (attempt.attemptId !== undefined && payload.reason.kind !== 'error' && payload.reason.kind !== 'aborted')
                return next();
            attempt.attemptId ??= payload.attemptId;
            if (payload.usage && hasReportedUsage(payload.usage))
                attempt.usage = payload.usage;
            const cancelled = payload.reason.kind === 'aborted' || attempt.signal.aborted;
            settleRoute(key, attempt, cancelled ? 'cancelled' : payload.reason.kind === 'error' ? routeErrorType(payload.reason.failure) : 'none');
        }
        return next();
    });
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        const stream = `${agent.id}:${frame.attemptId}`;
        if (frame.type === 'start') {
            const key = requestKey(agent.id, frame);
            const attempt = pendingAttempt(key, agent.session, frame.attemptId);
            if (key !== undefined && attempt && attempt.attemptId === undefined) {
                attempt.attemptId = frame.attemptId;
                attempt.timestamp = Date.now();
                streams.set(stream, { key, attempt });
            }
            return;
        }
        const active = streams.get(stream);
        if (!active || active.attempt.owner.deref() !== agent.session)
            return;
        if (frame.type === 'chunk') {
            // Scope the stale-entry limit to idle time, including long reasoning streams.
            if (frame.time > active.attempt.timestamp)
                active.attempt.timestamp = frame.time;
            if (frame.chunk.type === 'usage' && hasReportedUsage(frame.chunk.usage))
                active.attempt.usage = { ...frame.chunk.usage };
            if (frame.chunk.type === 'finish') {
                const { reason } = frame.chunk;
                if (reason.kind === 'error' || reason.kind === 'aborted') {
                    // Cancellation after a denial can skip the budget's request-finish hook.
                    if (active.attempt.params.role === 'subagent' && isSubagentBudgetDenial(reason)) {
                        streams.delete(stream);
                        return settleRoute(active.key, active.attempt, 'undispatched');
                    }
                    active.terminal = reason.kind === 'aborted' ? 'cancelled' : routeErrorType(reason.failure);
                }
                else
                    active.terminal = 'none';
            }
            return;
        }
        streams.delete(stream);
        const { key, attempt, terminal } = active;
        // An interrupted response can be committed as a partial message. A failed
        // attempt ends before request-finish, which a retry guard may short-circuit.
        if (attempt.signal.aborted || frame.outcome.kind === 'abandoned')
            return settleRoute(key, attempt, 'cancelled');
        if (frame.outcome.eventType === 'assistant/message')
            return settleRoute(key, attempt, terminal ?? 'none');
        if (terminal !== undefined)
            return settleRoute(key, attempt, terminal === 'none' ? 'cancelled' : terminal);
        attempt.awaitingFinish = true;
    });
}
