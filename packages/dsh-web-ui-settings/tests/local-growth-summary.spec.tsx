import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalGrowthSummary } from '../src/client/LocalGrowthSummary.tsx'
import { GROWTH_REPORT_PATH, growthReportWindow } from '../src/client/growth-report.ts'
import { localGrowthCopy } from '../src/client/locales.ts'

const skillGrowthPath = '/api/dsh-task-board/v3/skill-releases?growth=1'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openSummary(locale: 'en' | 'zh' = 'en') {
  const copy = localGrowthCopy[locale]
  render(<LocalGrowthSummary t={key => copy[key]} />)
  fireEvent.click(screen.getByText(copy.dockGrowthTitle, { selector: 'summary' }))
}

function skillResponse(payload: unknown) {
  vi.stubGlobal('fetch', async (path: string) => path === skillGrowthPath
    ? Response.json(payload)
    : new Response(null, { status: 404 }))
}

it('keeps the open report when a slow summary finishes its initial read', async () => {
  const asOf = Date.parse('2026-12-09T12:05:00Z')
  let finish!: (response: Response) => void
  const summary = new Promise<Response>(resolve => { finish = resolve })
  let reports = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/dsh-memory/review-stats') return summary
    if (!path.startsWith(GROWTH_REPORT_PATH + '?')) return new Response(null, { status: 404 })
    reports++
    return Response.json({ window: growthReportWindow('day', asOf),
      memory: { decisions: { confirmed: 16, dismissed: 0 } } })
  })
  openSummary()
  const title = await screen.findByText('Growth report', { selector: 'summary' })
  fireEvent.click(title)
  const timestamp = await within(title.closest('details')!).findByText('2026-12-09 12:05:00 UTC')
  await act(async () => {
    finish(Response.json({ ok: true, review: { mode: 'off', confirmed: 16, dismissed: 0, revision: 1 } }))
    await summary
  })
  expect(timestamp.isConnected).toBe(true)
  expect(reports).toBe(1)
})

it('loads the daily report on demand and discards a late daily reply after changing to this week', async () => {
  const asOf = Date.parse('2026-12-09T12:05:00Z')
  let finishDaily!: (response: Response) => void
  const daily = new Promise<Response>(resolve => { finishDaily = resolve })
  const requests: Array<{ path: string; signal: AbortSignal | null | undefined }> = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (!path.startsWith(GROWTH_REPORT_PATH + '?')) return new Response(null, { status: 404 })
    requests.push({ path, signal: init.signal })
    if (path.endsWith('day')) return daily
    return Response.json({ window: growthReportWindow('week', asOf),
      tasks: { accepted: 2, needsWork: 1, firstAccepted: 1, firstReviewed: 3 },
      evaluation: { requests: 4, meteredRequests: 2, inputTokens: 160, outputTokens: 45 },
    })
  })

  openSummary()
  const title = await screen.findByText('Growth report', { selector: 'summary' })
  expect(requests).toHaveLength(0)
  fireEvent.click(title)
  const report = within(title.closest('details')!)
  const period = await report.findByRole('combobox', { name: 'Report period' })
  expect((period as HTMLSelectElement).value).toBe('day')
  fireEvent.change(period, { target: { value: 'week' } })
  expect((await report.findByText('Accepted')).nextElementSibling?.textContent).toBe('2')
  expect(report.getByText('2026-12-07 00:00:00 UTC').getAttribute('datetime')).toBe('2026-12-07T00:00:00.000Z')
  expect(report.getByText('Requests with token usage').nextElementSibling?.textContent).toBe('2 / 4')
  expect(report.getByText('Provider bill unavailable')).toBeTruthy()
  expect(requests.map(({ path }) => path)).toEqual([`${GROWTH_REPORT_PATH}?period=day`, `${GROWTH_REPORT_PATH}?period=week`])
  expect(requests[0]?.signal?.aborted).toBe(true)
  await act(async () => {
    finishDaily(Response.json({ window: growthReportWindow('day', asOf), memory: { decisions: { confirmed: 16, dismissed: 0 } } }))
    await daily
  })
  expect(report.queryByText('16')).toBeNull()
  expect(report.getByText('Accepted')).toBeTruthy()
})

it('displays verified scheduled failures as activity and clears the section for an invalid period aggregate', async () => {
  const asOf = Date.parse('2026-12-09T12:05:00Z')
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === `${GROWTH_REPORT_PATH}?period=day`) return Response.json({ window: growthReportWindow('day', asOf),
      automation: { succeeded: 0, failed: 2, sessionId: 'private-session' },
    })
    if (path === `${GROWTH_REPORT_PATH}?period=week`) return Response.json({ window: growthReportWindow('week', asOf),
      automation: { succeeded: -1, failed: 3 },
    })
    return new Response(null, { status: 404 })
  })
  openSummary('zh')
  const title = await screen.findByText('成长报告', { selector: 'summary' })
  fireEvent.click(title)
  const report = within(title.closest('details')!)
  const automation = within(await report.findByRole('region', { name: '已核验的后台定时执行' }))
  expect(automation.getByText('执行成功').nextElementSibling?.textContent).toBe('0')
  expect(automation.getByText('执行失败').nextElementSibling?.textContent).toBe('2')
  expect(report.queryByText('private-session')).toBeNull()
  fireEvent.change(report.getByRole('combobox', { name: '报告周期' }), { target: { value: 'week' } })
  expect(await report.findByText('本周期暂无已验证的成长进展')).toBeTruthy()
  expect(report.queryByRole('region', { name: '已核验的后台定时执行' })).toBeNull()
})

it('shows an empty period for unaccepted work without claiming growth', async () => {
  vi.stubGlobal('fetch', async (path: string) => path === `${GROWTH_REPORT_PATH}?period=day`
    ? Response.json({ window: growthReportWindow('day', Date.parse('2026-12-09T12:05:00Z')),
      tasks: { accepted: 0, needsWork: 2, firstAccepted: 0, firstReviewed: 2 },
      skills: { reused: 0, verified: 0, failed: 1, rolledBack: 0 },
    })
    : new Response(null, { status: 404 }))
  openSummary('zh')
  const title = await screen.findByText('成长报告', { selector: 'summary' })
  fireEvent.click(title)
  const report = within(title.closest('details')!)
  expect(await report.findByText('本周期暂无已验证的成长进展')).toBeTruthy()
  expect(report.queryByText('验收通过')).toBeNull()
})

it('shows current skill releases and verified reviews separately from recovery history', async () => {
  skillResponse({
    current: [
      { name: 'release-notes', version: 4, status: 'stable', accepted: 2, needsWork: 0, calls: 98 },
      { name: 'audit-source', version: 1, status: 'trial' },
    ],
    recovery: [
      { name: 'audit-source', fromVersion: 2, toVersion: 1, occurredAt: Date.UTC(2026, 11, 7, 9, 5) },
      { name: 'issue-triage', fromVersion: 3, toVersion: null, occurredAt: Date.UTC(2026, 11, 7, 8, 3) },
    ],
  })

  openSummary()
  const skills = within(await screen.findByRole('region', { name: 'Skill activity' }))
  const active = within(skills.getByText('Stable v4').closest('li')!)
  expect(active.getByText('release-notes')).toBeTruthy()
  expect(active.getByText('Accepted reviews').nextElementSibling?.textContent).toBe('2')
  expect(active.getByText('Reviews needing revision').nextElementSibling?.textContent).toBe('0')
  expect(skills.queryByText('98')).toBeNull()
  const trial = within(skills.getByText('In trial v1').closest('li')!)
  expect(trial.getByText('audit-source')).toBeTruthy()
  expect(trial.queryByText('Accepted reviews')).toBeNull()

  const history = within(skills.getByRole('region', { name: 'Recent recoveries and pauses' }))
  const restored = within(history.getByText('Restored v1 from v2').closest('li')!)
  expect(restored.getByText('audit-source')).toBeTruthy()
  expect(restored.getByText(/\d/u, { selector: 'time' }).getAttribute('datetime')).toBe('2026-12-07T09:05:00.000Z')
  const paused = within(history.getByText('Paused v3').closest('li')!)
  expect(paused.getByText('issue-triage')).toBeTruthy()
  expect(paused.getByText(/\d/u, { selector: 'time' }).getAttribute('datetime')).toBe('2026-12-07T08:03:00.000Z')
})

it('omits invalid skill rows and renders valid rows with Chinese copy', async () => {
  skillResponse({
    current: [
      { name: 'invalid/name', version: 1, status: 'trial' },
      { name: 'invalid-status', version: 1, status: 'paused' },
      { name: 'invalid-count', version: 1, status: 'trial', accepted: -1 },
      { name: 'plan-check', version: 2, status: 'trial', accepted: 1, needsWork: 1 },
    ],
    recovery: [
      { name: 'invalid-time', fromVersion: 2, toVersion: 1, occurredAt: Number.MAX_SAFE_INTEGER },
      { name: 'invalid-version', fromVersion: 0, toVersion: null, occurredAt: Date.UTC(2026, 11, 7) },
    ],
  })

  openSummary('zh')
  const skills = within(await screen.findByRole('region', { name: '技能动态' }))
  expect(skills.getByText('plan-check')).toBeTruthy()
  expect(skills.getByText('试用中 v2')).toBeTruthy()
  expect(skills.getByText('验收通过').nextElementSibling?.textContent).toBe('1')
  expect(skills.queryByText(/^invalid/u)).toBeNull()
  expect(skills.queryByRole('region', { name: '近期恢复与暂停' })).toBeNull()
})

it('clears skill activity on an empty refresh and ignores an earlier response after refresh', async () => {
  let finishStaleRead!: (response: Response) => void
  const stale = new Promise<Response>(resolve => { finishStaleRead = resolve })
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', async (path: string, { signal }: RequestInit) => {
    if (path !== skillGrowthPath) return new Response(null, { status: 404 })
    signals.push(signal!)
    if (signals.length === 1) return stale
    return Response.json({ current: signals.length === 2 ? [{ name: 'fresh', version: 1, status: 'trial' }] : [], recovery: [] })
  })

  openSummary()
  const refresh = await screen.findByRole('button', { name: 'Refresh growth summary' })
  fireEvent.click(refresh)
  expect(await screen.findByText('fresh')).toBeTruthy()
  expect(signals[0]?.aborted).toBe(true)
  await act(async () => {
    finishStaleRead(Response.json({ current: [{ name: 'stale', version: 1, status: 'trial' }], recovery: [] }))
    await stale
  })
  expect(screen.queryByText('stale')).toBeNull()
  expect(screen.getByText('fresh')).toBeTruthy()
  await act(async () => { fireEvent.click(refresh) })
  expect(screen.queryByRole('region', { name: 'Skill activity' })).toBeNull()
})

it('saves changes from the current conversation growth revision and shows the committed state', async () => {
  const path = '/api/dsh-memory/growth-observations'
  const requests: unknown[] = []
  const growth = { mode: 'off', revision: 0, corrections: 0, memoryRequests: 0 }
  vi.stubGlobal('fetch', async (target: string, init: RequestInit) => {
    if (target !== path) return new Response(null, { status: 404 })
    if (init.method !== 'POST') return Response.json({ ok: true, growth })
    const change = JSON.parse(String(init.body))
    requests.push(change)
    if (change.mode === 'paused') {
      return Response.json({ ok: false, growth: { ...growth, mode: 'off', revision: 2 } }, { status: 409 })
    }
    return Response.json({ ok: true, growth: { ...growth, mode: 'active', revision: 1, corrections: 2, memoryRequests: 1 } })
  })

  openSummary('zh')
  const region = within(await screen.findByRole('region', { name: '对话成长证据' }))
  const mode = await region.findByRole('combobox', { name: '对话成长证据状态' }) as HTMLSelectElement
  expect(mode.value).toBe('off')
  expect(region.queryByText('用户纠正')).toBeNull()
  fireEvent.change(mode, { target: { value: 'active' } })
  expect((await region.findByText('用户纠正')).nextElementSibling?.textContent).toBe('2')
  expect(region.getByText('明确记忆请求').nextElementSibling?.textContent).toBe('1')
  fireEvent.change(mode, { target: { value: 'paused' } })
  expect(await region.findByRole('alert')).toBeTruthy()
  expect(mode.value).toBe('off')
  expect(region.queryByText('用户纠正')).toBeNull()
  expect(requests).toEqual([{ mode: 'active', revision: 0 }, { mode: 'paused', revision: 1 }])
})

it('uses a separate opt-in revision for turning recorded requests into memory suggestions', async () => {
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/dsh-memory/growth-observations') {
      return Response.json({ ok: true, growth: { mode: 'active', revision: 8, corrections: 0, memoryRequests: 2 } })
    }
    if (path !== '/api/dsh-memory/growth-memory-review') return new Response(null, { status: 404 })
    if (init.method !== 'POST') return Response.json({ ok: true, review: { enabled: false, revision: 2, pending: 0 } })
    writes.push(JSON.parse(String(init.body)))
    return Response.json({ ok: true, review: { enabled: true, revision: 3, pending: 0 } })
  })
  openSummary('zh')
  const checkbox = await screen.findByRole('checkbox', { name: '空闲时从明确记忆请求生成建议' }) as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  expect(writes).toEqual([])
  fireEvent.click(checkbox)
  await act(async () => {})
  expect(checkbox.checked).toBe(true)
  expect(writes).toEqual([{ enabled: true, revision: 2 }])
})
