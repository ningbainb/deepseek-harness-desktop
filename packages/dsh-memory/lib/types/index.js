import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { carrierKeyOf } from '@deepseek-ai/dsh-scope';
import z from '@deepseek-ai/schemastery';
import { DEFAULT_MEMORY_CONFIG, normalizeMemoryConfig, } from "./core/config.js";
import { MemoryService, } from "./core/service.js";
import { MEMORY_PROMPT_SECTION_TEMPLATE, } from "./core/rank.js";
import { extractCurrentUserQuery, extractDirectUserText, extractPendingUserQuery, observeMemoryPreference, proposeTurnMemory } from "./core/query.js";
import { MAX_MEMORY_QUERY_LENGTH } from "./core/schema.js";
import { createMemoryTool } from "./tools.js";
import { makeMemoryRoutes } from "./routes.js";
import { MemoryStore } from "./store.js";
import { createGrowthTurnObserver } from "./host/turn-growth-observer.js";
import { createGrowthCaptureRunner } from "./host/growth-capture-runner.js";
import { verifyDurableGrowthCapture } from "./host/turn-growth-durable-source.js";
import { createIdleGrowthMemoryReview, readGrowthMemoryRequest } from "./host/growth-memory-review.js";
import { GROWTH_MEMORY_REVIEW_IDLE_SERVICE } from "./core/growth-memory-idle.js";
import { GROWTH_REPORT_MEMORY_SERVICE } from "./core/growth-report.js";
export const name = 'memory';
export const inject = ['systemPrompt', 'sessions', 'sessionQuery', 'userScope', 'tools'];
export * from "./core/config.js";
export * from "./core/schema.js";
export * from "./core/rank.js";
export { MAX_MEMORY_L0_INJECTION_LENGTH, MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH } from "./core/recall.js";
export * from "./core/query.js";
export * from "./core/service.js";
export { MemoryStore, MemoryStoreError } from "./store.js";
export { makeMemoryRoutes, MEMORY_API_PREFIX } from "./routes.js";
export { createMemoryTool } from "./tools.js";
export const Config = z.object({
    version: z.number().step(1).default(1).volatile(),
    enabled: z.boolean().default(DEFAULT_MEMORY_CONFIG.enabled).volatile(),
    suggestAfterTurns: z.boolean().default(DEFAULT_MEMORY_CONFIG.suggestAfterTurns ?? false).volatile(),
});
function workspaceForSession(registry, sessionId) {
    try {
        return registry?.list().find(workspace => workspace.sessionIds.some(candidate => String(candidate) === sessionId))?.id;
    }
    catch {
        return undefined;
    }
}
function copyScope(scope) {
    return { ...scope };
}
/** Register owner-safe memory prompt, tool, settings and local routes. */
export function apply(ctx, initialConfig = { ...DEFAULT_MEMORY_CONFIG }) {
    const source = () => normalizeMemoryConfig(Object.fromEntries(Object.entries(initialConfig).map(([key, field]) => [key,
        typeof field === 'object' && field !== null && 'get' in field && typeof field.get === 'function'
            ? field.get() : field])));
    let workspaceRegistry;
    let sessionPersistence;
    const userScope = ctx.userScope;
    let searchBridge;
    const sessionScopes = new Map();
    const sessionsById = new Map();
    const turnEvidencePath = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'memory', 'turn-evidence.json');
    const turnEvidenceBySession = new Map();
    try {
        const raw = readFileSync(turnEvidencePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            for (const [sid, turns] of Object.entries(parsed).slice(-64)) {
                if (!turns || typeof turns !== 'object')
                    continue;
                const map = new Map();
                for (const [tKey, rec] of Object.entries(turns).slice(-64)) {
                    const turnNum = Number(tKey);
                    if (!Number.isSafeInteger(turnNum) || turnNum < 0 || !rec || typeof rec !== 'object')
                        continue;
                    map.set(turnNum, {
                        turn: turnNum,
                        memories: Array.isArray(rec.memories) ? rec.memories.slice(0, 12) : [],
                        skills: Array.isArray(rec.skills) ? rec.skills.filter(s => typeof s === 'string').slice(0, 12) : [],
                        recordedAt: typeof rec.recordedAt === 'number' ? rec.recordedAt : Date.now(),
                    });
                }
                if (map.size > 0)
                    turnEvidenceBySession.set(sid, map);
            }
        }
    }
    catch {
        // Missing or unreadable cache starts fresh.
    }
    let persistEvidenceTimer;
    const schedulePersistTurnEvidence = () => {
        if (persistEvidenceTimer !== undefined)
            return;
        persistEvidenceTimer = setTimeout(() => {
            persistEvidenceTimer = undefined;
            try {
                const snapshot = {};
                for (const [sid, byTurn] of turnEvidenceBySession) {
                    const entries = {};
                    for (const [tNum, rec] of byTurn) {
                        if (rec.memories.length > 0 || rec.skills.length > 0)
                            entries[String(tNum)] = rec;
                    }
                    if (Object.keys(entries).length > 0)
                        snapshot[sid] = entries;
                }
                mkdirSync(dirname(turnEvidencePath), { recursive: true });
                const tmp = `${turnEvidencePath}.${process.pid}.${Date.now()}.tmp`;
                writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
                renameSync(tmp, turnEvidencePath);
            }
            catch {
                // Non-fatal persistence failure.
            }
        }, 350);
    };
    ctx.effect(() => () => {
        if (persistEvidenceTimer !== undefined) {
            clearTimeout(persistEvidenceTimer);
            persistEvidenceTimer = undefined;
        }
    }, 'memory: turn evidence persistence cleanup');
    const upsertTurnEvidence = (sessionId, turn) => {
        let byTurn = turnEvidenceBySession.get(sessionId);
        if (!byTurn) {
            byTurn = new Map();
            turnEvidenceBySession.set(sessionId, byTurn);
            while (turnEvidenceBySession.size > 64) {
                const oldest = turnEvidenceBySession.keys().next().value;
                if (oldest !== undefined)
                    turnEvidenceBySession.delete(oldest);
            }
        }
        let record = byTurn.get(turn);
        if (!record) {
            record = { turn, memories: [], skills: [], recordedAt: Date.now() };
            byTurn.set(turn, record);
            while (byTurn.size > 64) {
                const oldest = byTurn.keys().next().value;
                if (oldest !== undefined)
                    byTurn.delete(oldest);
            }
        }
        return record;
    };
    const currentConfig = () => {
        try {
            return normalizeMemoryConfig(source());
        }
        catch {
            return { version: 1, enabled: false };
        }
    };
    const passiveSuggestionsEnabled = () => {
        const config = currentConfig();
        return config.enabled && config.suggestAfterTurns === true;
    };
    let passiveRevision = 0;
    const readAuthorizedGrowthRequest = (source, isAllowed, signal) => {
        const persistence = sessionPersistence;
        return readGrowthMemoryRequest(source, {
            persistence,
            isAllowed: async () => persistence === sessionPersistence && await isAllowed() && persistence === sessionPersistence,
            readEvent: (request, requestSignal) => ctx.sessionQuery.readEvent(request, requestSignal),
            signal,
        });
    };
    const service = new MemoryService({
        store: new MemoryStore({ storage: 'sqlite' }),
        userScope,
        search: () => searchBridge,
        resolveWorkspaceForSession: sessionId => workspaceForSession(workspaceRegistry, sessionId),
        readGrowthMemoryRequest: readAuthorizedGrowthRequest,
        validateRetainedTurn: async ({ key }) => {
            const [sessionId, seq, time] = JSON.parse(key);
            try {
                const observed = await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 });
                return observed.session.id === sessionId && observed.session.origin !== 'subagent'
                    && observed.target.type === 'turn/end' && observed.target.seq === seq && observed.target.time === time
                    && observed.target.data.reason.kind !== 'interrupted' && observed.target.data.reason.kind !== 'forked'
                    && seq >= observed.inheritedEventCount;
            }
            catch {
                return false;
            }
        },
        warningSink: warning => {
            // Structured diagnostics contain no memory content, identifiers, paths or
            // matched credential text. A failed memory operation never fails a model call.
            console.warn('memory: operation unavailable', warning);
        },
    });
    const captureRunner = createGrowthCaptureRunner({
        owner: () => sessionPersistence && currentConfig().enabled ? service.growthCaptureOwner() : undefined,
        isActive: (owner, revision) => service.isGrowthCaptureGrantCurrent(owner, revision),
        hasAccess: (owner, job) => service.hasGrowthMemorySourceAccess(owner, job.source),
        queue: owner => service.store.growthCaptureQueue(owner, Date.now()),
        async verify(job, isCurrent) {
            const persistence = sessionPersistence;
            const owner = service.growthCaptureOwner();
            if (!persistence || owner === undefined || !isCurrent())
                return 'retry';
            return verifyDurableGrowthCapture(persistence, job, async () => {
                return persistence === sessionPersistence && isCurrent()
                    && await service.store.isGrowthCaptureCurrent(owner, job, job.revision, Date.now())
                    && persistence === sessionPersistence && isCurrent();
            }, async (id) => {
                const session = ctx.sessions.get(id);
                return session === undefined || await ctx.sessions.flush(session);
            });
        },
        settle: (owner, job, disposition) => service.store.settleGrowthCapture(owner, job, job.revision, Date.now(), disposition),
    });
    ctx.provide('memorySync', {
        exportMemory: selection => service.exportMemory(selection),
        importMemory: (selection, payload) => service.importMemory(selection, payload),
    });
    ctx.effect(() => {
        let mounted = true;
        const reportAvailable = () => mounted && currentConfig().enabled;
        const readGrowthReport = async (principalId, window) => {
            if (!reportAvailable())
                return undefined;
            const snapshot = await service.readGrowthReport(principalId, window);
            if (snapshot === undefined)
                return undefined;
            const isCurrent = () => reportAvailable() && snapshot.isCurrent();
            return isCurrent() ? { report: snapshot.report, isCurrent } : undefined;
        };
        const dispose = ctx.provide(GROWTH_REPORT_MEMORY_SERVICE, readGrowthReport);
        void Promise.resolve().then(() => ctx.userScope.ready?.()).then(async () => {
            if (!mounted)
                return;
            await service.preloadGrowthObservationGrant();
            if (mounted)
                captureRunner.wake();
        }).catch(() => { });
        return () => {
            mounted = false;
            captureRunner.dispose();
            dispose?.();
            passiveRevision++;
            sessionScopes.clear();
            sessionsById.clear();
            return service.store.close();
        };
    }, 'memory: owner databases');
    ctx.inject(['localSearch'], child => {
        searchBridge = child.get('localSearch', false);
        const stop = searchBridge?.registerMemorySource(scope => service.memoryIndexSource(scope));
        return () => { stop?.(); searchBridge = undefined; };
    });
    ctx.inject(['workspaceRegistry'], workspaceCtx => {
        workspaceRegistry = workspaceCtx.workspaceRegistry;
        captureRunner.wake();
        return () => { workspaceRegistry = undefined; };
    });
    ctx.inject(['sessionPersistence'], persistenceCtx => {
        const persistence = persistenceCtx.sessionPersistence;
        sessionPersistence = persistence;
        captureRunner.wake();
        return () => { if (sessionPersistence === persistence)
            sessionPersistence = undefined; };
    });
    ctx.on('loader/volatile-update', () => {
        if (currentConfig().enabled)
            captureRunner.wake();
        if (passiveSuggestionsEnabled())
            return;
        passiveRevision++;
        for (const entry of sessionsById.values())
            delete entry.passiveTurn;
    });
    const contextForSession = (session) => {
        const entry = sessionsById.get(String(session.id));
        if (entry?.session !== session)
            return undefined;
        const liveScope = service.currentScope();
        if (liveScope === undefined || liveScope.principalId !== entry.scope.principalId
            || liveScope.source !== entry.scope.source || liveScope.deviceId !== entry.scope.deviceId)
            return undefined;
        return service.contextFor(entry.scope, { sessionId: String(session.id) });
    };
    const observeGrowthTurn = createGrowthTurnObserver({
        hasActiveGrant: () => currentConfig().enabled && service.hasActiveGrowthObservationGrant(),
        contextFor: contextForSession,
        getGrant: context => service.getGrowthObservationGrant(context),
        verifyGrant: (context, revision) => service.verifyGrowthObservationGrant(context, revision),
        flush: session => ctx.sessions.flush(session),
        readEvent: request => ctx.sessionQuery.readEvent(request),
        record: (context, evidence, revision, isCurrent) => service.recordGrowthObservation(context, evidence, revision, isCurrent),
        durable: () => sessionPersistence === undefined ? undefined : {
            admit: (context, reference, revision, isCurrent) => service.admitGrowthCapture(context, reference, revision, isCurrent),
            wake: () => captureRunner.wake(),
        },
    });
    ctx.effect(() => {
        const controller = new AbortController();
        const reviewWhenIdle = createIdleGrowthMemoryReview({
            signal: controller.signal,
            read: readAuthorizedGrowthRequest,
            async next() {
                const owner = service.desktopScope()?.principalId;
                if (owner === undefined || !currentConfig().enabled || !service.hasActiveGrowthObservationGrant())
                    return undefined;
                const work = await service.store.nextGrowthMemoryReviewWork(owner, Date.now());
                return work === undefined ? undefined : { ...work, owner };
            },
            verify: work => currentConfig().enabled && service.desktopScope()?.principalId === work.owner
                && service.store.isGrowthMemoryReviewWorkCurrent(work.owner, work, Date.now()),
            hasSourceAccess: work => service.hasGrowthMemorySourceAccess(work.owner, work.source),
            finish: async (work, decision) => !controller.signal.aborted && currentConfig().enabled
                && service.desktopScope()?.principalId === work.owner
                && service.store.finishGrowthMemoryReviewWork(work.owner, work, decision, Date.now()),
        });
        const dispose = ctx.provide(GROWTH_MEMORY_REVIEW_IDLE_SERVICE, reviewWhenIdle);
        return () => {
            controller.abort();
            dispose?.();
        };
    }, 'memory: authorized idle growth review');
    // Existing sessions can be resumed during an open turn. The official
    // query engine supplies history only when we did not see its turn/start.
    const historicalQuery = async (session) => {
        try {
            const snapshot = await ctx.sessionQuery.readSession(session.id);
            return extractCurrentUserQuery({ header: snapshot.session, events: snapshot.events });
        }
        catch {
            return '';
        }
    };
    const rememberSession = (key, session) => {
        const sessionId = String(session.id);
        let scope;
        try {
            scope = userScope.currentScope() ?? service.desktopScope();
        }
        catch {
            return;
        }
        if (scope === undefined)
            return;
        const entry = { session, scope: copyScope(scope) };
        sessionsById.set(sessionId, entry);
        if (key !== undefined)
            sessionScopes.set(key, entry);
    };
    ctx.on('session/created', function (session) {
        rememberSession(carrierKeyOf(this), session);
    });
    ctx.on('session/disposed', function (session) {
        const sessionId = String(session.id);
        const entry = sessionsById.get(sessionId);
        if (entry?.session === session)
            sessionsById.delete(sessionId);
        const key = carrierKeyOf(this);
        if (key !== undefined && sessionScopes.get(key)?.session === session)
            sessionScopes.delete(key);
    });
    const NON_SKILL_PATH_TOKENS = new Set([
        'tmp', 'api', 'docs', 'src', 'lib', 'bin', 'etc', 'usr', 'var', 'opt', 'home', 'app',
        'dist', 'test', 'tests', 'packages', 'node_modules', 'build', 'public', 'assets', 'config',
        'scripts', 'logs', 'data', 'dev', 'null', 'root', 'users', 'windows', 'program',
    ]);
    const isKnownOrPlausibleSkill = (candidate) => {
        if (NON_SKILL_PATH_TOKENS.has(candidate))
            return false;
        try {
            const skillsSvc = ctx.get('skills', false);
            if (typeof skillsSvc?.get === 'function') {
                const found = skillsSvc.get(candidate);
                if (found !== undefined && found !== null)
                    return true;
            }
            if (typeof skillsSvc?.list === 'function') {
                const listed = skillsSvc.list();
                if (Array.isArray(listed) && listed.length > 0) {
                    return listed.some(item => typeof item?.name === 'string' && item.name.toLowerCase() === candidate);
                }
            }
        }
        catch { }
        // Fallback when skill catalog service is unavailable in minimal test hosts:
        // require hyphenated/underscored skill names or explicit dsh-* convention.
        return candidate.includes('-') || candidate.includes('_');
    };
    const recordSkillsFromText = (sessionId, turnNo, text) => {
        if (turnNo === undefined || !text)
            return;
        const skillMatches = text.matchAll(/(?:^|\s)\/([a-z0-9][a-z0-9_-]{1,63})(?=\s|$|[，。,.!?！？])/giu);
        for (const match of skillMatches) {
            const skill = match[1]?.toLowerCase();
            if (!skill || !isKnownOrPlausibleSkill(skill))
                continue;
            const rec = upsertTurnEvidence(sessionId, turnNo);
            if (!rec.skills.includes(skill)) {
                rec.skills.push(skill);
                rec.recordedAt = Date.now();
                schedulePersistTurnEvidence();
            }
        }
    };
    ctx.on('tools/post-execute', async (exec, result, next) => {
        const decision = await next();
        const toolName = exec.name.toLowerCase();
        const failed = result?.isError === true
            || result?.error !== undefined;
        if (!failed && toolName.includes('skill') && exec.agent?.session?.id) {
            const sessionId = String(exec.agent.session.id);
            const entry = sessionsById.get(sessionId);
            const turnNo = entry?.currentTurn ?? entry?.pendingTurn;
            const args = exec.arguments;
            const rawName = typeof args?.name === 'string' ? args.name
                : typeof args?.skill === 'string' ? args.skill
                    : typeof args?.skillName === 'string' ? args.skillName : undefined;
            if (turnNo !== undefined && rawName && /^[a-z0-9][a-z0-9_-]{1,63}$/iu.test(rawName.trim())) {
                const clean = rawName.trim().toLowerCase();
                const rec = upsertTurnEvidence(sessionId, turnNo);
                if (!rec.skills.includes(clean)) {
                    rec.skills.push(clean);
                    rec.recordedAt = Date.now();
                    schedulePersistTurnEvidence();
                }
            }
        }
        return decision;
    });
    ctx.on('session/event', function (session, event) {
        const entry = sessionsById.get(String(session.id));
        if (entry?.session !== session)
            return;
        observeGrowthTurn(session, event);
        if (event.type === 'turn/start') {
            entry.currentTurn = event.data?.turn ?? entry.pendingTurn;
            entry.liveQuery = '';
            delete entry.historicalQuery;
            if (session.header.origin !== 'subagent' && passiveSuggestionsEnabled()) {
                entry.passiveTurn = { revision: passiveRevision, remaining: MAX_MEMORY_QUERY_LENGTH };
            }
            else
                delete entry.passiveTurn;
        }
        if (event.type === 'user/message' && session.header.origin !== 'subagent'
            && entry.liveQuery !== undefined && entry.liveQuery.length < MAX_MEMORY_QUERY_LENGTH) {
            const input = extractDirectUserText(event.data).trimEnd();
            if (input) {
                entry.liveQuery = [entry.liveQuery, input.trimStart()].filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH);
                const passive = entry.passiveTurn;
                if (passive)
                    observeMemoryPreference(passive, input);
                recordSkillsFromText(String(session.id), entry.currentTurn ?? entry.pendingTurn, input);
            }
        }
        if (event.type !== 'turn/end')
            return;
        delete entry.pendingQuery;
        delete entry.pendingTurn;
        delete entry.currentTurn;
        const passive = entry.passiveTurn;
        delete entry.passiveTurn;
        if (!passiveSuggestionsEnabled() || session.header.origin === 'subagent')
            return;
        if (event.data.reason.kind === 'interrupted' || event.data.reason.kind === 'forked')
            return;
        const memoryContext = contextForSession(session);
        if (memoryContext === undefined)
            return;
        const revision = passiveRevision;
        const activeContext = () => {
            if (revision !== passiveRevision || !passiveSuggestionsEnabled())
                return undefined;
            if (sessionsById.get(String(session.id)) !== entry)
                return undefined;
            const active = contextForSession(session);
            return active?.workspaceId === memoryContext.workspaceId ? active : undefined;
        };
        const suggest = (content) => {
            if (!content)
                return;
            const active = activeContext();
            if (active === undefined)
                return;
            void service.suggestFromTurn(active, content, { seq: event.seq, time: event.time }, () => activeContext() !== undefined, () => ctx.sessions.flush(session)).catch(() => { });
        };
        if (entry.liveQuery !== undefined) {
            if (passive?.revision === revision)
                suggest(passive.candidate);
        }
        else {
            void ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' }).then(observation => {
                try {
                    if (activeContext() === undefined || observation.header.id !== session.id || event.seq < observation.inheritedEventCount)
                        return;
                    const events = observation.events;
                    const end = events[event.seq];
                    if (end?.type !== 'turn/end' || end.seq !== event.seq || end.time !== event.time || end.data.turn !== event.data.turn)
                        return;
                    suggest(proposeTurnMemory({ header: observation.header, events }, true, event.seq));
                }
                finally {
                    observation[Symbol.dispose]();
                }
            }).catch(() => { });
        }
    });
    ctx.on('agent/created', async ({ agent }) => {
        const entry = sessionsById.get(String(agent.session.id));
        if (!entry || !currentConfig().enabled)
            return;
        const context = service.contextFor(entry.scope, { sessionId: String(entry.session.id) });
        if (context) {
            const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session);
            if (entry.liveQuery === undefined)
                entry.historicalQuery = query;
            await service.preloadRecall(context, entry.pendingQuery ?? entry.liveQuery ?? query);
        }
    });
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const entry = sessionsById.get(String(agent.session.id));
        if (entry === undefined)
            return;
        if (entry.pendingTurn !== turn)
            entry.pendingQuery = '';
        entry.pendingTurn = turn;
        // rc.3 assembles before pre-step admission and user/message commit.
        // Keep only claimed direct-user text; never change the durable log.
        const claimed = extractPendingUserQuery(agent.session.header, [message]);
        entry.pendingQuery = [entry.pendingQuery, claimed]
            .filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH);
        if (claimed)
            recordSkillsFromText(String(agent.session.id), turn, claimed);
    });
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
        const entry = context.scope === undefined ? undefined : sessionScopes.get(context.scope);
        if (entry !== undefined && currentConfig().enabled) {
            const memoryContext = contextForSession(entry.session);
            if (memoryContext !== undefined) {
                const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session);
                if (entry.pendingQuery === undefined && entry.liveQuery === undefined)
                    entry.historicalQuery = query;
                await service.preloadRecall(memoryContext, entry.pendingQuery ?? entry.liveQuery ?? query);
            }
        }
        const value = resolvedMemoryVariable(context.scope);
        // Populate our mutable registry presentation before downstream editors
        // capture it. Their subsequent filtering/replacement remains authoritative.
        for (const section of assembly.sections) {
            if (section.name === 'dsh:memory')
                section.text = value === '' ? '' : MEMORY_PROMPT_SECTION_TEMPLATE;
        }
        assembly.variables.dsh_memory = value;
        return next();
    }, { prepend: true });
    // Sessions already live when the plugin is mounted are registered for
    // ownership. Prompt injection still requires an actual scoped carrier key.
    for (const session of ctx.sessions.list())
        rememberSession(undefined, session);
    ctx.effect(() => {
        const disposeSection = ctx.systemPrompt.section({
            name: 'dsh:memory',
            order: 40,
            text: context => resolvedMemory(context.scope),
        });
        const disposeVariable = ctx.systemPrompt.variable('dsh_memory', context => resolvedMemoryVariable(context.scope));
        return () => {
            disposeVariable();
            disposeSection();
        };
    }, 'memory: system prompt contribution');
    ctx.effect(() => ctx.tools.register(createMemoryTool(service, {
        enabled: () => currentConfig().enabled,
        contextForSession,
        queryForSession: session => {
            const entry = sessionsById.get(String(session.id));
            return entry?.pendingQuery ?? entry?.liveQuery ?? historicalQuery(session);
        },
    })), 'memory: model tool');
    ctx.inject(['webServer'], webCtx => {
        const routes = makeMemoryRoutes({
            service,
            enabled: () => currentConfig().enabled,
            getTurnEvidence: sessionId => {
                const byTurn = turnEvidenceBySession.get(sessionId);
                if (!byTurn)
                    return {};
                const result = {};
                for (const [turn, record] of byTurn) {
                    if (record.memories.length > 0 || record.skills.length > 0)
                        result[String(turn)] = record;
                }
                return result;
            },
            suggestTurn: async (context) => {
                if (!context.sessionId)
                    return false;
                const snapshot = await ctx.sessionQuery.readSession(context.sessionId);
                const content = proposeTurnMemory({ header: snapshot.session, events: snapshot.events }, false);
                if (!content)
                    return false;
                service.suggest(context, { scope: 'session', sessionId: context.sessionId, content });
                return true;
            },
        });
        const disposers = routes.map(route => webCtx.webServer.register(route));
        return () => { for (const dispose of disposers)
            dispose(); };
    });
    function resolvedMemory(scope) {
        const value = resolvedMemoryVariable(scope);
        return value === '' ? '' : MEMORY_PROMPT_SECTION_TEMPLATE;
    }
    function resolvedMemoryVariable(scope) {
        try {
            if (scope === undefined)
                return '';
            const entry = sessionScopes.get(scope);
            if (entry === undefined)
                return '';
            const memoryContext = contextForSession(entry.session);
            if (memoryContext === undefined)
                return '';
            const enabled = currentConfig().enabled;
            let rendered = service.prepareRecall(memoryContext, entry.pendingQuery ?? entry.liveQuery ?? entry.historicalQuery ?? '', enabled);
            if (enabled && rendered !== '') {
                try {
                    const budgetSvc = ctx.get('contextBudget', false);
                    const level = budgetSvc?.pressureForSession?.(String(entry.session.id))?.level;
                    const maxChars = level === 'critical' ? 450 : level === 'elevated' ? 900 : undefined;
                    if (maxChars !== undefined && rendered.length > maxChars) {
                        rendered = `${rendered.slice(0, maxChars).trimEnd()}\n…`;
                    }
                }
                catch { }
            }
            const turnNo = entry.pendingTurn ?? entry.currentTurn;
            if (enabled && rendered !== '' && turnNo !== undefined) {
                try {
                    const items = service.latestRecallEvidence(memoryContext);
                    if (items.length > 0) {
                        const rec = upsertTurnEvidence(String(entry.session.id), turnNo);
                        rec.memories = [...items];
                        rec.recordedAt = Date.now();
                        schedulePersistTurnEvidence();
                    }
                }
                catch {
                    // Recording verifiable reuse evidence never interrupts prompt preparation.
                }
            }
            return rendered;
        }
        catch {
            return '';
        }
    }
}
