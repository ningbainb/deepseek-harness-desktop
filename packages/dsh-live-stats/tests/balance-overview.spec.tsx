/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { BalanceOverviewView } from '../src/client/BalanceOverviewView.tsx'
import { DelegatedCostSettingsEntry } from '../src/client/DelegatedCostCard.tsx'
import { mountBalanceSidebarEntry, USAGE_FOOTER_SELECTOR } from '../src/client/balance-sidebar.ts'
import type { BalanceController, BalanceState } from '../src/client/balance-controller.ts'
import css from '../src/client/balance.module.css'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubController(state: Partial<BalanceState> = {}): BalanceController {
  const snapshot: BalanceState = {
    open: true,
    loading: false,
    totalBalance: '--',
    toppedUpBalance: '--',
    grantedBalance: '--',
    currency: 'CNY',
    modelName: 'DeepSeek-V3.2',
    provider: 'deepseek-official',
    lastUpdated: 0,
    ...state,
  }
  return {
    getSnapshot: () => snapshot,
    // Match BalanceController.subscribe: the listener fires immediately.
    subscribe: (listener: (state: BalanceState) => void) => {
      listener(snapshot)
      return () => {}
    },
    fetchBalance: async () => {},
    setOpen: () => {},
    toggleOpen: () => {},
  } as unknown as BalanceController
}

// Repo rule: no emoji in UI copy (covers emoji ranges and variation selectors).
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u

describe('balance overview surface', () => {
  it('mounts the usage center and renders header chrome without emoji', () => {
    const view = render(<BalanceOverviewView controller={stubController()} />)
    expect(view.getByTestId('llm-balance-overview')).toBeTruthy()
    expect(view.container.textContent).toContain('大模型用量与数据分析中心')
    expect(view.container.textContent).toContain('刷新数据')
    expect(view.container.textContent ?? '').not.toMatch(EMOJI)
  })

  it('shows the error banner when official balance lookup fails', () => {
    const view = render(
      <BalanceOverviewView controller={stubController({ error: 'HTTP 401' })} />,
    )
    const banner = view.container.querySelector('[role="alert"]')
    expect(banner?.textContent).toContain('HTTP 401')
  })

  const stubStats = {
    todayTokens: 1_234_567,
    todayCost: 0.0123,
    todayTurns: 3,
    totalTokens: 123_456_789,
    totalCost: 45.6,
    totalTurns: 42,
    cacheSavedTokens: 56_789,
    cacheSavedCost: 0.5,
    peakTps: 45,
    models: [],
    recentDays: [],
    heatmap: [],
  }
  const day = {
    date: '2026-11-02', totalTokens: 25, inputTokens: 10, outputTokens: 5, cacheReadTokens: 8, cacheWriteTokens: 2,
    estimatedCost: 0.0123, cacheSavedCost: 0.001, turns: 1, byModel: {},
  }

  it('renders compact, clearly labeled metric cards from usage stats', () => {
    const view = render(
      <BalanceOverviewView controller={stubController({
        totalBalance: '12.50',
        toppedUpBalance: '10.00',
        grantedBalance: '2.50',
        stats: stubStats,
      })} />,
    )
    const text = view.container.textContent ?? ''
    expect(text).toContain('可用余额')
    expect(text).toContain('¥12.50')
    expect(text).toContain('充值 ¥10.00')
    expect(text).toContain('赠送 ¥2.50')
    expect(text).toContain('今日 Tokens')
    expect(text).toContain('123.5万')
    expect(text).toContain('约 ¥0.0123 · 3 轮对话')
    expect(text).toContain('累计 Tokens')
    expect(text).toContain('1.2亿')
    expect(text).toContain('缓存节省')
    expect(text).toContain('约省 ¥0.5')
    expect(view.queryByText(zh['stats.cacheComparison'])).toBeNull()
    expect(text).toContain('滚动 1 秒峰值')
    expect(text).toContain('45 tok/s')
  })

  it('falls back to estimated spend metrics when official balance is unavailable', () => {
    const view = render(
      <BalanceOverviewView controller={stubController({ stats: stubStats })} />,
    )
    const text = view.container.textContent ?? ''
    expect(text).not.toContain('可用余额')
    expect(text).toContain('预估总花费')
    expect(text).toContain('¥45.60')
    expect(view.queryByTestId('delegated-cost-summary')).toBeNull()
  })

  it('uses the same English locale for overview controls, counts and cache comparisons', () => {
    const totals = [{ currency: 'USD', amount: '0.4', cacheDelta: '0.1', pricedTokens: 12 }]
    const view = render(<BalanceOverviewView t={key => en[key]} controller={stubController({
      totalBalance: '12.50', toppedUpBalance: '10.00', grantedBalance: '2.50',
      stats: { ...stubStats, todayTurns: 1, todayTariffTotals: totals, tariffTotals: totals,
        heatmap: [{ date: day.date, count: day.totalTokens, level: 1, cost: day.estimatedCost, turns: 1 }],
        recentDays: [day], models: [{ model: 'A', tokens: day.totalTokens, percentage: 100, cost: day.estimatedCost, turns: 1 }],
      },
    })} />)
    expect(view.getByRole('heading', { name: 'Model usage and analytics' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Back to chat' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Refresh usage and balance' }).textContent).toContain('Refresh')
    expect(view.getByText('Paid credits ¥10.00')).toBeTruthy()
    expect(view.getByText('1.2M').title).toBe('1,234,567 tokens')
    expect(view.getByText('42 turns in total')).toBeTruthy()
    expect(view.getByText('Reference estimate ¥0.0123 · 1 turn')).toBeTruthy()
    fireEvent.click(view.getByText('How cache costs are estimated'))
    const today = view.getByRole('region', { name: 'Today' })
    expect(within(today).getByText('All inputs uncached')).toBeTruthy()
    expect(within(today).getByText('USD 0.5')).toBeTruthy()
    expect(view.getByRole('list', { name: 'Usage by model' })).toBeTruthy()
    const heatmap = view.getByRole('group', { name: /Token activity over the past year/u })
    expect(within(heatmap).getByRole('img', { name: /1 turn · Reference estimate ¥0\.0123/u })).toBeTruthy()
    const trend = view.getByRole('group', { name: /Usage over 30 days/u })
    fireEvent.mouseOver(within(trend).getByRole('img'))
    expect(within(view.getByRole('tooltip')).getByText('Reference estimate ¥0.0123')).toBeTruthy()
    expect(view.container.textContent).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('labels the daily reference estimate and exposes adjacent dates with one keyboard stop', () => {
    const view = render(<BalanceOverviewView controller={stubController({
      stats: { ...stubStats, recentDays: [{ ...day, date: '2026-11-01', estimatedCost: 0.02 }, day] },
    })} />)
    const chart = view.getByRole('group', { name: /近 30 天用量走势/u })
    const [first, last] = within(chart).getAllByRole('img')
    expect([first.tabIndex, last.tabIndex]).toEqual([-1, 0])
    fireEvent.focus(last)
    const tooltip = within(view.getByRole('tooltip'))
    expect(tooltip.getByText('参考估算 ¥0.0123')).toBeTruthy()
    expect(tooltip.getByText('缓存命中 8')).toBeTruthy()
    expect(tooltip.getByText('缓存写入 2')).toBeTruthy()
    fireEvent.keyDown(last, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(first)
    expect(within(view.getByRole('tooltip')).getByText('参考估算 ¥0.02')).toBeTruthy()
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(view.queryByRole('tooltip')).toBeNull()
  })

  it('reports a charge for expensive cache writes and identifies unpriced history', () => {
    const view = render(<BalanceOverviewView controller={stubController({
      stats: { ...stubStats, totalTokens: 12, tariffTotals: [
        { currency: 'USD', amount: '0.23', cacheDelta: '0.003456789012', pricedTokens: 5 },
        { currency: 'CNY', amount: '1.6', cacheDelta: '-0.04', pricedTokens: 4 },
      ] },
    })} />)
    expect(view.getByText('净省 USD 0.003456789012')).toBeTruthy()
    expect(view.getByText('净增加 CNY 0.04')).toBeTruthy()
    expect(view.getByText('按模型费率估算 USD 0.23')).toBeTruthy()
    expect(view.getByText('未匹配费率或用量 3 tokens')).toBeTruthy()
    expect(view.container.textContent).not.toContain('约省 ¥0.5')
  })

  it('distinguishes today’s request prices from the standard reference amount and unknown history', () => {
    const view = render(<BalanceOverviewView controller={stubController({
      stats: { ...stubStats, todayTokens: 8, totalTokens: 12,
        todayTariffTotals: [{ currency: 'USD', amount: '0.005', pricedTokens: 6, cacheDelta: '0' }],
        tariffTotals: [{ currency: 'USD', amount: '0.007', pricedTokens: 10, cacheDelta: '0' }],
      },
    })} />)
    expect(view.getByText('按模型费率估算 USD 0.005')).toBeTruthy()
    expect(view.getByText('按模型费率估算 USD 0.007')).toBeTruthy()
    expect(view.getAllByText('未匹配费率或用量 2 tokens')).toHaveLength(2)
    expect(view.getByText('参考价约 ¥0.0123 · 3 轮对话')).toBeTruthy()
    expect(view.getByText('缓存命中')).toBeTruthy()
  })

  it('expands exact per-currency cache comparisons and reports uncovered tokens for both periods', () => {
    const usd = { currency: 'USD', amount: '123456.123456789012', cacheDelta: '0.000000000001', pricedTokens: 5 }
    const view = render(<BalanceOverviewView controller={stubController({
      stats: { ...stubStats, todayTokens: 8, totalTokens: 12, todayTariffTotals: [usd], tariffTotals: [
        usd, { currency: 'CNY', amount: '1.6', cacheDelta: '-0.04', pricedTokens: 6 },
      ] },
    })} />)
    const summary = view.getByText('缓存费用估算依据')
    const details = summary.closest('details')!
    expect(details.open).toBe(false)
    fireEvent.click(summary)
    expect(details.open).toBe(true)
    const today = within(details).getByRole('region', { name: '今日' })
    expect(today.textContent).toContain('已计价 5 / 8 tokens · 未计价 3 tokens')
    expect(today.textContent).toContain('按模型费率估算USD 123456.123456789012')
    expect(today.textContent).toContain('全部未命中时USD 123456.123456789013')
    expect(today.textContent).not.toContain('CNY')
    const all = within(details).getByRole('region', { name: '累计' })
    expect(within(all).getByText('已计价 11 / 12 tokens · 未计价 1 token')).toBeTruthy()
    expect(all.textContent).toContain('全部未命中时CNY 1.56')
    expect(all.textContent).toContain('净增加CNY 0.04')
    expect(all.textContent).toContain('净省USD 0.000000000001')
    expect(details.textContent).toContain('以服务商账单为准')
  })

  it('does not invent costs for a negative baseline or coverage exceeding the period total', () => {
    const row = { currency: 'USD', amount: '0.16', cacheDelta: '-0.17', pricedTokens: 2 }
    const view = render(<BalanceOverviewView t={key => en[key]} controller={stubController({
      stats: { ...stubStats, todayTokens: 2, totalTokens: 3, todayTariffTotals: [row],
        tariffTotals: [{ ...row, cacheDelta: '0.01', pricedTokens: 4 }] },
    })} />)
    const details = view.getByText(en['stats.cacheComparison']).closest('details')!
    expect(within(details).getAllByText(en['stats.comparisonUnavailable'])).toHaveLength(2)
    expect(view.container.textContent).not.toContain('USD')
    expect(view.container.textContent).not.toContain('Net savings')
  })

  it('displays actual model recovery, pacing and byte counters from the local runtime', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ok: true,
      cache: { totalRequests: 1, hitRatio: 0.5, totalCacheReadTokens: 200 },
      contextBudget: { capabilities: { known: 3, vision: 1, failed: 0, restoredLookups: 2, delayedRequests: 5 } },
      loopGuard: { blockedReads: 0, blockedRetries: 0, blockedDelegations: 0, compactedResults: 3, removedBytes: 744 },
      workflows: { total: 0, armed: 0 },
    })))
    const view = render(<BalanceOverviewView controller={stubController()} />)
    const hint = await view.findByText(/已识别 3 个模型，1 个支持图片/u)
    expect(hint.textContent).toContain('已恢复 2 次能力查询')
    expect(hint.textContent).toContain('按服务商限流提示错峰 5 次')
    expect(hint.textContent).toContain('3 次工具返回精简了 744 字节')
  })

  it('shows exact currency amounts and unknown requests in the owned-session delegation summary', () => {
    const view = render(<BalanceOverviewView controller={stubController({
      stats: stubStats,
      delegatedCost: {
        requestCount: 4,
        pricedRequests: 3,
        unknownRequests: 1,
        estimates: [{ currency: 'CNY', amount: '0.012345678901' }, { currency: 'USD', amount: '0.0001745' }],
      },
    })} />)
    const summary = within(view.getByTestId('delegated-cost-summary'))
    expect(summary.getByText('Agent 委派费用估算')).toBeTruthy()
    expect(summary.getByText('我创建的会话 · 历史累计')).toBeTruthy()
    expect(summary.getByText('CNY 0.012345678901')).toBeTruthy()
    expect(summary.getByText('USD 0.0001745')).toBeTruthy()
    expect(summary.getByText('请求总数 4', { exact: true })).toBeTruthy()
    expect(summary.getByText('已估算 3', { exact: true })).toBeTruthy()
    expect(summary.getByText('费用未知 1', { exact: true })).toBeTruthy()
    expect(view.getByText('¥45.60')).toBeTruthy()
  })

  it('loads only the requested delegated statistics in settings and releases the request on unmount', async () => {
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => Response.json({
      delegatedCost: {
        requestCount: 2,
        pricedRequests: 1,
        unknownRequests: 1,
        estimates: [{ currency: 'USD', amount: '0.0001745' }],
      },
    }))
    vi.stubGlobal('fetch', fetcher)
    const view = render(<DelegatedCostSettingsEntry t={key => zh[key]} />)
    expect(await view.findByText('USD 0.0001745')).toBeTruthy()
    expect(new Set(fetcher.mock.calls.map(([url]) => url))).toEqual(new Set([
      '/api/live-stats/stats?delegatedCost=1',
      '/api/dsh-desktop-compat/efficiency-stats',
    ]))
    const signals = fetcher.mock.calls.map(([, init]) => init.signal)
    expect(signals.every(signal => signal?.aborted === false)).toBe(true)
    view.unmount()
    expect(signals.every(signal => signal?.aborted === true)).toBe(true)
  })

  it('shows reported and estimated usage with unknown reasoning kept explicit', () => {
    const stats = {
      ...stubStats,
      totalTokens: 27,
      usageCoverage: { providerTokens: 21, estimatedTokens: 4, unclassifiedTokens: 2 },
    }
    const view = render(<BalanceOverviewView controller={stubController({ stats })} />)
    expect(view.getByText('供应商回报 21 · 本地估算 4 · 来源未知 2')).toBeTruthy()
    expect(view.getByText('已报告推理 Token 未知')).toBeTruthy()
  })

  it('exposes the sidebar entry styles consumed by balance-sidebar', () => {
    expect(css.sidebarEntry).toBeTruthy()
    expect(css.sidebarIcon).toBeTruthy()
    expect(css.sidebarLabel).toBeTruthy()
    expect(css.sidebarAmount).toBeTruthy()
  })

  it('keeps the header model name class distinct from the breakdown list name', () => {
    expect(css.modelName).toBeTruthy()
    expect(css.modelItemName).toBeTruthy()
    expect(css.modelItemName).not.toBe(css.modelName)
  })
})

describe('balance sidebar entry', () => {
  const flushObserver = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))

  function mountShell(): { newSession: HTMLButtonElement } {
    document.body.innerHTML = `
      <div data-pane="sidebar">
        <div class="x_root">
          <div class="x_logoRow"><span>logo</span></div>
          <button class="x_newSession" type="button">新开会话</button>
        </div>
      </div>`
    return {
      newSession: document.querySelector('button[class*="newSession"]') as HTMLButtonElement,
    }
  }

  function mountFooter(): { wrapper: HTMLElement; main: HTMLButtonElement; toggle: HTMLButtonElement } {
    const wrapper = document.createElement('section')
    wrapper.dataset.dshUsageFootCard = ''
    wrapper.innerHTML = '<button data-dsh-part="foot-card-main">今日消费</button><button data-dsh-part="foot-card-toggle">折叠</button>'
    document.querySelector('[data-pane="sidebar"]')!.append(wrapper)
    return { wrapper, main: wrapper.querySelectorAll('button')[0]!, toggle: wrapper.querySelectorAll('button')[1]! }
  }

  it('prefers the complete session row and falls back to the logo before unrelated controls', async () => {
    document.body.innerHTML = '<aside data-pane="sidebar"><div><div class="x_logoRow"></div><div class="x_newSessionRow"><button class="x_newSession">New</button></div><button>Other</button></div></aside>'
    const row = document.querySelector('.x_newSessionRow')!
    const logo = document.querySelector('.x_logoRow')!
    const dispose = mountBalanceSidebarEntry(stubController())
    try {
      const entry = document.querySelector('[data-dsh-balance-entry]')!
      expect(entry.previousElementSibling).toBe(row)
      row.remove()
      await flushObserver()
      expect(entry.previousElementSibling).toBe(logo)
    } finally {
      dispose()
    }
  })

  it('retains only Today spending and preserves its navigation and collapse controls', async () => {
    mountShell()
    const { main, toggle } = mountFooter()
    const open = vi.fn()
    const collapse = vi.fn()
    main.addEventListener('click', open)
    toggle.addEventListener('click', collapse)
    const dispose = mountBalanceSidebarEntry(stubController())
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).toBeNull()
    expect(document.querySelectorAll(USAGE_FOOTER_SELECTOR)).toHaveLength(1)
    main.click()
    toggle.click()
    expect(open).toHaveBeenCalledTimes(1)
    expect(collapse).toHaveBeenCalledTimes(1)
    dispose()
    expect(main.isConnected).toBe(true)
  })

  it('deduplicates a late footer, restores the fallback after removal and handles shell replacement', async () => {
    mountShell()
    const dispose = mountBalanceSidebarEntry(stubController({ totalBalance: '12.50' }))
    const entry = document.querySelector('[data-dsh-balance-entry]')
    const { wrapper } = mountFooter()
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).toBeNull()
    wrapper.remove()
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).toBe(entry)
    expect(entry?.querySelector('[data-dsh-balance-amount]')?.textContent).toBe('12.50 CNY')
    mountShell()
    mountFooter()
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).toBeNull()
    expect(document.querySelectorAll(USAGE_FOOTER_SELECTOR)).toHaveLength(1)
    dispose()
  })

  it('requires a usable footer button and avoids sidebar scans while it is present', async () => {
    mountShell()
    const { wrapper, main } = mountFooter()
    main.remove()
    const dispose = mountBalanceSidebarEntry(stubController())
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).not.toBeNull()
    wrapper.append(main)
    await flushObserver()
    expect(document.querySelector('[data-dsh-balance-entry]')).toBeNull()
    const query = vi.spyOn(document, 'querySelector')
    const rootQuery = vi.spyOn(document.querySelector('[class="x_root"]')!, 'querySelector')
    query.mockClear()
    const conversation = document.createElement('main')
    document.body.append(conversation)
    for (let index = 0; index < 20; index++) {
      conversation.textContent = `chunk ${index}`
      await flushObserver()
    }
    expect(query).not.toHaveBeenCalled()
    expect(rootQuery).not.toHaveBeenCalled()
    query.mockRestore()
    rootQuery.mockRestore()
    dispose()
  })

  it('ignores streamed chat mutations and restores the entry after shell replacement', async () => {
    mountShell()
    const conversation = document.createElement('main')
    document.body.append(conversation)
    const dispose = mountBalanceSidebarEntry(stubController({ totalBalance: '12.50' }))
    await flushObserver()
    const query = vi.spyOn(document, 'querySelector')
    const root = document.querySelector<HTMLElement>('[class="x_root"]')!
    const rootQuery = vi.spyOn(root, 'querySelector')
    query.mockClear()
    for (let index = 0; index < 20; index++) {
      conversation.textContent = `chunk ${index}`
      await flushObserver()
    }
    expect(query).not.toHaveBeenCalled()
    expect(rootQuery).not.toHaveBeenCalled()
    rootQuery.mockRestore()
    query.mockRestore()
    const { newSession } = mountShell()
    await flushObserver()
    const entry = document.querySelector('[data-dsh-balance-entry]')
    expect(newSession.nextElementSibling).toBe(entry)
    expect(entry?.querySelector('[data-dsh-balance-amount]')?.textContent).toBe('12.50 CNY')
    dispose()
  })

  it('places the entry directly below the New Session button and populates the balance', async () => {
    const { newSession } = mountShell()
    const dispose = mountBalanceSidebarEntry(stubController({ totalBalance: '12.50' }))
    await flushObserver()

    const entry = document.querySelector<HTMLButtonElement>('[data-dsh-balance-entry]')
    expect(entry).toBeTruthy()
    expect(newSession.nextElementSibling).toBe(entry)
    expect(entry?.querySelector('[data-dsh-balance-amount]')?.textContent).toBe('12.50 CNY')
    expect(entry?.title).toContain('12.50')
    dispose()
  })

  it('still subscribes when the sidebar mounts after the plugin', async () => {
    // Shell absent at mount time: the entry is created later via the observer.
    const dispose = mountBalanceSidebarEntry(stubController({ totalBalance: '7.25' }))
    await flushObserver()
    mountShell()
    await flushObserver()

    const entry = document.querySelector<HTMLButtonElement>('[data-dsh-balance-entry]')
    expect(entry).toBeTruthy()
    expect(entry?.querySelector('[data-dsh-balance-amount]')?.textContent).toBe('7.25 CNY')
    dispose()
  })

  it('labels an unavailable official balance as unknown instead of zero', async () => {
    mountShell()
    const dispose = mountBalanceSidebarEntry(stubController({ totalBalance: '--', currency: '' }))
    await flushObserver()

    const entry = document.querySelector<HTMLButtonElement>('[data-dsh-balance-entry]')
    expect(entry?.querySelector('[data-dsh-balance-amount]')?.textContent).toBe('未知')
    expect(entry?.title).toContain('官方余额未知')
    expect(entry?.textContent).not.toContain('0.00')
    dispose()
  })

  it('re-asserts its slot when a sibling plugin row pushes it down', async () => {
    const { newSession } = mountShell()
    const dispose = mountBalanceSidebarEntry(stubController())
    await flushObserver()

    const entry = document.querySelector<HTMLButtonElement>('[data-dsh-balance-entry]')
    expect(newSession.nextElementSibling).toBe(entry)

    // A sibling plugin inserts its own row directly after the New Session row.
    const foreign = document.createElement('button')
    foreign.dataset.dshTaskboardEntry = ''
    newSession.parentElement?.insertBefore(foreign, newSession.nextElementSibling)
    await flushObserver()

    expect(newSession.nextElementSibling).toBe(entry)
    expect(entry?.nextElementSibling).toBe(foreign)
    dispose()
  })
})
