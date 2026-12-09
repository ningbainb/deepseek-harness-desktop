import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { growthReportWindow } from '../src/core/growth-report.ts'
import { makeTaskBoardGrowthReportRoute } from '../src/host/growth-report-route.ts'

afterEach(() => vi.useRealTimers())

async function request(route: ReturnType<typeof makeTaskBoardGrowthReportRoute>, query = 'period=week', {
  method = 'GET', ownerPeer = true, remoteAddress = '127.0.0.1',
} = {}) {
  const input = {
    url: `${route.path}?${query}`, method, socket: { remoteAddress }, headers: { host: '127.0.0.1:44000' },
  } as IncomingMessage
  const writeHead = vi.fn()
  const end = vi.fn()
  await route.handler(input, { writeHead, end, destroyed: false } as unknown as ServerResponse,
    ownerPeer ? { principal: { kind: 'owner' } } as never : undefined)
  return { status: writeHead.mock.calls[0]?.[0], headers: writeHead.mock.calls[0]?.[1], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
}

it('selects UTC dates and anchors the week to Monday across calendar years', () => {
  const sunday = Date.parse('2027-01-03T23:59:59.999Z')
  expect(growthReportWindow('week', sunday)).toEqual({ period: 'week', startAt: Date.parse('2026-12-28'), asOf: sunday })
  expect(growthReportWindow('month', sunday)).toEqual({ period: 'month', startAt: Date.parse('2026-12-05'), asOf: sunday })
  expect(growthReportWindow('day', sunday).startAt).toBe(Date.parse('2027-01-03'))
  expect(growthReportWindow('week', sunday + 1).startAt).toBe(sunday + 1)
})

it('requires admitted owner, a trusted request and current Desktop owner scope before reading', async () => {
  const readTasks = vi.fn(async () => undefined)
  const readMemory = vi.fn(() => undefined)
  const owner = vi.fn<() => string | undefined>().mockReturnValue('desktop-owner')
  const route = makeTaskBoardGrowthReportRoute(readTasks, owner, readMemory)
  expect((await request(route, 'period=week', { ownerPeer: false })).status).toBe(403)
  expect((await request(route, 'period=week', { remoteAddress: '192.0.2.1' })).status).toBe(403)
  expect((await request(route, 'period=week', { method: 'POST' })).status).toBe(403)
  expect((await request(route, 'period=week', { method: 'DELETE' })).status).toBe(405)
  expect((await request(route, 'period=week&period=day')).status).toBe(400)
  expect((await request(route, 'period=year')).status).toBe(400)
  owner.mockReturnValue(undefined)
  expect((await request(route)).status).toBe(403)
  expect(readTasks).not.toHaveBeenCalled()
  expect(readMemory).not.toHaveBeenCalled()
})

it('keeps available owner evidence on optional source failure and rechecks ownership before replying', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-06T01:02:03Z'))
  const window = growthReportWindow('week', Date.now())
  const tasks = { accepted: 2, needsWork: 1, firstAccepted: 1, firstReviewed: 3 }
  const owner = vi.fn<() => string | undefined>().mockReturnValue('desktop-owner')
  const readTasks = vi.fn(async (liveOwner, target) => {
    expect(liveOwner()).toBe('desktop-owner')
    expect(target).toEqual(window)
    return { report: { tasks }, isCurrent: () => true }
  })
  const readMemory = vi.fn(async () => { throw new Error('SQLite source unavailable') })
  const route = makeTaskBoardGrowthReportRoute(readTasks, owner, () => readMemory)
  expect(await request(route)).toEqual(expect.objectContaining({
    status: 200, headers: expect.objectContaining({ 'cache-control': 'no-store' }), body: {
      window, tasks, failureAttribution: [{ category: 'task-needs-work', count: 1 }], unavailable: ['memory'],
    },
  }))
  expect(readMemory).toHaveBeenCalledWith('desktop-owner', window)

  const changedOwnerRoute = makeTaskBoardGrowthReportRoute(readTasks, owner, () => async () => {
    owner.mockReturnValue('other-owner')
    return { report: { decisions: { confirmed: 3, dismissed: 0 } }, isCurrent: () => false }
  })
  expect(await request(changedOwnerRoute)).toMatchObject({ status: 403, body: { code: 'forbidden' } })
})

it('accepts the 30-day period and forwards the exact UTC window to both sources', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2027-01-03T23:59:59.999Z'))
  const readTasks = vi.fn(async () => undefined)
  const readMemory = vi.fn(async () => undefined)
  const route = makeTaskBoardGrowthReportRoute(readTasks, () => 'desktop-owner', () => readMemory)
  const window = growthReportWindow('month', Date.now())
  expect(await request(route, 'period=month')).toMatchObject({ status: 200, body: { window } })
  expect(readTasks).toHaveBeenCalledWith(expect.any(Function), window)
  expect(readMemory).toHaveBeenCalledWith('desktop-owner', window)
})

it('uses dated review evidence instead of assigning period totals to a day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-08T01:02:03Z'))
  const monday = { day: '2026-12-07', accepted: 1, needsWork: 0, confirmedMemories: 0, skillReused: 1 }
  const route = makeTaskBoardGrowthReportRoute(async () => ({ report: { trends: [monday] }, isCurrent: () => true }),
    () => 'desktop-owner', () => async () => ({
      report: { decisions: { confirmed: 3, dismissed: 0 }, dailyConfirmed: [{ day: monday.day, count: 3 }] },
      isCurrent: () => true,
    }))
  expect((await request(route)).body.trends).toEqual([{ ...monday, confirmedMemories: 3 }])
})

it('drops a source whose consent changed while the other source was reading', async () => {
  let active = true
  const tasks = { accepted: 2, needsWork: 0, firstAccepted: 1, firstReviewed: 1 }
  const memory = { decisions: { confirmed: 1, dismissed: 0 } }
  const route = makeTaskBoardGrowthReportRoute(async () => ({ report: { tasks }, isCurrent: () => active }),
    () => 'desktop-owner', () => async () => {
      active = false
      return { report: memory, isCurrent: () => true }
    })
  const output = await request(route)
  expect(output).toMatchObject({ status: 200, body: { memory } })
  expect(output.body.tasks).toBeUndefined()
})

it('includes only the automation counts authorized at reply time', async () => {
  let readable = true
  const automation = { succeeded: 1, failed: 2 }
  const readAutomation = vi.fn(() => readable ? automation : undefined)
  const readTasks = async () => ({ report: {}, isCurrent: () => true, readAutomation })
  const owner = () => 'desktop-owner'
  const route = makeTaskBoardGrowthReportRoute(readTasks, owner, () => async () => undefined)
  expect((await request(route)).body.automation).toEqual(automation)
  const revoked = makeTaskBoardGrowthReportRoute(readTasks, owner, () => async () => {
    readable = false
    return undefined
  })
  expect((await request(revoked)).body.automation).toBeUndefined()
  expect(readAutomation).toHaveBeenCalledTimes(2)
})
