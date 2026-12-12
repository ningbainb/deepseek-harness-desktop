/**
 * LLM Analytics & Usage Center Overview View.
 * Renders model name, providers, adaptive metric cards, GitHub-style token heatmap,
 * 30-day usage trends, model breakdown, notice, back and refresh actions.
 */
import { useEffect, useState, type ReactElement } from 'react'
import type { BalanceController, BalanceState } from './balance-controller.ts'
import { formatBalanceAmount, formatCost } from './format.ts'
import { TokenHeatmap } from './TokenHeatmap.tsx'
import { UsageTrendChart } from './UsageTrendChart.tsx'
import { ModelBreakdownChart } from './ModelBreakdownChart.tsx'
import { DelegatedCostCard } from './DelegatedCostCard.tsx'
import { CacheCostDetails, cacheCostPeriod } from './CacheCostDetails.tsx'
import { EfficiencyTelemetryCard } from './EfficiencyTelemetryCard.tsx'
import css from './balance.module.css'
import { defaultUsageText, usageLabels, type UsageTranslator } from './locales.ts'

export interface BalanceOverviewViewProps {
  controller: BalanceController
  onClose?: () => void
  t?: UsageTranslator
}

interface MetricSub {
  text: string
  accent?: boolean
}

interface MetricCardProps {
  label: string
  value: string
  /** Full-precision figure shown as a native tooltip when the value is compacted. */
  valueTitle?: string
  subs?: MetricSub[]
}

function MetricCard({ label, value, valueTitle, subs }: MetricCardProps): ReactElement {
  return (
    <div className={css.metricCard}>
      <span className={css.metricLabel}>{label}</span>
      <span className={css.metricValue} title={valueTitle}>{value}</span>
      {subs?.map((sub) => (
        <span
          key={sub.text}
          className={sub.accent ? `${css.metricSub} ${css.metricSubAccent}` : css.metricSub}
        >
          {sub.text}
        </span>
      ))}
    </div>
  )
}

export function BalanceOverviewView({ controller, onClose, t = defaultUsageText }: BalanceOverviewViewProps): ReactElement {
  const [state, setState] = useState<BalanceState>(() => controller.getSnapshot())

  useEffect(() => controller.subscribe(setState), [controller])

  const handleRefresh = (): void => {
    void controller.fetchBalance(true)
  }

  const handleBack = (): void => {
    controller.setOpen(false)
    onClose?.()
  }

  const stats = state.stats
  const delegatedCost = state.delegatedCost
  const isOfficialBalanceAvailable = state.totalBalance !== '--' && !state.error
  const { locale, tokens, tokenLabel, turns } = usageLabels(t)
  const totalDetails: MetricSub[] = [{ text: t('stats.totalTurns').replace('{turns}', turns(stats?.totalTurns ?? 0)) }]
  const coverage = stats?.usageCoverage
  const hasRates = stats?.todayTariffTotals !== undefined || stats?.tariffTotals !== undefined
  const today = stats && cacheCostPeriod(stats.todayTariffTotals, stats.todayTokens)
  const total = stats && cacheCostPeriod(stats.tariffTotals, stats.totalTokens)
  const todayDetails: MetricSub[] = []
  if (today) {
    for (const { currency, amount } of today.rows) {
      todayDetails.push({ text: `${t('stats.priced')} ${currency} ${amount}` })
    }
    if (today.unpriced > 0) todayDetails.push({ text: `${t('stats.unpriced')} ${tokenLabel(today.unpriced)}` })
  }
  todayDetails.push({
    text: `${t('stats.referencePrice')} ¥${formatCost(stats?.todayCost ?? 0)} · ${turns(stats?.todayTurns ?? 0)}`,
  })
  const cacheDetails: MetricSub[] = []
  if (total) {
    for (const { currency, amount, difference, impact } of total.rows) {
      cacheDetails.push({
        text: `${t(impact)} ${currency} ${difference}`,
        accent: impact === 'stats.netSavings',
      })
      totalDetails.push({ text: `${t('stats.priced')} ${currency} ${amount}` })
    }
    if (total.unpriced > 0) totalDetails.push({ text: `${t('stats.unpriced')} ${tokenLabel(total.unpriced)}` })
  }
  if (hasRates && !total) cacheDetails.push({ text: t('stats.comparisonUnavailable') })
  else if (!total?.rows.length) cacheDetails.push({
    text: `${t('stats.referenceSavings')} ¥${formatCost(stats?.cacheSavedCost ?? 0)}`,
  })
  if (coverage && stats.totalTokens > 0) {
    const sources = [
      { label: t('stats.providerTokens'), tokens: coverage.providerTokens },
      { label: t('stats.estimatedTokens'), tokens: coverage.estimatedTokens },
      { label: t('stats.unclassifiedTokens'), tokens: coverage.unclassifiedTokens },
    ].filter(source => source.tokens > 0).map(source => `${source.label} ${tokens(source.tokens)}`)
    totalDetails.push({ text: sources.join(' · ') })
    const reasoning = coverage.reasoningTokens === undefined ? t('balance.unknown') : tokens(coverage.reasoningTokens)
    totalDetails.push({ text: `${t('stats.reportedReasoning')} ${reasoning}` })
  }

  return (
    <div className={css.surfaceContainer} data-testid="llm-balance-overview">
      <div className={css.contentWrapper}>
        <header className={css.surfaceHeader}>
          <div className={css.headerLeft}>
            <button
              type="button"
              className={css.backButton}
              onClick={handleBack}
              aria-label={t('balance.back')}
            >
              ← {t('balance.back')}
            </button>
            <h1 className={css.surfaceTitle}>{t('balance.overviewTitle')}</h1>
          </div>

          <div className={css.headerRight}>
            <span className={css.lastUpdatedText}>
              {t('balance.updated')} {new Date(state.lastUpdated).toLocaleTimeString(locale)}
            </span>
            <button
              type="button"
              className={css.refreshButton}
              onClick={handleRefresh}
              disabled={state.loading}
              aria-label={t('balance.refreshLabel')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
              {t(state.loading ? 'balance.syncing' : 'balance.refresh')}
            </button>
          </div>
        </header>

        {/* Model Title & Core Metrics */}
        <section className={css.modelCard}>
          <div className={css.modelTitleRow}>
            <h2 className={css.modelName}>{state.modelName}</h2>
            <span className={css.providerBadge}>{t('balance.provider')}: {state.provider}</span>
          </div>

          <div className={css.metricsGrid}>
            {isOfficialBalanceAvailable ? (
              <MetricCard
                label={t(state.source === 'relay-quota' || state.source === 'relay-allowance' ? 'balance.quota' : 'balance.available')}
                value={formatBalanceAmount(state.totalBalance, state.source === 'relay-quota' ? t('balance.quotaUnit') : state.currency)}
                subs={state.source === 'relay-quota' || state.source === 'relay-allowance' ? [{ text: t('balance.quotaHint') }] : state.source === 'relay-wallet' ? [] : [
                  { text: `${t('balance.toppedUp')} ${formatBalanceAmount(state.toppedUpBalance, state.currency)}` },
                  { text: `${t('balance.granted')} ${formatBalanceAmount(state.grantedBalance, state.currency)}` },
                ]}
              />
            ) : null}
            <MetricCard
              label={t('stats.todayTokens')}
              value={tokens(stats?.todayTokens ?? 0)}
              valueTitle={tokenLabel(stats?.todayTokens ?? 0, true)}
              subs={todayDetails}
            />
            <MetricCard
              label={t('stats.totalTokens')}
              value={tokens(stats?.totalTokens ?? 0)}
              valueTitle={tokenLabel(stats?.totalTokens ?? 0, true)}
              subs={totalDetails}
            />
            <MetricCard
              label={t(hasRates ? 'stats.cacheRead' : 'stats.cacheSavings')}
              value={tokens(stats?.cacheSavedTokens ?? 0)}
              valueTitle={tokenLabel(stats?.cacheSavedTokens ?? 0, true)}
              subs={cacheDetails}
            />
            {isOfficialBalanceAvailable ? null : (
              <MetricCard
                label={t('stats.totalCost')}
                value={`¥${formatCost(stats?.totalCost ?? 0)}`}
                subs={[{ text: t('stats.reference') }]}
              />
            )}
            <MetricCard
              label={t('stats.rollingPeak')}
              value={stats?.peakTps ? `${stats.peakTps} tok/s` : t('stats.noData')}
              subs={[{ text: t('stats.peakSamples') }]}
            />
          </div>

          {hasRates && <CacheCostDetails today={today} total={total} t={t} />}
          {delegatedCost && <DelegatedCostCard cost={delegatedCost} t={t} />}
          <EfficiencyTelemetryCard refreshKey={state.lastUpdated} t={t} />

          <div className={css.noticeBox}>
            <span className={css.noticeIcon} aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </span>
            {t('stats.overviewNotice')}
          </div>

          {state.error ? (
            <div className={css.errorBanner} role="alert">
              {t('balance.queryHint')}: {state.error} · {t('balance.statsUnaffected')}
            </div>
          ) : null}
        </section>

        {/* GitHub-style Activity Heatmap */}
        {stats?.heatmap && stats.heatmap.length > 0 && (
          <TokenHeatmap data={stats.heatmap} t={t} />
        )}

        {/* 30-Day Trends & Model Breakdown Grid */}
        <div className={css.chartsGrid}>
          {stats?.recentDays && stats.recentDays.length > 0 && (
            <UsageTrendChart records={stats.recentDays} t={t} />
          )}
          {stats?.models && stats.models.length > 0 && (
            <ModelBreakdownChart models={stats.models} t={t} />
          )}
        </div>
      </div>
    </div>
  )
}
