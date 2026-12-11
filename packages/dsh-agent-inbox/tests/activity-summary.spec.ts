import { afterEach, expect, it, vi } from 'vitest'
import { groupActivity, observeActivityHints, summarizeSources } from '../src/client/activity-summary.ts'
import type { ActivityStatus } from '../src/workbench/types.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('counts and filters a snapshot in one pass without changing the order', () => {
  const statuses: ActivityStatus[] = ['running', 'failed', 'completed', 'approval', 'question', 'blocked', 'interrupted', 'completed']
  let reads = 0
  const rows = statuses.map((status, i) => ({
    eventId: String(i), hostId: 'host', sessionId: 'session', eventType: 'task/run', timestamp: i,
    get status() { reads++; return status },
  }))
  const groups = groupActivity(rows)
  expect(groups.all).toBe(rows)
  expect(groups.attention.map(row => row.eventId)).toEqual(['1', '3', '4', '5', '6'])
  expect(groups.deliveries.map(row => row.eventId)).toEqual(['2', '7'])
  expect(reads).toBe(rows.length)
})

it('links a single task workflow directly and routes other approval sets to the banner', () => {
  expect(summarizeSources({}, { mode: 'active', followUpTasks: ['task-a', 'task-b'] }).followUp).toBe('task-a')
  expect(summarizeSources({}, { mode: 'paused', followUpTasks: ['task-a'] }).followUp).toBeUndefined()
  const hints = (...ids: string[]) => summarizeSources({
    ok: true, pendingApprovals: ids.map(workflowId => ({ workflowId, approvalId: 'private' })),
  })
  expect(hints('task:build-1').approvalTarget).toEqual({ openApprovals: true, taskId: 'build-1' })
  expect(hints('task:a', 'task:b')).toMatchObject({ approvals: 2 })
  expect(hints('task:a', 'task:b').approvalTarget).toEqual({ openApprovals: true })
  expect(hints('task:').approvalTarget).toEqual({ openApprovals: true })
  expect(hints('pilot:a').approvalTarget).toEqual({ openApprovals: true })
  expect(summarizeSources(undefined, { mode: 'off', rhythms: [{}], repeatedTasks: [{ skillOpportunity: true }] }))
    .toMatchObject({ schedules: 0, skills: 0, approvals: 0 })
})

it('refreshes visible companion sources on focus, coalesces events and aborts on hide or unmount', async () => {
  const tab = Object.assign(new EventTarget(), { hidden: false })
  const browser = new EventTarget()
  const signals: AbortSignal[] = []
  const fetchSource = vi.fn(async (path: string, options: RequestInit) => {
    signals.push(options.signal!)
    if (path.endsWith('/workflows')) return new Response(null, { status: 404 })
    return Response.json({ mode: 'active', rhythms: [{}], repeatedTasks: [{ skillOpportunity: true }, {}] })
  })
  vi.stubGlobal('document', tab)
  vi.stubGlobal('window', browser)
  vi.stubGlobal('fetch', fetchSource)
  const changed = vi.fn()
  const stop = observeActivityHints(changed)
  expect(fetchSource).toHaveBeenCalledTimes(2)
  tab.hidden = true
  tab.dispatchEvent(new Event('visibilitychange'))
  expect(signals.every(signal => signal.aborted)).toBe(true)
  browser.dispatchEvent(new Event('focus'))
  expect(fetchSource).toHaveBeenCalledTimes(2)
  tab.hidden = false
  tab.dispatchEvent(new Event('visibilitychange'))
  browser.dispatchEvent(new Event('focus'))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ schedules: 1, skills: 1, approvals: 0 }))
  expect(fetchSource).toHaveBeenCalledTimes(4)
  browser.dispatchEvent(new Event('focus'))
  stop()
  expect(signals[4].aborted).toBe(true)
  browser.dispatchEvent(new Event('focus'))
  tab.dispatchEvent(new Event('visibilitychange'))
  expect(fetchSource).toHaveBeenCalledTimes(6)
  await new Promise(resolve => setImmediate(resolve))
  expect(changed).toHaveBeenCalledOnce()
})
