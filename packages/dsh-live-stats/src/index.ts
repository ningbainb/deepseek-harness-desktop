import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { parseRequestTariff, type ModelRequestTariff, type RequestCostUsage } from './request-tariff.ts'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { resolveEstimatorConfig } from './estimator.ts'
import type { EstimatorConfig } from './estimator.ts'
import { createLiveTokenUsageProjectionDefinition, hasReportedTokens } from './projection.ts'
import type { LiveTokenUsageState } from './projection.ts'
import { resolvePricingConfig } from './pricing.ts'
import type { PriceMode } from './pricing.ts'
import { BalanceService } from './balance-service.ts'
import { LedgerStore } from './ledger-store.ts'
import type { RecordUsageOptions } from './ledger-store.ts'
import { makeLiveStatsRoutes } from './routes.ts'
import { DELEGATED_COST_SERVICE, type DelegatedCostSource } from './delegated-cost.ts'
import { fieldValue, type ConfigField } from './host/config-field.ts'

/** Services required by the host projection plugin. */
export const inject = ['sessionProjections']

/**
 * Settings namespace of the live-stats capability — the section the web
 * settings surface edits.
 */
export const LIVE_STATS_SETTINGS_NAMESPACE = 'live-stats'

/** Plugin configuration for provider-independent token estimation. */
export interface Config extends EstimatorConfig {
  /** Master switch for the plugin (browser half + host projection). */
  enabled?: boolean
  /** Whether the client should render the estimated cost line. */
  showCost?: boolean
  /** Which DeepSeek price period the cost line should use. */
  priceMode?: PriceMode
}

/** Runtime schema for {@link Config}. */
export const Config = z.object({
  charsPerToken: z.number().min(0.01).default(4).volatile(),
  blockOverhead: z.number().step(1).min(0).default(4).volatile(),
  roleOverhead: z.number().step(1).min(0).default(4).volatile(),
  enabled: z.boolean().default(true).volatile(),
  showCost: z.boolean().default(true).volatile(),
  priceMode: (z.string().pattern(/^(auto|peak|offpeak)$/).default('auto') as unknown as z<PriceMode>).volatile(),
})

type LiveConfig = { [K in keyof Config]?: ConfigField<NonNullable<Config[K]>> }

declare module '@deepseek-ai/cordis' {
  interface Context {
    communityCouncilUsage: {
      record(sample: RecordUsageOptions & { model: string; dedupeKey: string }): void
    }
  }
  interface Events {
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

/**
 * Register the replayable live-token projection and balance HTTP routes.
 */
export async function apply(
  ctx: Context,
  config: LiveConfig = {},
  deps?: { ledgerFilePath?: string },
): Promise<void> {
  const current = (): Config => ({
    charsPerToken: fieldValue(config.charsPerToken, 4),
    blockOverhead: fieldValue(config.blockOverhead, 4),
    roleOverhead: fieldValue(config.roleOverhead, 4),
    enabled: fieldValue(config.enabled, true),
    showCost: fieldValue(config.showCost, true),
    priceMode: fieldValue(config.priceMode, 'auto' as PriceMode),
  })
  let projection: ProjectionHandle<LiveTokenUsageState> | undefined
  let revision = 0
  let disposed = false
  let pending = Promise.resolve()
  let requestedConfig: string | undefined
  const ledgerStore = new LedgerStore(
    deps?.ledgerFilePath === undefined ? undefined : { filePath: deps.ledgerFilePath },
  )

  const rebuild = (): void => {
    const source = current()
    const signature = JSON.stringify(source)
    if (disposed || signature === requestedConfig) return
    requestedConfig = signature
    const requestedRevision = ++revision
    // Release the previous registration before acquiring the same key: the SDK
    // shares an existing unit until its final owner has finished disposal.
    pending = pending.then(async () => {
      const previous = projection
      await previous?.dispose()
      if (disposed || requestedRevision !== revision || source.enabled === false) return
      const spec = resolveEstimatorConfig({
        ...(source.charsPerToken === undefined ? {} : { charsPerToken: source.charsPerToken }),
        ...(source.blockOverhead === undefined ? {} : { blockOverhead: source.blockOverhead }),
        ...(source.roleOverhead === undefined ? {} : { roleOverhead: source.roleOverhead }),
      })
      const handle = await ctx.sessionProjections.register(createLiveTokenUsageProjectionDefinition(
        spec,
        resolvePricingConfig({ priceMode: source.priceMode }),
        source.showCost !== false,
      ))
      if (disposed || requestedRevision !== revision) await handle.dispose()
      else projection = handle
    }).catch(error => { ctx.logger.error(error) })
  }

  ctx.effect(() => () => {
    disposed = true
    ++revision
    // Also wait for a registration already in flight; it must release its
    // handle rather than publish it after the plugin has been unloaded.
    return pending.then(async () => {
      const previous = projection
      projection = undefined
      await previous?.dispose()
    })
  }, 'live-stats: projection lifecycle')

  ctx.effect(() => ctx.provide('communityCouncilUsage', {
    record(sample) {
      if (disposed || current().enabled === false) return
      const counts = [sample.inputTokens, sample.outputTokens, sample.cacheReadTokens ?? 0, sample.cacheWriteTokens ?? 0]
      if (counts.some(count => !Number.isSafeInteger(count) || count < 0)) return
      ledgerStore.recordUsage({ ...sample, countTurn: false, tokenSource: 'provider' })
    },
  }), 'live-stats: council model usage')

  // Persist every settled step into the ledger. The projection fold stays
  // pure (it replays on cold loads), so recording lives in this runtime
  // subscription; the durable `session:turn:step` dedupe key keeps replays
  // from double-counting. Observe Session events independently of registry
  // registration: onChanged disappears during an asynchronous config handoff.
  // The SDK explicitly retains handle reads after disposal, so keep the last
  // reader until its replacement is ready. Each settlement is read immediately,
  // rather than collapsing several steps into a later state's single `last`.
  ctx.effect(() => {
    // Snapshot prices on admission. A changed catalog or exchange rate must never reprice old work.
    type Session = Parameters<ProjectionHandle<LiveTokenUsageState>['stateOf']>[0]
    const estimates = new WeakMap<Session, { turn: number; key: string }>()
    type RequestRoute = { provider: string; model: string; tariff?: ModelRequestTariff }
    const requests = new WeakMap<Session, RequestRoute>()
    const reports = new WeakMap<Session, {
      provider?: string; model?: string; tariff?: ModelRequestTariff; usage?: RequestCostUsage; seq: number; time: number
    }>()
    function snapshotRequest(session: Session, route: RequestRoute | undefined = session.requestContext() ?? session.requestHeader()?.config) {
      requests.delete(session)
      if (!route) return
      const request: RequestRoute = { provider: route.provider, model: route.model }
      requests.set(session, request)
      try {
        const source = ctx.get('configuredModelRequestTariff', false) as
          ((provider: string, model: string) => unknown) | undefined
        const tariff = parseRequestTariff(source?.(route.provider, route.model))
        if (tariff?.provider === route.provider && tariff.model === route.model) request.tariff = tariff
      } catch { /* Optional pricing failures must not interrupt the conversation. */ }
    }
    return ctx.on('session/event', (session, event) => {
      if (disposed || !fieldValue(config.enabled, true)) return
      if (event.type === 'turn/end') {
        const previous = estimates.get(session)
        if (previous?.turn === event.data.turn) ledgerStore.finishEstimate(previous.key, event.data.reason.kind !== 'completed')
        estimates.delete(session)
        reports.delete(session)
        requests.delete(session)
        return
      }
      if (event.type === 'step/start') {
        const key = `${session.id}:${event.data.turn}:${event.data.step}`
        const previous = estimates.get(session)
        if (previous && previous.key !== key) ledgerStore.finishEstimate(previous.key, false)
        ledgerStore.finishEstimate(key, true)
        estimates.delete(session)
        reports.delete(session)
        snapshotRequest(session)
        return
      }
      if (event.type === 'request/header' || event.type === 'request/context') {
        snapshotRequest(session, event.type === 'request/header' ? event.data.header.config : event.data)
        return
      }
      if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
        // Several SDK attempts can share one logical step. Only earlier calls
        // with provider counts contribute separately, without extra turns.
        const prior = reports.get(session)
        if (prior?.usage) ledgerStore.recordUsage({
          inputTokens: prior.usage.inputTokens, outputTokens: prior.usage.outputTokens,
          cacheReadTokens: prior.usage.cacheReadTokens, cacheWriteTokens: prior.usage.cacheWriteTokens,
          reasoningTokens: prior.usage.reasoningTokens,
          provider: prior.provider, model: prior.model, tokenSource: 'provider',
          countTurn: false, timestamp: prior.time, tariff: prior.tariff, reportedUsage: prior.usage,
          dedupeKey: `${session.id}:${event.data.turn}:${event.data.step}:attempt:${prior.seq}`,
        })
        const request = requests.get(session)
        const route = event.type === 'assistant/message'
          ? event.data.message.source : request ?? session.requestContext() ?? session.requestHeader()?.config
        let usage = event.type === 'assistant/message' && hasReportedTokens(event.data.usage) ? event.data.usage : undefined
        // Token counters are individual chunks even in a compacted stream.
        for (let i = event.data.stream.length - 1; !usage && i >= 0; i--) {
          const record = event.data.stream[i]
          if (record.type === 'chunk' && record.chunk.type === 'usage' && hasReportedTokens(record.chunk.usage)) usage = record.chunk.usage
        }
        reports.set(session, {
          provider: route?.provider, model: route?.model, tariff: request?.tariff, usage, seq: event.seq, time: event.time,
        })
        if (event.type === 'assistant/attempt') snapshotRequest(session, request)
        return
      }
      if (event.type !== 'step/end') return
      const pending = reports.get(session)
      reports.delete(session)
      requests.delete(session)
      const last = projection?.stateOf(session).last
      if (!last || last.turn !== event.data.turn || last.step !== event.data.step) return
      const key = `${session.id}:${last.turn}:${last.step}`
      const route = pending ?? session.requestContext() ?? session.requestHeader()?.config
      const recorded = ledgerStore.recordUsage({
        provider: route?.provider, model: route?.model,
        timestamp: pending?.time ?? event.time,
        tariff: pending?.tariff, reportedUsage: pending?.usage,
        inputTokens: last.buckets.uncachedInputTokens,
        outputTokens: last.buckets.outputTokens,
        cacheReadTokens: last.buckets.cacheReadTokens,
        cacheWriteTokens: last.buckets.cacheWriteTokens,
        tokenSource: last.estimated ? 'estimated' : 'provider',
        ...(last.reasoningTokens === undefined ? {} : { reasoningTokens: last.reasoningTokens }),
        ...(last.peakTokensPerSecond === undefined ? {} : { peakTps: last.peakTokensPerSecond }),
        dedupeKey: key,
      })
      if (recorded && last.estimated) estimates.set(session, { turn: last.turn, key })
    })
  }, 'live-stats: ledger bridge')

  // When webServer is mounted, register balance and stats routes
  ctx.inject(['webServer'], (hostCtx) => {
    const balanceService = new BalanceService(undefined, hostCtx)
    const routes = makeLiveStatsRoutes({
      service: balanceService,
      ledger: ledgerStore,
      readDelegatedCost: () => {
        const read = hostCtx.get(DELEGATED_COST_SERVICE, false) as DelegatedCostSource | undefined
        return current().enabled ? read?.() : undefined
      },
    })
    hostCtx.effect(() => {
      const disposers = routes.map((route) => hostCtx.webServer.register(route))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'live-stats: routes')
  })

  ctx.on('loader/volatile-update', rebuild)
  rebuild()
  // Cordis must not report the plugin ready before the typed ledger reader is
  // available; a settled step immediately after startup must be recorded.
  await pending
}

export { BalanceService } from './balance-service.ts'
export { LedgerStore, PEAK_TPS_ALGORITHM_VERSION } from './ledger-store.ts'
export { makeLiveStatsRoutes, BALANCE_API_PATH, STATS_API_PATH } from './routes.ts'
export { createLiveTokenUsageProjectionDefinition } from './projection.ts'
export { resolveEstimatorConfig } from './estimator.ts'
export { estimateTokenCost, resolvePricePeriod, resolvePricingConfig } from './pricing.ts'
export type { EstimatorConfig, EstimatorSpec } from './estimator.ts'
export type { PriceMode, PricePeriod, PricingConfig, PricingSpec, TokenCostEstimate, TokenUsageBuckets } from './pricing.ts'
export type { DailyUsageRecord, HeatmapDay, ModelBreakdownEntry, UsageCoverage, UsageStatsSummary } from './ledger-store.ts'
