import { describe, expect, it } from 'vitest'
import { LedgerStore } from '../src/ledger-store.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFileSync, unlinkSync, existsSync, writeFileSync } from 'node:fs'

describe('LedgerStore', () => {
  it('keeps the reasoning split unchanged in both cache scenarios and counts missing splits as unpriced', () => {
    const filePath = join(tmpdir(), 'test-split-tariff-' + process.pid + '-' + Date.now() + '.json')
    const tariff = { provider: 'a', model: 'm', currency: 'USD', uncachedInputPerMillion: '1',
      cacheReadPerMillion: '0.5', cacheWritePerMillion: '3', outputPerMillion: '2', reasoningPerMillion: '4' }
    try {
      const store = new LedgerStore({ filePath })
      for (const reasoningTokens of [2, undefined]) {
        const usage = { inputTokens: 1, cacheReadTokens: 4, outputTokens: 3, totalTokens: 8, reasoningTokens }
        store.recordUsage({ ...usage, reportedUsage: usage, model: 'm', provider: 'a', tokenSource: 'provider', tariff })
      }
      const summary = store.getSummary()
      expect(summary.totalTokens).toBe(16)
      expect(summary.tariffTotals).toEqual([{ currency: 'USD', pricedTokens: 8, amount: '0.000013', cacheDelta: '0.000002' }])
    } finally { if (existsSync(filePath)) unlinkSync(filePath) }
  })

  it('retracts only an open estimate on its original day and retains priced provider usage across reloads', () => {
    const filePath = join(tmpdir(), 'test-retry-ledger-' + process.pid + '-' + Date.now() + '.json')
    const ledger = () => new LedgerStore({ filePath })
    const tariff = {
      provider: 'a', model: 'model', currency: 'USD',
      uncachedInputPerMillion: '1', cacheReadPerMillion: '0.1', cacheWritePerMillion: '3', outputPerMillion: '4',
    }
    const usage = { inputTokens: 2, outputTokens: 1, totalTokens: 3 }
    try {
      const store = ledger()
      const yesterday = Date.now() - 86400000
      expect(store.recordUsage({ model: 'model', dedupeKey: 'old', timestamp: yesterday, ...usage, tokenSource: 'estimated' })).toBe(true)
      expect(store.recordUsage({ ...usage, reportedUsage: usage, dedupeKey: 'actual', model: 'model',
        provider: 'a', tokenSource: 'provider', tariff })).toBe(true)
      const reopened = ledger()
      reopened.finishEstimate('actual', true)
      reopened.finishEstimate('old', true)
      reopened.finishEstimate('old', true)
      const summary = ledger().getSummary()
      expect(summary.totalTurns).toBe(1)
      expect(summary.totalTokens).toBe(3)
      expect(summary.recentDays.at(-2)?.totalTokens).toBe(0)
      expect(summary.todayTariffTotals).toEqual([{ currency: 'USD', pricedTokens: 3, amount: '0.000006', cacheDelta: '0' }])
      expect(summary.tariffTotals).toEqual(summary.todayTariffTotals)
      expect(reopened.recordUsage({ ...usage, dedupeKey: 'actual' })).toBe(false)
      expect(reopened.recordUsage({ ...usage, dedupeKey: 'old', tokenSource: 'estimated' })).toBe(true)
      reopened.finishEstimate('old', false)
      const finalized = ledger()
      finalized.finishEstimate('old', true)
      expect(finalized.getSummary().totalTokens).toBe(6)
    } finally {
      if (existsSync(filePath)) unlinkSync(filePath)
    }
  })

  it('records auxiliary tokens once without counting conversational steps', () => {
    const tempFile = join(tmpdir(), 'test-council-ledger-' + process.pid + '-' + Date.now() + '.json')
    try {
      const store = new LedgerStore({ filePath: tempFile })
      const sample = { model: 'constructor', inputTokens: 2, outputTokens: 3, cacheReadTokens: 4, countTurn: false, dedupeKey: 'council:fixture' }
      expect(store.recordUsage(sample)).toBe(true)
      expect(store.recordUsage(sample)).toBe(false)
      const reopened = new LedgerStore({ filePath: tempFile })
      expect(reopened.getSummary()).toMatchObject({ totalTokens: 9, totalTurns: 0 })
      expect(reopened.recordUsage(sample)).toBe(false)
    } finally {
      if (existsSync(tempFile)) unlinkSync(tempFile)
    }
  })

  it('records usage, aggregates totals, models, and calculates 52-week heatmap', () => {
    const tempFile = join(tmpdir(), `test-ledger-${Date.now()}.json`)
    if (existsSync(tempFile)) unlinkSync(tempFile)

    const store = new LedgerStore({ filePath: tempFile })

    // Record some token usage: 2000 in + 500 out + 1000 cache = 3500
    store.recordUsage({
      model: 'DeepSeek-V4-Flash',
      inputTokens: 2000,
      outputTokens: 500,
      cacheReadTokens: 1000,
      tps: 45.2,
      timestamp: Date.now(),
    })

    // Record second usage: 1000 in + 800 out + 500 cache = 2300
    store.recordUsage({
      model: 'DeepSeek-Reasoner',
      inputTokens: 1000,
      outputTokens: 800,
      cacheReadTokens: 500,
      tps: 52.8,
      timestamp: Date.now(),
    })

    const summary = store.getSummary()

    expect(summary.todayTokens).toBe(5800)
    expect(summary.todayTurns).toBe(2)
    expect(summary.totalTokens).toBe(5800)
    expect(summary.peakTps).toBe(52.8)
    expect(summary.models).toHaveLength(2)
    expect(summary.heatmap).toHaveLength(364)
    expect(summary.recentDays).toHaveLength(30)

    // Verify heatmap has level for today
    const today = summary.heatmap[summary.heatmap.length - 1]
    expect(today.count).toBe(5800)
    expect(today.level).toBeGreaterThan(0)

    if (existsSync(tempFile)) unlinkSync(tempFile)
  })

  it('ignores legacy average-rate peaks and persists the rolling metric version', () => {
    const tempFile = join(tmpdir(), `test-legacy-ledger-${Date.now()}.json`)
    const legacyRecord = {
      date: '2026-08-30',
      totalTokens: 7,
      inputTokens: 4,
      outputTokens: 3,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: 0.1,
      turns: 1,
      cacheSavedCost: 0,
      byModel: { legacy: { tokens: 7, cost: 0.1, turns: 1 } },
    }
    writeFileSync(tempFile, JSON.stringify({
      updatedAt: Date.now(),
      peakTps: 12_625,
      records: [legacyRecord],
      steps: [],
    }), 'utf-8')

    const store = new LedgerStore({ filePath: tempFile })
    expect(store.getSummary().peakTps).toBe(0)
    expect(store.getSummary().totalTokens).toBe(7)
    expect(store.getSummary().usageCoverage).toEqual({ providerTokens: 0, estimatedTokens: 0, unclassifiedTokens: 7 })

    expect(store.recordUsage({
      model: 'new-model',
      inputTokens: 1,
      outputTokens: 1,
      peakTps: 12.4,
      tokenSource: 'provider',
      reasoningTokens: 0,
      timestamp: Date.now(),
    })).toBe(true)
    expect(store.getSummary().peakTps).toBe(12.4)

    const persisted = JSON.parse(readFileSync(tempFile, 'utf-8')) as { peakTpsVersion?: number }
    expect(persisted.peakTpsVersion).toBe(2)
    expect(new LedgerStore({ filePath: tempFile }).getSummary()).toMatchObject({
      peakTps: 12.4,
      totalTokens: 9,
      usageCoverage: { providerTokens: 2, estimatedTokens: 0, unclassifiedTokens: 7, reasoningTokens: 0 },
    })

    if (existsSync(tempFile)) unlinkSync(tempFile)
  })
})
