import { afterEach, describe, expect, it, vi } from 'vitest'
import { BalanceService } from '../src/balance-service.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('official balance capability boundary', () => {
  it('shares an in-flight refresh with ordinary readers and drops the old balance after a timeout', async () => {
    vi.useFakeTimers()
    const balance = (amount: string) => Response.json({ is_available: true, balance_infos: [{
      currency: 'CNY', total_balance: amount, granted_balance: '0', topped_up_balance: amount,
    }] })
    const stalled = Promise.withResolvers<Response>()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(balance('12'))
      .mockReturnValueOnce(stalled.promise).mockResolvedValueOnce(balance('3'))
    vi.stubGlobal('fetch', fetcher)
    const service = new BalanceService('synthetic-key')
    await expect(service.getBalance()).resolves.toMatchObject({ ok: true, totalBalance: '12' })
    const received = vi.fn()
    const refresh = service.getBalance(true)
    const regular = service.getBalance().then(received)
    try {
      await vi.advanceTimersByTimeAsync(7_999)
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(received).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      const failure = await refresh
      expect(failure).toMatchObject({ ok: false, totalBalance: '--', error: expect.stringContaining('超时') })
      await regular
      expect(received).toHaveBeenCalledWith(failure)
      await expect(service.getBalance()).resolves.toMatchObject({ ok: true, totalBalance: '3' })
      expect(fetcher).toHaveBeenCalledTimes(3)
      expect(vi.getTimerCount()).toBe(0)
    } finally { stalled.resolve(balance('12')) }
  })

  it('rejects an oversized declared response without waiting for a stalled body or accepting partial JSON', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stalled = new Response(new ReadableStream({ cancel }), { headers: { 'content-length': '65537' } })
    const request = vi.fn(async () => stalled)
    vi.stubGlobal('fetch', request)
    const settled = vi.fn()
    const result = new BalanceService('synthetic-key').getBalance().then(settled)
    await vi.advanceTimersByTimeAsync(1)
    expect(cancel).toHaveBeenCalledOnce()
    expect(stalled.body?.locked).toBe(false)
    expect(request).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: expect.stringContaining('响应格式无效') }))
    expect(vi.getTimerCount()).toBe(0)
    await result
  })

  it.each(['headers', 'body'])('evicts a stalled %s read even if a network adapter ignores abort', async phase => {
    vi.useFakeTimers()
    const upstream = Promise.withResolvers<Response>()
    const cancel = vi.fn()
    const partial = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"is_available":')) },
      cancel,
    }))
    const fetchMock = vi.fn<typeof fetch>().mockReturnValueOnce(upstream.promise)
      .mockResolvedValueOnce(Response.json({ is_available: true, balance_infos: [{
        currency: 'CNY', total_balance: '9', granted_balance: '0', topped_up_balance: '9',
      }] }))
    vi.stubGlobal('fetch', fetchMock)
    const service = new BalanceService('synthetic-key')
    const result = vi.fn()
    const attempts = [service.getBalance().then(result), service.getBalance(true).then(result)]
    if (phase === 'body') upstream.resolve(partial)
    try {
      await vi.advanceTimersByTimeAsync(7_999)
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(result).not.toHaveBeenCalled()
      expect(partial.body?.locked).toBe(phase === 'body')
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toHaveBeenCalledTimes(2)
      for (const [reply] of result.mock.calls) expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('超时') })
      expect(fetchMock).toHaveBeenCalledOnce()
      await expect(service.getBalance()).resolves.toMatchObject({ ok: true, totalBalance: '9' })
      upstream.resolve(partial)
      await vi.advanceTimersByTimeAsync(1)
      expect(cancel).toHaveBeenCalledOnce()
      expect(partial.body?.locked).toBe(false)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await expect(service.getBalance()).resolves.toMatchObject({ ok: true, totalBalance: '9' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await Promise.all(attempts)
    } finally { upstream.resolve(Response.json({})) }
  })

  it('settles a stalled request with a bounded timeout and permits retry', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: unknown, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    vi.stubGlobal('fetch', fetchMock)
    const service = new BalanceService('private-key')
    const pending = service.getBalance()
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(pending).resolves.toMatchObject({ ok: false, totalBalance: '--', error: '查询余额失败: 请求超时，请稍后重试' })
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '1', granted_balance: '0', topped_up_balance: '1' }],
    }), { status: 200 }))
    await expect(service.getBalance()).resolves.toMatchObject({ ok: true, totalBalance: '1' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not query a DeepSeek endpoint for a provider without a verified balance API', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const service = new BalanceService('private-key')
    service.setModelInfo('third-party-model', 'third-party-provider')

    const result = await service.getBalance()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      ok: false,
      totalBalance: '--',
      currency: '',
      provider: 'third-party-provider',
    })
    expect(result.error).toContain('没有可验证的官方余额接口')
  })

  it('keeps missing official balance details unknown instead of fabricating zero', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ is_available: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))
    const service = new BalanceService('private-key')

    const result = await service.getBalance()

    expect(result).toMatchObject({
      ok: false,
      is_available: false,
      totalBalance: '--',
      toppedUpBalance: '--',
      grantedBalance: '--',
      currency: '',
    })
    expect(result.error).toContain('未返回完整的余额明细')
  })

  it('reports exact official values only when every balance field is present', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      is_available: true,
      balance_infos: [{
        currency: 'CNY',
        total_balance: '12.50',
        granted_balance: '2.50',
        topped_up_balance: '10.00',
      }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))
    const service = new BalanceService('private-key')

    await expect(service.getBalance()).resolves.toMatchObject({
      ok: true,
      is_available: true,
      currency: 'CNY',
      totalBalance: '12.50',
      grantedBalance: '2.50',
      toppedUpBalance: '10.00',
    })
  })
})
