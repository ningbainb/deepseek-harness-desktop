/**
 * Read-only loopback HTTP endpoint exposing live 7.0 efficiency telemetry:
 * multi-provider CacheMax hit metrics, Loop Guard prevention counters, and
 * armed Pilot workflow summary. Strictly loopback-only and contains zero PII.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { CacheOptimizerService } from './cache-optimizer.ts'
import type { ContextBudgetService } from './context-budget.ts'
import type { LoopGuardService } from './loop-guard.ts'
import type { WorkflowTriggerCoordinator } from './workflow-triggers.ts'

export const EFFICIENCY_STATS_PATH = '/api/dsh-desktop-compat/efficiency-stats'

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
  })
  response.end(body)
}

export function registerEfficiencyStatsRoute(ctx: Context): () => void {
  const webServer = ctx.get('webServer' as never, false) as { register?(route: WebRoute): () => void } | undefined
  if (typeof webServer?.register !== 'function') return () => {}

  const route: WebRoute = {
    kind: 'exact',
    path: EFFICIENCY_STATS_PATH,
    handler(request: IncomingMessage, response: ServerResponse) {
      if (!isLoopbackAddress(request.socket?.remoteAddress)) {
        writeJson(response, 403, { ok: false, code: 'forbidden' })
        return
      }
      if (request.method !== 'GET') {
        writeJson(response, 405, { ok: false, code: 'method-not-allowed' })
        return
      }
      const cache = (ctx.get('cacheOptimizer' as never, false) as CacheOptimizerService | undefined)?.snapshot()
      const contextBudget = (ctx.get('contextBudget' as never, false) as ContextBudgetService | undefined)?.stats()
      const loopGuard = (ctx.get('loopGuard' as never, false) as LoopGuardService | undefined)?.stats()
      const coordinator = ctx.get('workflowTriggerCoordinator' as never, false) as WorkflowTriggerCoordinator | undefined
      const list = coordinator?.list() ?? []
      const recentTriggers = coordinator?.recentTriggers?.() ?? []
      writeJson(response, 200, {
        ok: true,
        cache: cache ?? { totalRequests: 0, totalInputTokens: 0, totalCacheReadTokens: 0, totalCacheWriteTokens: 0, hitRatio: 0, prefixBustCount: 0, byFamily: {} },
        contextBudget: contextBudget ?? { monitoredRequests: 0, elevatedCount: 0, criticalCount: 0, maxUtilization: 0, latestLevel: 'normal' },
        loopGuard: loopGuard ?? { blockedReads: 0, blockedRetries: 0, blockedDelegations: 0 },
        workflows: {
          armed: list.filter(item => item.enabled).length,
          total: list.length,
          recentTriggerCount: recentTriggers.length,
        },
      })
    },
  }

  return webServer.register(route)
}
