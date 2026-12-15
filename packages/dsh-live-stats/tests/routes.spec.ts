import { createServer, request as httpRequest } from 'node:http'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddressInfo, Server } from 'node:net'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { makeLiveStatsRoutes, BALANCE_API_PATH, STATS_API_PATH } from '../src/routes.ts'
import { BalanceService } from '../src/balance-service.ts'
import { LedgerStore } from '../src/ledger-store.ts'

afterEach(() => vi.unstubAllGlobals())

interface TestServer {
  port: number
  close: () => Promise<void>
}

async function serve(routes: WebRoute[]): Promise<TestServer> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://x').pathname
    const route = routes.find(r => r.kind === 'exact'
      ? r.path === pathname
      : pathname === r.path || pathname.startsWith(`${r.path}/`))
    if (route === undefined) {
      response.writeHead(404)
      response.end()
      return
    }
    void route.handler(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()))
    }),
  }
}

describe('Live stats balance & stats routes', () => {
  it('serves /api/live-stats/balance and /api/live-stats/stats via makeLiveStatsRoutes', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '12.50', granted_balance: '2.50', topped_up_balance: '10.00' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const service = new BalanceService('test-key')
    const ledger = new LedgerStore()
    const routes = makeLiveStatsRoutes({ service, ledger })
    const server = await serve(routes)

    try {
      // Test balance endpoint
      const balanceRes = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port: server.port,
          path: BALANCE_API_PATH,
          method: 'GET',
        }, (response) => {
          let data = ''
          response.on('data', chunk => { data += chunk })
          response.on('end', () => {
            resolve({
              status: response.statusCode ?? 0,
              body: JSON.parse(data),
            })
          })
        })
        req.on('error', reject)
        req.end()
      })

      expect(balanceRes.status).toBe(200)
      expect(balanceRes.body).toHaveProperty('modelName')
      expect(balanceRes.body).toHaveProperty('provider')
      expect(balanceRes.body).toMatchObject({ ok: true, totalBalance: '12.50' })
      expect(fetchMock).toHaveBeenCalledOnce()

      // Test stats endpoint
      const statsRes = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port: server.port,
          path: STATS_API_PATH,
          method: 'GET',
        }, (response) => {
          let data = ''
          response.on('data', chunk => { data += chunk })
          response.on('end', () => {
            resolve({
              status: response.statusCode ?? 0,
              body: JSON.parse(data),
            })
          })
        })
        req.on('error', reject)
        req.end()
      })

      expect(statsRes.status).toBe(200)
      expect(statsRes.body.ok).toBe(true)
      expect(statsRes.body.stats).toHaveProperty('heatmap')
      expect(statsRes.body.stats).toHaveProperty('recentDays')
      expect(statsRes.body.stats).toHaveProperty('models')
    } finally {
      await server.close()
    }
  })
})

it('returns only the latest active UTC day from memory without computing costs', async () => {
  const filePath = join(tmpdir(), `live-latest-${process.pid}-${Date.now()}.json`)
  const ledger = new LedgerStore({ filePath })
  const summary = vi.spyOn(ledger, 'getSummary')
  const readDelegatedCost = vi.fn()
  const server = await serve(makeLiveStatsRoutes({ service: new BalanceService(), ledger, readDelegatedCost }))
  try {
    const url = new URL(STATS_API_PATH + '?view=latest&delegatedCost=1', 'http://127.0.0.1:' + server.port)
    expect(await (await fetch(url)).json()).toEqual({ ok: true, day: null })
    const timestamp = Date.parse('2026-01-03T00:00:00Z')
    ledger.recordUsage({ timestamp, inputTokens: 7, outputTokens: 3, cacheReadTokens: 11, cacheWriteTokens: 5 })
    ledger.recordUsage({ timestamp, inputTokens: 2, outputTokens: 0, countTurn: false })
    ledger.recordUsage({ timestamp: timestamp + 86400000, inputTokens: 1, outputTokens: 1, tokenSource: 'estimated', dedupeKey: 'retry' })
    ledger.finishEstimate('retry', true)
    ledger.recordUsage({ timestamp: timestamp - 1, inputTokens: 90, outputTokens: 10 })
    await rm(filePath)
    const response = await fetch(url)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: true, day: {
      date: '2026-01-03', turns: 1, totalTokens: 28, inputTokens: 9, outputTokens: 3, cacheReadTokens: 11,
    } })
    expect(summary).not.toHaveBeenCalled()
    expect(readDelegatedCost).not.toHaveBeenCalled()
  } finally {
    await server.close()
    await rm(filePath, { force: true })
  }
})

it('adds scoped cost estimates without changing the legacy stats response', async () => {
  const delegatedCost = {
    requestCount: 3, pricedRequests: 2, unknownRequests: 1,
    estimates: [{ currency: 'USD', amount: '0.000000000003' }],
  }
  const readDelegatedCost = vi.fn()
    .mockReturnValueOnce(delegatedCost)
    .mockReturnValueOnce(undefined)
    .mockImplementationOnce(() => { throw new Error('private receipt storage unavailable') })
  const server = await serve(makeLiveStatsRoutes({
    service: new BalanceService(), ledger: new LedgerStore(), readDelegatedCost,
  }))
  try {
    const url = new URL(STATS_API_PATH, 'http://127.0.0.1:' + server.port)
    expect(await (await fetch(url)).json()).not.toHaveProperty('delegatedCost')
    expect(readDelegatedCost).not.toHaveBeenCalled()
    url.searchParams.set('delegatedCost', '1')
    url.searchParams.set('controllerId', 'claimed-owner')
    const scoped = await fetch(url)
    expect(scoped.headers.get('cache-control')).toBe('no-store')
    expect(await scoped.json()).toMatchObject({ ok: true, stats: {}, delegatedCost })
    for (const _ of [0, 1]) {
      const response = await fetch(url)
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toMatchObject({ ok: true, stats: {} })
      expect(body).not.toHaveProperty('delegatedCost')
    }
    expect(readDelegatedCost.mock.calls).toEqual([[], [], []])
  } finally {
    await server.close()
  }
})
