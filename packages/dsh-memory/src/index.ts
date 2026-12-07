import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import { carrierKeyOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { Session, SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type { AccessScope, UserScopeService } from '@ningbainb/dsh-user-scope'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_MEMORY_CONFIG,
  normalizeMemoryConfig,
  type MemoryConfig,
} from './core/config.ts'
import {
  MemoryService,
  type MemorySearchBridge,
  type MemoryRequestContext,
} from './core/service.ts'
import {
  MEMORY_PROMPT_SECTION_TEMPLATE,
} from './core/rank.ts'
import { extractCurrentUserQuery, extractDirectUserText, extractPendingUserQuery, observeMemoryPreference, proposeTurnMemory, type PassiveMemoryObservation } from './core/query.ts'
import { MAX_MEMORY_QUERY_LENGTH } from './core/schema.ts'
import { createMemoryTool } from './tools.ts'
import { makeMemoryRoutes } from './routes.ts'
import { MemoryStore } from './store.ts'
import type { MemorySyncService } from './core/memory-sync.ts'
import { createGrowthTurnObserver } from './host/turn-growth-observer.ts'
import { createGrowthCaptureRunner } from './host/growth-capture-runner.ts'
import { verifyDurableGrowthCapture, type GrowthCapturePersistence } from './host/turn-growth-durable-source.ts'
import { createIdleGrowthMemoryReview, readGrowthMemoryRequest, type ReadGrowthMemoryRequest } from './host/growth-memory-review.ts'
import { GROWTH_MEMORY_REVIEW_IDLE_SERVICE } from './core/growth-memory-idle.ts'
import { GROWTH_REPORT_MEMORY_SERVICE, type GrowthReportMemorySource } from './core/growth-report.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    memorySync: MemorySyncService
    dshMemoryGrowthReport?: GrowthReportMemorySource
  }
}

export const name = 'memory'
export const inject = ['systemPrompt', 'sessions', 'sessionQuery', 'userScope', 'tools']

export * from './core/config.ts'
export * from './core/schema.ts'
export * from './core/rank.ts'
export { MAX_MEMORY_L0_INJECTION_LENGTH, MAX_MEMORY_L0_SUMMARY_LENGTH, MAX_MEMORY_L1_SUMMARY_LENGTH, type MemoryRecallSummary } from './core/recall.ts'
export * from './core/query.ts'
export * from './core/service.ts'
export { MemoryStore, MemoryStoreError } from './store.ts'
export { makeMemoryRoutes, MEMORY_API_PREFIX } from './routes.ts'
export { createMemoryTool } from './tools.ts'
export type { MemorySyncSelection, MemorySyncTarget, MemorySyncRecord, MemorySyncPayload, MemorySyncImportResult, MemorySyncService } from './core/memory-sync.ts'
export type { MemoryTurnSource } from './core/turn-queue.ts'

export const Config: z<MemoryConfig> = z.object({
  version: z.number().step(1).default(1).volatile(),
  enabled: z.boolean().default(DEFAULT_MEMORY_CONFIG.enabled).volatile(),
  suggestAfterTurns: z.boolean().default(DEFAULT_MEMORY_CONFIG.suggestAfterTurns ?? false).volatile(),
}) as unknown as z<MemoryConfig>

interface WorkspaceViewLike {
  id: string
  sessionIds: readonly string[]
}

interface WorkspaceRegistryLike {
  list(): readonly WorkspaceViewLike[]
}

type HostUserScope = Pick<UserScopeService, 'availabilityState' | 'localPrincipal' | 'currentScope' | 'snapshot' | 'canAccess'>

export interface MemorySessionLifecycle {
  session: Session
  event: SessionEvent
  readEvent: Context['sessionQuery']['readEvent']
}

interface SessionEntry {
  session: Session
  scope: AccessScope
  liveQuery?: string
  passiveTurn?: PassiveMemoryObservation & { revision: number }
  historicalQuery?: string
  pendingQuery?: string
  pendingTurn?: number
}

function workspaceForSession(registry: WorkspaceRegistryLike | undefined, sessionId: string): string | undefined {
  try {
    return registry?.list().find(workspace => workspace.sessionIds.some(candidate => String(candidate) === sessionId))?.id
  } catch {
    return undefined
  }
}

function copyScope(scope: AccessScope): AccessScope {
  return { ...scope }
}

/** Register owner-safe memory prompt, tool, settings and local routes. */
export function apply(ctx: Context, initialConfig: MemoryConfig = { ...DEFAULT_MEMORY_CONFIG }): void {
  const source = (): MemoryConfig => normalizeMemoryConfig(Object.fromEntries(
    Object.entries(initialConfig).map(([key, field]) => [key,
      typeof field === 'object' && field !== null && 'get' in field && typeof field.get === 'function'
        ? field.get() : field]),
  ))
  let workspaceRegistry: WorkspaceRegistryLike | undefined
  let sessionPersistence: GrowthCapturePersistence | undefined
  const userScope = ctx.userScope as unknown as HostUserScope
  let searchBridge: MemorySearchBridge | undefined
  const sessionScopes = new Map<ScopeKey, SessionEntry>()
  const sessionsById = new Map<string, SessionEntry>()

  const currentConfig = (): MemoryConfig => {
    try { return normalizeMemoryConfig(source()) } catch { return { version: 1, enabled: false } }
  }
  const passiveSuggestionsEnabled = (): boolean => {
    const config = currentConfig()
    return config.enabled && config.suggestAfterTurns === true
  }
  let passiveRevision = 0

  const readAuthorizedGrowthRequest: ReadGrowthMemoryRequest = (source, isAllowed, signal) => {
    const persistence = sessionPersistence
    return readGrowthMemoryRequest(source, {
      persistence,
      isAllowed: async () => persistence === sessionPersistence && await isAllowed() && persistence === sessionPersistence,
      readEvent: (request, requestSignal) => ctx.sessionQuery.readEvent(request, requestSignal),
      signal,
    })
  }
  const service = new MemoryService({
    store: new MemoryStore({ storage: 'sqlite' }),
    userScope,
    search: () => searchBridge,
    resolveWorkspaceForSession: sessionId => workspaceForSession(workspaceRegistry, sessionId),
    readGrowthMemoryRequest: readAuthorizedGrowthRequest,
    validateRetainedTurn: async ({ key }) => {
      const [sessionId, seq, time] = JSON.parse(key) as [SessionId, SessionSeq, number]
      try {
        const observed = await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 })
        return observed.session.id === sessionId && observed.session.origin !== 'subagent'
          && observed.target.type === 'turn/end' && observed.target.seq === seq && observed.target.time === time
          && observed.target.data.reason.kind !== 'interrupted' && observed.target.data.reason.kind !== 'forked'
          && seq >= observed.inheritedEventCount
      } catch { return false }
    },
    warningSink: warning => {
      // Structured diagnostics contain no memory content, identifiers, paths or
      // matched credential text. A failed memory operation never fails a model call.
      console.warn('memory: operation unavailable', warning)
    },
  })
  const captureRunner = createGrowthCaptureRunner({
    owner: () => sessionPersistence && currentConfig().enabled ? service.growthCaptureOwner() : undefined,
    isActive: (owner, revision) => service.isGrowthCaptureGrantCurrent(owner, revision),
    hasAccess: (owner, job) => service.hasGrowthMemorySourceAccess(owner, job.source),
    queue: owner => service.store.growthCaptureQueue(owner, Date.now()),
    async verify(job, isCurrent) {
      const persistence = sessionPersistence
      const owner = service.growthCaptureOwner()
      if (!persistence || owner === undefined || !isCurrent()) return 'retry'
      return verifyDurableGrowthCapture(persistence, job, async () => {
        return persistence === sessionPersistence && isCurrent()
          && await service.store.isGrowthCaptureCurrent(owner, job, job.revision, Date.now())
          && persistence === sessionPersistence && isCurrent()
      }, async id => {
        const session = ctx.sessions.get(id)
        return session === undefined || await ctx.sessions.flush(session)
      })
    },
    settle: (owner, job, disposition) => service.store.settleGrowthCapture(owner, job, job.revision, Date.now(), disposition),
  })
  ctx.provide('memorySync', {
    exportMemory: selection => service.exportMemory(selection),
    importMemory: (selection, payload) => service.importMemory(selection, payload),
  })
  ctx.effect(() => {
    let mounted = true
    const reportAvailable = () => mounted && currentConfig().enabled
    const readGrowthReport: GrowthReportMemorySource = async (principalId, window) => {
      if (!reportAvailable()) return undefined
      const snapshot = await service.readGrowthReport(principalId, window)
      if (snapshot === undefined) return undefined
      const isCurrent = () => reportAvailable() && snapshot.isCurrent()
      return isCurrent() ? { report: snapshot.report, isCurrent } : undefined
    }
    const dispose = ctx.provide(GROWTH_REPORT_MEMORY_SERVICE, readGrowthReport)
    void Promise.resolve().then(() => ctx.userScope.ready?.()).then(async () => {
      if (!mounted) return
      await service.preloadGrowthObservationGrant()
      if (mounted) captureRunner.wake()
    }).catch(() => {})
    return () => {
      mounted = false
      captureRunner.dispose()
      dispose?.()
      passiveRevision++
      sessionScopes.clear()
      sessionsById.clear()
      return service.store.close()
    }
  }, 'memory: owner databases')

  ctx.inject(['localSearch'] as never, child => {
    searchBridge = child.get('localSearch' as never, false) as MemorySearchBridge | undefined
    const stop = searchBridge?.registerMemorySource(scope => service.memoryIndexSource(scope))
    return () => { stop?.(); searchBridge = undefined }
  })

  ctx.inject(['workspaceRegistry'], workspaceCtx => {
    workspaceRegistry = workspaceCtx.workspaceRegistry as unknown as WorkspaceRegistry
    captureRunner.wake()
    return () => { workspaceRegistry = undefined }
  })

  ctx.inject(['sessionPersistence'], persistenceCtx => {
    const persistence = persistenceCtx.sessionPersistence
    sessionPersistence = persistence
    captureRunner.wake()
    return () => { if (sessionPersistence === persistence) sessionPersistence = undefined }
  })
  ctx.on('loader/volatile-update', () => {
    if (currentConfig().enabled) captureRunner.wake()
    if (passiveSuggestionsEnabled()) return
    passiveRevision++
    for (const entry of sessionsById.values()) delete entry.passiveTurn
  })

  const contextForSession = (session: Session): MemoryRequestContext | undefined => {
    const entry = sessionsById.get(String(session.id))
    if (entry?.session !== session) return undefined
    const liveScope = service.currentScope()
    if (liveScope === undefined || liveScope.principalId !== entry.scope.principalId
      || liveScope.source !== entry.scope.source || liveScope.deviceId !== entry.scope.deviceId) return undefined
    return service.contextFor(entry.scope, { sessionId: String(session.id) })
  }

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
  })

  ctx.effect(() => {
    const controller = new AbortController()
    const reviewWhenIdle = createIdleGrowthMemoryReview({
      signal: controller.signal,
      read: readAuthorizedGrowthRequest,
      async next() {
        const owner = service.desktopScope()?.principalId
        if (owner === undefined || !currentConfig().enabled || !service.hasActiveGrowthObservationGrant()) return undefined
        const work = await service.store.nextGrowthMemoryReviewWork(owner, Date.now())
        return work === undefined ? undefined : { ...work, owner }
      },
      verify: work => currentConfig().enabled && service.desktopScope()?.principalId === work.owner
        && service.store.isGrowthMemoryReviewWorkCurrent(work.owner, work, Date.now()),
      hasSourceAccess: work => service.hasGrowthMemorySourceAccess(work.owner, work.source),
      finish: async (work, decision) => !controller.signal.aborted && currentConfig().enabled
        && service.desktopScope()?.principalId === work.owner
        && service.store.finishGrowthMemoryReviewWork(work.owner, work, decision, Date.now()),
    })
    const dispose = ctx.provide(GROWTH_MEMORY_REVIEW_IDLE_SERVICE, reviewWhenIdle)
    return () => {
      controller.abort()
      dispose?.()
    }
  }, 'memory: authorized idle growth review')

  // Existing sessions can be resumed during an open turn. The official
  // query engine supplies history only when we did not see its turn/start.
  const historicalQuery = async (session: Session): Promise<string> => {
    try {
      const snapshot = await ctx.sessionQuery.readSession(session.id)
      return extractCurrentUserQuery({ header: snapshot.session, events: snapshot.events })
    } catch { return '' }
  }

  const rememberSession = (key: ScopeKey | undefined, session: Session): void => {
    const sessionId = String(session.id)
    let scope: AccessScope | undefined
    try { scope = userScope.currentScope() ?? service.desktopScope() } catch { return }
    if (scope === undefined) return
    const entry: SessionEntry = { session, scope: copyScope(scope) }
    sessionsById.set(sessionId, entry)
    if (key !== undefined) sessionScopes.set(key, entry)
  }

  ctx.on('session/created', function (this: unknown, session: Session) {
    rememberSession(carrierKeyOf(this), session)
  })
  ctx.on('session/disposed', function (this: unknown, session: Session) {
    const sessionId = String(session.id)
    const entry = sessionsById.get(sessionId)
    if (entry?.session === session) sessionsById.delete(sessionId)
    const key = carrierKeyOf(this)
    if (key !== undefined && sessionScopes.get(key)?.session === session) sessionScopes.delete(key)
  })
  ctx.on('session/event', function (this: unknown, session: Session, event) {
    const entry = sessionsById.get(String(session.id))
    if (entry?.session !== session) return
    observeGrowthTurn(session, event)
    if (event.type === 'turn/start') {
      entry.liveQuery = ''
      delete entry.historicalQuery
      if (session.header.origin !== 'subagent' && passiveSuggestionsEnabled()) {
        entry.passiveTurn = { revision: passiveRevision, remaining: MAX_MEMORY_QUERY_LENGTH }
      }
      else delete entry.passiveTurn
    }
    if (event.type === 'user/message' && session.header.origin !== 'subagent'
      && entry.liveQuery !== undefined && entry.liveQuery.length < MAX_MEMORY_QUERY_LENGTH) {
      const input = extractDirectUserText(event.data).trimEnd()
      if (input) {
        entry.liveQuery = [entry.liveQuery, input.trimStart()].filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
        const passive = entry.passiveTurn
        if (passive) observeMemoryPreference(passive, input)
      }
    }
    if (event.type !== 'turn/end') return
    delete entry.pendingQuery
    delete entry.pendingTurn
    const passive = entry.passiveTurn
    delete entry.passiveTurn
    if (!passiveSuggestionsEnabled() || session.header.origin === 'subagent') return
    if (event.data.reason.kind === 'interrupted' || event.data.reason.kind === 'forked') return
    const memoryContext = contextForSession(session)
    if (memoryContext === undefined) return
    const revision = passiveRevision
    const activeContext = (): MemoryRequestContext | undefined => {
      if (revision !== passiveRevision || !passiveSuggestionsEnabled()) return undefined
      if (sessionsById.get(String(session.id)) !== entry) return undefined
      const active = contextForSession(session)
      return active?.workspaceId === memoryContext.workspaceId ? active : undefined
    }
    const suggest = (content: string | undefined) => {
      if (!content) return
      const active = activeContext()
      if (active === undefined) return
      void service.suggestFromTurn(active, content, { seq: event.seq, time: event.time },
        () => activeContext() !== undefined, () => ctx.sessions.flush(session)).catch(() => {})
    }
    if (entry.liveQuery !== undefined) {
      if (passive?.revision === revision) suggest(passive.candidate)
    } else {
      void ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' }).then(observation => {
        try {
          if (activeContext() === undefined || observation.header.id !== session.id || event.seq < observation.inheritedEventCount) return
          const events = observation.events
          const end = events[event.seq]
          if (end?.type !== 'turn/end' || end.seq !== event.seq || end.time !== event.time || end.data.turn !== event.data.turn) return
          suggest(proposeTurnMemory({ header: observation.header, events }, true, event.seq))
        } finally {
          observation[Symbol.dispose]()
        }
      }).catch(() => {})
    }
  })
  ctx.on('agent/created', async ({ agent }) => {
    const entry = sessionsById.get(String(agent.session.id))
    if (!entry || !currentConfig().enabled) return
    const context = service.contextFor(entry.scope, { sessionId: String(entry.session.id) })
    if (context) {
      const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session)
      if (entry.liveQuery === undefined) entry.historicalQuery = query
      await service.preloadRecall(context, entry.pendingQuery ?? entry.liveQuery ?? query)
    }
  })

  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const entry = sessionsById.get(String(agent.session.id))
    if (entry === undefined) return
    if (entry.pendingTurn !== turn) entry.pendingQuery = ''
    entry.pendingTurn = turn
    // rc.3 assembles before pre-step admission and user/message commit.
    // Keep only claimed direct-user text; never change the durable log.
    entry.pendingQuery = [entry.pendingQuery, extractPendingUserQuery(agent.session.header, [message])]
      .filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
  })
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const entry = context.scope === undefined ? undefined : sessionScopes.get(context.scope)
    if (entry !== undefined && currentConfig().enabled) {
      const memoryContext = contextForSession(entry.session)
      if (memoryContext !== undefined) {
        const query = entry.pendingQuery ?? entry.liveQuery ?? await historicalQuery(entry.session)
        if (entry.pendingQuery === undefined && entry.liveQuery === undefined) entry.historicalQuery = query
        await service.preloadRecall(memoryContext, entry.pendingQuery ?? entry.liveQuery ?? query)
      }
    }
    const value = resolvedMemoryVariable(context.scope)
    // Populate our mutable registry presentation before downstream editors
    // capture it. Their subsequent filtering/replacement remains authoritative.
    for (const section of assembly.sections) {
      if (section.name === 'dsh:memory') section.text = value === '' ? '' : MEMORY_PROMPT_SECTION_TEMPLATE
    }
    assembly.variables.dsh_memory = value
    return next()
  }, { prepend: true })

  // Sessions already live when the plugin is mounted are registered for
  // ownership. Prompt injection still requires an actual scoped carrier key.
  for (const session of ctx.sessions.list()) rememberSession(undefined, session)

  ctx.effect(() => {
    const disposeSection = ctx.systemPrompt.section({
      name: 'dsh:memory',
      order: 40,
      text: context => resolvedMemory(context.scope),
    })
    const disposeVariable = ctx.systemPrompt.variable('dsh_memory', context => resolvedMemoryVariable(context.scope))
    return () => {
      disposeVariable()
      disposeSection()
    }
  }, 'memory: system prompt contribution')

  ctx.effect(() => ctx.tools.register(createMemoryTool(service, {
    enabled: () => currentConfig().enabled,
    contextForSession,
    queryForSession: session => {
      const entry = sessionsById.get(String(session.id))
      return entry?.pendingQuery ?? entry?.liveQuery ?? historicalQuery(session)
    },
  })), 'memory: model tool')

  ctx.inject(['webServer'], webCtx => {
    const routes = makeMemoryRoutes({
      service,
      enabled: () => currentConfig().enabled,
      suggestTurn: async context => {
        if (!context.sessionId) return false
        const snapshot = await ctx.sessionQuery.readSession(context.sessionId as unknown as Session['id'])
        const content = proposeTurnMemory({ header: snapshot.session, events: snapshot.events }, false)
        if (!content) return false
        service.suggest(context, { scope: 'session', sessionId: context.sessionId, content })
        return true
      },
    })
    const disposers = routes.map(route => webCtx.webServer.register(route))
    return () => { for (const dispose of disposers) dispose() }
  })

  function resolvedMemory(scope: ScopeKey | undefined): string {
    const value = resolvedMemoryVariable(scope)
    return value === '' ? '' : MEMORY_PROMPT_SECTION_TEMPLATE
  }

  function resolvedMemoryVariable(scope: ScopeKey | undefined): string {
    try {
      if (scope === undefined) return ''
      const entry = sessionScopes.get(scope)
      if (entry === undefined) return ''
      const memoryContext = contextForSession(entry.session)
      if (memoryContext === undefined) return ''
      return service.prepareRecall(memoryContext, entry.pendingQuery ?? entry.liveQuery ?? entry.historicalQuery ?? '', currentConfig().enabled)
    } catch {
      return ''
    }
  }
}
