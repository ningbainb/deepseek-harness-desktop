import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { apply } from '../src/client/index.ts'
import { mountBoard } from '../src/client/board-mount.tsx'
import { PersistenceNotice } from '../src/client/board/PersistenceNotice.tsx'
import { TASK_BOARD_API_PATH } from '../src/client/host-store.ts'
import { TASK_BOARD_V3_API_PATH } from '../src/client/v3-host-store.ts'
import { TASK_BOARD_SCHEDULER_STATUS_PATH } from '../src/client/host-scheduler.ts'
import { createLedgerDocumentV2 } from '../src/core/store.ts'
import { createLedgerDocumentV3 } from '../src/core/store-v3.ts'
import { createTask, withSchedule } from '../src/core/tasks.ts'

vi.mock('../src/client/sidebar-entry.ts', () => ({ mountSidebarEntry: () => () => {} }))
vi.mock('../src/client/board-mount.tsx', () => ({ mountBoard: vi.fn(() => () => {}) }))

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

/** A migration retains the v2 file even after the v3 user deletes its task. */
function start(firstRead: () => Response, failLegacyReload = false) {
  const now = Date.UTC(2026, 10, 5, 10, 0, 5)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const due = Math.floor(now / 60_000) * 60_000
  const stale = withSchedule(createTask({ title: 'Old', description: '', prompt: 'old task' }, due, 'old'),
    { enabled: true, cron: '* * * * *', nextRunAt: due }, due)
  const prompt = vi.fn(async () => ({ ok: true }))
  const create = vi.fn(async () => 's')
  const subscribe = () => () => {}
  const listeners = new Set<() => void>()
  const watch = (listener: () => void) => {
    const key = () => listener()
    listeners.add(key)
    return () => { listeners.delete(key) }
  }
  const releasedWith: number[] = []
  const sessions = {
    list: { getSnapshot: () => ({ phase: 'ready', byId: {}, ids: [] }), subscribe }, create,
    retain: () => ({
      ready: Promise.resolve(), release: () => { releasedWith.push(listeners.size) },
      binding: {
        session: { rename: async () => {}, prompt, getSnapshot: () => ({ running: false }), subscribe: watch },
        eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: watch },
      },
    }),
  }
  const requests: string[] = []
  let legacyReads = 0
  const read = vi.fn().mockImplementationOnce(firstRead)
    .mockImplementation(() => Response.json(createLedgerDocumentV3({ revision: 3, updatedAt: now, tasks: [] })))
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push((init?.method ?? 'GET') + ' ' + url)
    if (url === TASK_BOARD_V3_API_PATH) return read()
    if (url === TASK_BOARD_API_PATH) {
      if (failLegacyReload && ++legacyReads === 2) throw new Error('legacy reload interrupted')
      return Response.json(createLedgerDocumentV2([stale], 1, now))
    }
    if (url === TASK_BOARD_SCHEDULER_STATUS_PATH) return Response.json({ available: false })
    throw new Error('Unexpected route')
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: 'en' } }))
  vi.stubGlobal('localStorage', { getItem: () => null })
  const scope = { getSnapshot: () => ({ status: 'ready', value: { enabled: true } }), subscribe }
  apply({
    effect: (setup: () => () => void) => { cleanup.push(setup()) },
    get: (name: string) => name === 'sessions' ? sessions : { bind: () => scope },
    locale: { register: subscribe }, provide: subscribe,
    slots: { inject: (_slot: string, register: () => void) => { register(); return () => {} }, register: () => {} },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws', sessionIds: [] }] }), subscribe } },
  } as unknown as Parameters<typeof apply>[0])
  return { requests, create, prompt, listeners, releasedWith }
}

it.each(['offline', 'unavailable', 'invalid'])('never schedules the retained v2 ledger after a failed v3 read (%s)', async failure => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { requests, create, prompt } = start(() => {
    if (failure === 'offline') throw new Error('offline')
    return failure === 'invalid' ? Response.json({}) : new Response(null, { status: 503 })
  })
  await vi.waitFor(() => expect(mountBoard).toHaveBeenCalledOnce())
  const controller = vi.mocked(mountBoard).mock.calls[0]![0]
  expect(prompt).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(requests).toEqual(['GET ' + TASK_BOARD_V3_API_PATH])
  expect(controller.getSnapshot().persistence).toBe('error')
  const notice = renderToStaticMarkup(createElement(PersistenceNotice, { controller, status: controller.getSnapshot().persistence }))
  expect(notice).toContain('role="alert"')
  expect(notice).toContain('Retry loading')
  expect(log).toHaveBeenCalledOnce()
  expect(await controller.retryPersistence()).toBe(true)
  expect(controller.getSnapshot()).toMatchObject({ persistence: 'saved', tasks: [] })
  expect(requests).toEqual(['GET ' + TASK_BOARD_V3_API_PATH, 'GET ' + TASK_BOARD_V3_API_PATH])
})

it('keeps the board and waits for an explicit read after a legacy reload fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { requests, prompt } = start(() => new Response(null, { status: 404 }), true)
  await vi.waitFor(() => expect(mountBoard).toHaveBeenCalledOnce())
  const controller = vi.mocked(mountBoard).mock.calls[0]![0]
  expect(requests.filter(path => path === 'GET ' + TASK_BOARD_V3_API_PATH)).toHaveLength(1)
  expect(controller.getSnapshot().persistence).toBe('error')
  expect(log).toHaveBeenCalledOnce()
  expect(prompt).not.toHaveBeenCalled()
  expect(await controller.retryPersistence()).toBe(true)
  expect(controller.getSnapshot().tasks.map(task => task.id)).toEqual(['old'])
})

it('keeps legacy scheduling when the Host has no v3 route', async () => {
  const { create, prompt } = start(() => new Response(null, { status: 404 }))
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(create).toHaveBeenCalledOnce()
  expect(mountBoard).toHaveBeenCalledOnce()
})

it('detaches both observers before releasing the session on plugin unload', async () => {
  const { prompt, listeners, releasedWith } = start(() => new Response(null, { status: 404 }))
  await vi.waitFor(() => expect(listeners.size).toBe(2))
  for (const dispose of cleanup.splice(0).reverse()) dispose()
  expect(releasedWith).toEqual([0])
  expect(listeners.size).toBe(0)
  expect(prompt).toHaveBeenCalledOnce()
})
