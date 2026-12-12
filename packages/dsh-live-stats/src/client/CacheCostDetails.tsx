import type { TariffTotals } from '../ledger-store.ts'
import { formatRequestCost, requestCostUnits } from '../request-tariff.ts'
import type { SettingsCardKey } from './locales.ts'
import css from './balance.module.css'

type Translate = (key: SettingsCardKey) => string
interface CostRow {
  currency: string
  pricedTokens: number
  amount: string
  uncached: string
  difference: string
  impact: 'stats.netSavings' | 'stats.netPremium' | 'stats.netUnchanged'
}

/** Both cards and details must describe the same validated request totals. */
export function cacheCostPeriod(totals: TariffTotals[] | undefined, tokens: number) {
  if (!Array.isArray(totals) || !Number.isSafeInteger(tokens) || tokens < 0) return undefined
  const rows: CostRow[] = []
  const currencies = new Set<string>()
  let unpriced = tokens
  for (const row of totals) {
    if (typeof row?.currency !== 'string' || !/^[A-Z]{3}$/u.test(row.currency) || currencies.has(row.currency)
      || !Number.isSafeInteger(row.pricedTokens) || row.pricedTokens <= 0 || row.pricedTokens > unpriced
      || typeof row.amount !== 'string' || row.amount.length > 130
      || typeof row.cacheDelta !== 'string' || row.cacheDelta.length > 130) return undefined
    const amount = requestCostUnits(row.amount)
    const premium = row.cacheDelta.startsWith('-')
    const difference = requestCostUnits(premium ? row.cacheDelta.slice(1) : row.cacheDelta)
    if (amount === undefined || difference === undefined) return undefined
    // The ledger records the all-uncached estimate minus the request estimate.
    const uncached = premium ? amount - difference : amount + difference
    if (uncached < 0n) return undefined
    currencies.add(row.currency)
    unpriced -= row.pricedTokens
    rows.push({
      currency: row.currency,
      pricedTokens: row.pricedTokens,
      amount: formatRequestCost(amount),
      uncached: formatRequestCost(uncached),
      difference: formatRequestCost(difference),
      impact: difference === 0n ? 'stats.netUnchanged' : premium ? 'stats.netPremium' : 'stats.netSavings',
    })
  }
  return { rows, tokens, unpriced }
}

type Period = ReturnType<typeof cacheCostPeriod>

function exactTokens(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'token' : 'tokens'}`
}

function PeriodDetails({ title, period, t }: { title: string; period: Period; t: Translate }) {
  return (
    <section className={css.costPeriod} aria-label={title}>
      <div className={css.costHeading}>
        <h3>{title}</h3>
        {period ? (
          <span>
            {t('stats.pricedCoverage')} {(period.tokens - period.unpriced).toLocaleString()} / {exactTokens(period.tokens)}
            {' · '}{t('stats.unpricedCoverage')} {exactTokens(period.unpriced)}
          </span>
        ) : <span>{t('stats.comparisonUnavailable')}</span>}
      </div>
      {period?.rows.map(row => (
        <dl className={css.costRow} key={row.currency}>
          <div><dt>{row.currency}</dt><dd>{exactTokens(row.pricedTokens)}</dd></div>
          <div><dt>{t('stats.priced')}</dt><dd>{row.currency} {row.amount}</dd></div>
          <div><dt>{t('stats.allUncached')}</dt><dd>{row.currency} {row.uncached}</dd></div>
          <div><dt>{t(row.impact)}</dt><dd>{row.currency} {row.difference}</dd></div>
        </dl>
      ))}
    </section>
  )
}

export function CacheCostDetails({ today, total, t }: { today: Period; total: Period; t: Translate }) {
  return (
    <details className={css.cacheComparison}>
      <summary>{t('stats.cacheComparison')}</summary>
      <p>{t('stats.cacheComparisonNote')}</p>
      <PeriodDetails title={t('stats.today')} period={today} t={t} />
      <PeriodDetails title={t('stats.allTime')} period={total} t={t} />
    </details>
  )
}
