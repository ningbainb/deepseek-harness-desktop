import { useEffect, useState } from 'react'
import type { DelegatedCostEstimate } from '../delegated-cost.ts'
import type { SettingsCardKey } from './locales.ts'
import { fetchUsageStats, type UsageStatsResponse } from './usage-stats.ts'
import { EfficiencyTelemetryCard } from './EfficiencyTelemetryCard.tsx'
import css from './balance.module.css'

type Localized = { t: (key: SettingsCardKey) => string }

export function DelegatedCostCard({ cost, t }: Localized & { cost: DelegatedCostEstimate }) {
  return (
    <div className={`${css.metricCard} ${css.delegatedCostCard}`} data-testid="delegated-cost-summary">
      <span className={css.metricLabel}>{t('stats.delegatedCost')}</span>
      <span className={css.metricSub}>{t('stats.delegatedCostScope')}</span>
      {cost.estimates.length > 0 && (
        <div className={css.delegatedCostAmounts}>
          {cost.estimates.map(({ currency, amount }) => (
            <span key={currency} className={css.metricValue}>{currency} {amount}</span>
          ))}
        </div>
      )}
      <span className={css.metricSub}>
        <span>{t('stats.delegatedRequestCount')} {cost.requestCount.toLocaleString()}</span>
        {' · '}
        <span>{t('stats.delegatedPriced')} {cost.pricedRequests.toLocaleString()}</span>
        {' · '}
        <span>{t('stats.delegatedUnknown')} {cost.unknownRequests.toLocaleString()}</span>
      </span>
    </div>
  )
}

export function DelegatedCostSettingsEntry({ t }: Localized) {
  const [cost, setCost] = useState<DelegatedCostEstimate>()
  useEffect(() => {
    const request = new AbortController()
    void fetchUsageStats(request.signal, true).then(async response => {
      if (!response.ok) return
      const data = await response.json() as UsageStatsResponse | null
      if (!request.signal.aborted) setCost(data?.delegatedCost)
    }).catch(() => {})
    return () => request.abort()
  }, [])
  return (
    <>
      {cost ? <DelegatedCostCard cost={cost} t={t} /> : null}
      <EfficiencyTelemetryCard />
    </>
  )
}
