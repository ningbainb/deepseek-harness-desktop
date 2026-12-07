import type { DelegatedCostEstimate } from '../delegated-cost.ts'
import type { UsageStatsSummary } from '../ledger-store.ts'

export interface UsageStatsResponse {
  stats?: UsageStatsSummary
  delegatedCost?: DelegatedCostEstimate
}

export function fetchUsageStats(signal: AbortSignal, includeDelegatedCost: boolean): Promise<Response> {
  const url = includeDelegatedCost ? '/api/live-stats/stats?delegatedCost=1' : '/api/live-stats/stats'
  return fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } })
}
