/**
 * LLM Token Usage Ledger Store.
 * Aggregates daily token usage, model distributions, and activity heatmaps across
 * all sessions and providers, persisted in the profile state.
 * @module @ningbainb/dsh-live-stats/ledger-store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { estimateTokenCost, resolvePricingConfig } from './pricing.ts'
import { estimateRequestCost, formatRequestCost, type ModelRequestTariff, type RequestCostUsage } from './request-tariff.ts'

export interface ModelUsageStats {
  tokens: number
  cost: number
  turns: number
}

interface MeteredTokens {
  providerTokens: number
  estimatedTokens: number
  /** Explicitly reported subset of output tokens, absent when unavailable. */
  reasoningTokens?: number
}

export interface UsageCoverage extends MeteredTokens {
  unclassifiedTokens: number
}

export interface TariffTotals {
  currency: string
  pricedTokens: number
  amount: string
  cacheDelta: string
}

/** Keep the priced and all-uncached scenarios separate, even for routes charging a write premium. */
function priceUsage(options: RecordUsageOptions, tokens: number) {
  const { tariff, reportedUsage: usage } = options
  if (options.tokenSource !== 'provider' || !tariff || !usage ||
    tariff.provider !== options.provider || tariff.model !== options.model ||
    usage.inputTokens !== options.inputTokens || usage.outputTokens !== options.outputTokens ||
    (usage.cacheReadTokens ?? 0) !== (options.cacheReadTokens ?? 0) ||
    (usage.cacheWriteTokens ?? 0) !== (options.cacheWriteTokens ?? 0)) return
  const amount = estimateRequestCost(usage, tariff)
  if (amount === undefined) return
  const baseline = estimateRequestCost({
    inputTokens: tokens - usage.outputTokens, outputTokens: usage.outputTokens, totalTokens: tokens,
    reasoningTokens: usage.reasoningTokens,
  }, tariff)
  if (baseline === undefined) return
  return { currency: tariff.currency, amount, baseline, tokens }
}

interface CurrencyUnits {
  tokens: number
  amount: string
  baseline: string
}

/** Only a live, unpriced estimate can be replaced. Never infer it from historical totals. */
interface PendingEstimate {
  key: string
  date: string
  model: string
  input: number
  output: number
  cost: number
}

function addUnits(totals: Record<string, CurrencyUnits>, currency: string, units: CurrencyUnits) {
  if (!/^[A-Z]{3}$/u.test(currency) || !Number.isSafeInteger(units?.tokens) || units.tokens <= 0 ||
    !/^\d{1,128}$/u.test(units.amount) || !/^\d{1,128}$/u.test(units.baseline)) return
  const prior = totals[currency]
  totals[currency] = {
    tokens: (prior?.tokens ?? 0) + units.tokens,
    amount: String(BigInt(prior?.amount ?? 0) + BigInt(units.amount)),
    baseline: String(BigInt(prior?.baseline ?? 0) + BigInt(units.baseline)),
  }
}

function tariffSummary(units: Record<string, CurrencyUnits>): TariffTotals[] {
  return Object.entries(units).map(([currency, row]) => ({
    currency, pricedTokens: row.tokens, amount: formatRequestCost(BigInt(row.amount)),
    cacheDelta: formatRequestCost(BigInt(row.baseline) - BigInt(row.amount)),
  }))
}

export interface DailyUsageRecord {
  date: string // YYYY-MM-DD
  totalTokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  estimatedCost: number
  turns: number
  /** Savings from cache reads priced against uncached input at record time. */
  cacheSavedCost: number
  byModel: Record<string, ModelUsageStats>
  meteredTokens?: MeteredTokens
  /** Historical estimates never acquire today's price. Unit strings are in 10^-12 currency units. */
  tariffUnits?: Record<string, CurrencyUnits>
}

export interface HeatmapDay {
  date: string // YYYY-MM-DD
  count: number // total tokens
  level: number // 0: 0, 1: 1-1000, 2: 1001-10000, 3: 10001-50000, 4: >50000
  cost: number
  turns: number
}

export interface ModelBreakdownEntry {
  model: string
  tokens: number
  percentage: number
  cost: number
  turns: number
}

export interface UsageStatsSummary {
  todayTokens: number
  todayCost: number
  todayTurns: number
  totalTokens: number
  totalCost: number
  totalTurns: number
  cacheSavedTokens: number
  cacheSavedCost: number
  peakTps: number
  models: ModelBreakdownEntry[]
  recentDays: DailyUsageRecord[]
  heatmap: HeatmapDay[]
  usageCoverage?: UsageCoverage
  tariffTotals?: TariffTotals[]
  todayTariffTotals?: TariffTotals[]
}

export interface RecordUsageOptions {
  provider?: string
  tariff?: ModelRequestTariff
  reportedUsage?: RequestCostUsage
  model?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  tokenSource?: 'provider' | 'estimated'
  reasoningTokens?: number
  /** Auxiliary requests contribute real tokens without adding a conversational step. */
  countTurn?: boolean
  /** Maximum rolling one-second streamed-output rate for this step. */
  peakTps?: number
  /** @deprecated Use peakTps. Kept for callers using the pre-rolling API. */
  tps?: number
  timestamp?: number
  /**
   * Durable dedupe key (e.g. `sessionId:turn:step`). The projection replays
   * session events on every cold load; the key keeps a settled step from
   * being recorded twice across restarts.
   */
  dedupeKey?: string
}

/** Bound the persisted dedupe table so the ledger file stays small. */
const MAX_DEDUPE_KEYS = 5_000
const DEFAULT_LEDGER_PRICING = resolvePricingConfig()
/** Version of the persisted peak metric; legacy average rates are not trusted. */
export const PEAK_TPS_ALGORITHM_VERSION = 2

function resolveStateDirectory(): string {
  // DSH_HOME already IS the dsh home (the desktop host sets it to ~/.dsh);
  // only fall back to <user-home>/.dsh when it is unset.
  const base = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? homedir(), '.dsh')
  const dir = join(base, 'state', 'live-stats')
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch {}
  }
  return dir
}

export class LedgerStore {
  private records: Map<string, DailyUsageRecord> = new Map()
  private estimates = new Map<string, PendingEstimate>()
  private dedupeKeys: string[] = []
  private dedupeSet: Set<string> = new Set()
  private filePath: string
  private peakTps: number = 0

  constructor(options?: { filePath?: string }) {
    this.filePath = options?.filePath ?? join(resolveStateDirectory(), 'usage-ledger.json')
    this.load()
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    try {
      const raw = readFileSync(this.filePath, 'utf-8')
      const data = JSON.parse(raw) as {
        records?: DailyUsageRecord[]
        peakTps?: number
        peakTpsVersion?: number
        steps?: string[]
        estimates?: PendingEstimate[]
      }
      if (Array.isArray(data.records)) {
        for (const rec of data.records) {
          if (!rec?.date) continue
          const tariffUnits: Record<string, CurrencyUnits> = {}
          for (const [currency, row] of Object.entries(rec.tariffUnits ?? {})) addUnits(tariffUnits, currency, row)
          this.records.set(rec.date, {
            ...rec, cacheSavedCost: rec.cacheSavedCost ?? 0, tariffUnits,
            byModel: Object.assign(Object.create(null), rec.byModel),
          })
        }
      }
      if (data.peakTpsVersion === PEAK_TPS_ALGORITHM_VERSION
        && typeof data.peakTps === 'number'
        && Number.isFinite(data.peakTps)
        && data.peakTps >= 0) {
        this.peakTps = data.peakTps
      }
      if (Array.isArray(data.steps)) {
        this.dedupeKeys = data.steps.filter((key): key is string => typeof key === 'string')
        this.dedupeSet = new Set(this.dedupeKeys)
      }
      if (Array.isArray(data.estimates)) {
        for (const row of data.estimates.slice(-MAX_DEDUPE_KEYS)) {
          if (row && this.dedupeSet.has(row.key) && typeof row.model === 'string' && this.records.has(row.date)
            && Number.isSafeInteger(row.input) && row.input >= 0 && Number.isSafeInteger(row.output) && row.output >= 0
            && Number.isFinite(row.cost) && row.cost >= 0) this.estimates.set(row.key, row)
        }
      }
    } catch {}
  }

  private save(): void {
    const temporary = this.filePath + '.' + randomUUID() + '.tmp'
    try {
      const data = {
        updatedAt: Date.now(),
        peakTpsVersion: PEAK_TPS_ALGORITHM_VERSION,
        peakTps: this.peakTps,
        records: Array.from(this.records.values()).sort((a, b) => a.date.localeCompare(b.date)),
        steps: this.dedupeKeys,
        ...(this.estimates.size ? { estimates: Array.from(this.estimates.values()) } : {}),
      }
      writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, this.filePath)
    } catch {
      // Leave the previous complete ledger intact on write/rename failure.
      try { unlinkSync(temporary) } catch {}
    }
  }

  public recordPeakTps(peakTps: number): void {
    if (!Number.isFinite(peakTps) || peakTps < 0) return
    if (peakTps > this.peakTps) {
      this.peakTps = Math.round(peakTps * 10) / 10
      this.save()
    }
  }

  /** @deprecated Use recordPeakTps. */
  public recordTps(tps: number): void {
    this.recordPeakTps(tps)
  }

  /** A retry or failed turn supersedes its last estimate, including across a date boundary. */
  public finishEstimate(key: string, discard: boolean): void {
    const previous = this.estimates.get(key)
    if (!previous) return
    this.estimates.delete(key)
    if (!discard) {
      this.save()
      return
    }
    const { date, model, input, output, cost } = previous
    const day = this.records.get(date)
    const meter = day?.meteredTokens
    const item = day?.byModel[model]
    const tokens = input + output
    if (!day || !meter || !item || !Number.isSafeInteger(tokens) || tokens <= 0 ||
      meter.estimatedTokens < tokens || day.totalTokens - tokens < meter.providerTokens ||
      day.inputTokens < input || day.outputTokens < output || day.turns < 1 ||
      item.tokens < tokens || item.turns < 1) return
    day.totalTokens -= tokens
    day.inputTokens -= input
    day.outputTokens -= output
    day.estimatedCost = Math.max(0, day.estimatedCost - cost)
    day.turns--
    meter.estimatedTokens -= tokens
    item.tokens -= tokens
    item.cost = Math.max(0, item.cost - cost)
    item.turns--
    if (!item.tokens) delete day.byModel[model]
    this.dedupeSet.delete(key)
    this.dedupeKeys = this.dedupeKeys.filter(candidate => candidate !== key)
    this.save()
  }

  /** @returns true when the sample was recorded, false when skipped (zero total or duplicate). */
  public recordUsage(options: RecordUsageOptions): boolean {
    if (options.dedupeKey !== undefined && this.dedupeSet.has(options.dedupeKey)) return false

    const now = new Date(options.timestamp ?? Date.now())
    if (!Number.isFinite(now.getTime())) return false
    const dateStr = now.toISOString().slice(0, 10)
    const model = options.model || 'unknown'
    const input = Math.max(0, options.inputTokens || 0)
    const output = Math.max(0, options.outputTokens || 0)
    const cacheRead = Math.max(0, options.cacheReadTokens || 0)
    const cacheWrite = Math.max(0, options.cacheWriteTokens || 0)
    const total = input + output + cacheRead + cacheWrite

    if (total === 0 || ![input, output, cacheRead, cacheWrite, total].every(Number.isSafeInteger)) return false

    const peakTps = options.peakTps ?? options.tps
    if (peakTps !== undefined && Number.isFinite(peakTps) && peakTps >= 0 && peakTps > this.peakTps) {
      this.peakTps = Math.round(peakTps * 10) / 10
    }

    const { amount: cost, period } = estimateTokenCost({
      uncachedInputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    }, DEFAULT_LEDGER_PRICING, now)
    // Keep the legacy CNY reference fields for earlier clients and charts.
    const rates = DEFAULT_LEDGER_PRICING[period]
    const cacheSaved = cacheRead * Math.max(0, rates.inputPerMillion - rates.cacheReadPerMillion) / 1_000_000

    let rec = this.records.get(dateStr)
    if (!rec) {
      rec = {
        date: dateStr,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCost: 0,
        turns: 0,
        cacheSavedCost: 0,
        byModel: Object.create(null),
      }
      this.records.set(dateStr, rec)
    }

    rec.totalTokens += total
    rec.inputTokens += input
    rec.outputTokens += output
    rec.cacheReadTokens += cacheRead
    rec.cacheWriteTokens += cacheWrite
    if (options.tokenSource === 'provider' || options.tokenSource === 'estimated') {
      const meter = rec.meteredTokens ??= { providerTokens: 0, estimatedTokens: 0 }
      if (options.tokenSource === 'estimated') {
        meter.estimatedTokens += total
      } else {
        meter.providerTokens += total
        const reasoning = options.reasoningTokens
        if (typeof reasoning === 'number' && Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= output) {
          meter.reasoningTokens = (meter.reasoningTokens ?? 0) + reasoning
        }
      }
    }
    rec.estimatedCost += cost
    rec.cacheSavedCost += cacheSaved
    const quote = priceUsage(options, total)
    if (quote) addUnits(rec.tariffUnits ??= {}, quote.currency, {
      tokens: total, amount: String(quote.amount), baseline: String(quote.baseline),
    })
    const steps = options.countTurn === false ? 0 : 1
    rec.turns += steps

    if (!rec.byModel[model]) {
      rec.byModel[model] = { tokens: 0, cost: 0, turns: 0 }
    }
    rec.byModel[model].tokens += total
    rec.byModel[model].cost += cost
    rec.byModel[model].turns += steps

    if (options.dedupeKey !== undefined) {
      if (options.tokenSource === 'estimated' && !cacheRead && !cacheWrite && steps === 1) {
        this.estimates.set(options.dedupeKey, { key: options.dedupeKey, date: dateStr, model, input, output, cost })
      }
      this.dedupeSet.add(options.dedupeKey)
      this.dedupeKeys.push(options.dedupeKey)
      if (this.dedupeKeys.length > MAX_DEDUPE_KEYS) {
        const dropped = this.dedupeKeys.splice(0, this.dedupeKeys.length - MAX_DEDUPE_KEYS)
        for (const key of dropped) {
          this.dedupeSet.delete(key)
          this.estimates.delete(key)
        }
      }
    }

    this.save()
    return true
  }

  /** A single UTC day, without projecting model names, prices or the heatmap. */
  public getLatestUsageDay(): Pick<DailyUsageRecord,
    'date' | 'turns' | 'totalTokens' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens'> | null {
    let latest: DailyUsageRecord | undefined
    const valid = (count: number) => Number.isSafeInteger(count) && count >= 0
    for (const day of this.records.values()) {
      // Retracted estimates leave empty days. Replayed steps arrive out of
      // order and an auxiliary request can have tokens but no turns.
      if (typeof day.date !== 'string' || (latest && day.date <= latest.date)) continue
      if (!valid(day.totalTokens) || !day.totalTokens || !/^\d{4}-\d{2}-\d{2}$/u.test(day.date)) continue
      if (!valid(day.turns) || !valid(day.inputTokens) || !valid(day.outputTokens) || !valid(day.cacheReadTokens)) continue
      latest = day
    }
    if (!latest) return null
    const { date, turns, totalTokens, inputTokens, outputTokens, cacheReadTokens } = latest
    return { date, turns, totalTokens, inputTokens, outputTokens, cacheReadTokens }
  }

  public getSummary(): UsageStatsSummary {
    const todayStr = new Date().toISOString().slice(0, 10)
    let totalTokens = 0
    let totalCost = 0
    let totalTurns = 0
    let cacheSavedTokens = 0
    let cacheSavedCost = 0
    const units: Record<string, CurrencyUnits> = {}
    const usageCoverage: UsageCoverage = { providerTokens: 0, estimatedTokens: 0, unclassifiedTokens: 0 }

    const modelTotals: Record<string, { tokens: number; cost: number; turns: number }> = Object.create(null)

    for (const rec of this.records.values()) {
      for (const [currency, row] of Object.entries(rec.tariffUnits ?? {})) addUnits(units, currency, row)
      totalTokens += rec.totalTokens
      totalCost += rec.estimatedCost
      totalTurns += rec.turns
      cacheSavedTokens += rec.cacheReadTokens
      cacheSavedCost += rec.cacheSavedCost
      const meter = rec.meteredTokens
      if (meter) {
        usageCoverage.providerTokens += meter.providerTokens
        usageCoverage.estimatedTokens += meter.estimatedTokens
        if (meter.reasoningTokens !== undefined) {
          usageCoverage.reasoningTokens = (usageCoverage.reasoningTokens ?? 0) + meter.reasoningTokens
        }
      }

      for (const [model, stats] of Object.entries(rec.byModel)) {
        if (!modelTotals[model]) {
          modelTotals[model] = { tokens: 0, cost: 0, turns: 0 }
        }
        modelTotals[model].tokens += stats.tokens
        modelTotals[model].cost += stats.cost
        modelTotals[model].turns += stats.turns
      }
    }
    usageCoverage.unclassifiedTokens = totalTokens - usageCoverage.providerTokens - usageCoverage.estimatedTokens

    const emptyDay = (date: string): DailyUsageRecord => ({
      date,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: 0,
      turns: 0,
      cacheSavedCost: 0,
      byModel: {},
    })

    const todayRec = this.records.get(todayStr) ?? emptyDay(todayStr)

    const models: ModelBreakdownEntry[] = Object.entries(modelTotals).map(([model, stats]) => ({
      model,
      tokens: stats.tokens,
      percentage: totalTokens > 0 ? Math.round((stats.tokens / totalTokens) * 1000) / 10 : 0,
      cost: Math.round(stats.cost * 10000) / 10000,
      turns: stats.turns,
    })).sort((a, b) => b.tokens - a.tokens)

    const recentDays: DailyUsageRecord[] = []
    const now = new Date()
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000)
      const dStr = d.toISOString().slice(0, 10)
      recentDays.push(this.records.get(dStr) ?? emptyDay(dStr))
    }

    // 52-week (364 days) GitHub-style heatmap dataset
    const heatmap: HeatmapDay[] = []
    for (let i = 363; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000)
      const dStr = d.toISOString().slice(0, 10)
      const rec = this.records.get(dStr)
      const count = rec?.totalTokens ?? 0
      let level = 0
      if (count > 50000) level = 4
      else if (count > 10000) level = 3
      else if (count > 1000) level = 2
      else if (count > 0) level = 1

      heatmap.push({
        date: dStr,
        count,
        level,
        cost: rec ? Math.round(rec.estimatedCost * 10000) / 10000 : 0,
        turns: rec?.turns ?? 0,
      })
    }

    return {
      todayTokens: todayRec.totalTokens,
      todayCost: Math.round(todayRec.estimatedCost * 10000) / 10000,
      todayTurns: todayRec.turns,
      totalTokens,
      totalCost: Math.round(totalCost * 10000) / 10000,
      totalTurns,
      cacheSavedTokens,
      cacheSavedCost: Math.round(cacheSavedCost * 10000) / 10000,
      peakTps: this.peakTps,
      models,
      recentDays,
      heatmap,
      usageCoverage,
      tariffTotals: tariffSummary(units),
      todayTariffTotals: tariffSummary(todayRec.tariffUnits ?? {}),
    }
  }
}
