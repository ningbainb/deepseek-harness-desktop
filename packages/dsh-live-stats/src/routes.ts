/**
 * Live Stats HTTP routes.
 * Serves /api/live-stats/balance and /api/live-stats/stats to allow browser client
 * components to query live LLM account balance, heatmap activity, and token ledger data.
 * @module @ningbainb/dsh-live-stats/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { writeJson } from './host/private-json-response.ts'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { BalanceService } from './balance-service.ts'
import type { LedgerStore } from './ledger-store.ts'
import type { DelegatedCostEstimate, DelegatedCostSource } from './delegated-cost.ts'

export const BALANCE_API_PATH = '/api/live-stats/balance'
export const STATS_API_PATH = '/api/live-stats/stats'

export function makeLiveStatsRoutes(options: {
  service: BalanceService
  ledger: LedgerStore
  readDelegatedCost?: DelegatedCostSource
}): WebRoute[] {
  const { service, ledger, readDelegatedCost } = options
  return [
    {
      kind: 'exact',
      path: BALANCE_API_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        try {
          const url = new URL(req.url ?? '', 'http://127.0.0.1')
          const force = url.searchParams.get('force') === '1'
          const provider = url.searchParams.get('provider')
          const model = url.searchParams.get('model')
          if ((provider !== null || model !== null) && (!provider || !model || provider.length > 256 || model.length > 256 || /[\u0000-\u001f\u007f]/u.test(provider + model))) {
            writeJson(res, 400, { ok: false, error: 'Invalid model selection' })
            return
          }
          const result = await service.getBalance(force, provider && model ? { provider, model } : undefined)
          writeJson(res, 200, result)
        } catch (err) {
          writeJson(res, 500, { ok: false, error: 'Balance query unavailable' })
        }
      },
    },
    {
      kind: 'exact',
      path: STATS_API_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        try {
          const query = new URL(req.url ?? '', 'http://127.0.0.1').searchParams
          if (query.get('view') === 'latest') {
            writeJson(res, 200, { ok: true, day: ledger.getLatestUsageDay() })
            return
          }
          const summary = ledger.getSummary()
          let delegatedCost: DelegatedCostEstimate | undefined
          try {
            if (query.get('delegatedCost') === '1') delegatedCost = readDelegatedCost?.()
          } catch {
            // A private receipt failure does not make legacy usage unavailable.
          }
          writeJson(res, 200, { ok: true, stats: summary, delegatedCost })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          writeJson(res, 500, { ok: false, error: msg })
        }
      },
    },
  ]
}
