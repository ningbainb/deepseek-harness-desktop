// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '../src/mobile/views/App.tsx'

const workspaces = [{ workspaceId: 'ws', title: 'Workspace', path: '/demo', sessionIds: ['one', 'two'] }]
const rows = ['one', 'two'].map(id => ({
  hostId: 'local', sessionId: id, eventId: id, eventType: 'turn/start',
  status: 'running', title: 'Task ' + id, timestamp: 1,
}))

async function showActivity() {
  vi.stubGlobal('EventSource', class { close() {} })
  const lookups: { signal?: AbortSignal | null; reply(value: typeof workspaces): void; fail(): void }[] = []
  let deferWorkspaceReads = false
  const chatReads: string[] = []
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const { method, payload, rpcId } = JSON.parse(String(options.body))
    const result = (value: unknown) => Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
    switch (method) {
      case 'workspace.list':
        if (!deferWorkspaceReads) return result({items: workspaces})
        // Deliver even after abort to exercise stale responses from a carrier already reading its body.
        return new Promise<Response>((resolve, reject) => lookups.push({
          signal: options.signal ?? null, reply: items => resolve(result({ items })), fail: () => reject(Error('offline')),
        }))
      case 'workbench.read':
        if (!payload.cursor) return result({ host: { name: 'Local' }, cursor: 'cursor', rows })
        return new Promise<Response>((_, reject) => options.signal?.addEventListener('abort', () => reject(Error('closed')), { once: true }))
      case 'session.history': chatReads.push(payload.sessionId); return result({ events: [], hasMore: false })
      case 'session.queue': return result({ items: [], total: 0, running: false })
      case 'mobile.preferences': return result({ mobileEnterToSend: true })
      case 'session.models': return result({ current: {provider: 'local', model: 'Model'}, groups: [], failures: [] })
      default: throw Error('Unexpected method ' + method)
    }
  })
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Task activity' }))
  await screen.findByRole('button', { name: /^Task one/ })
  deferWorkspaceReads = true
  return {
    chatReads, lookups,
    resumeRoster() { deferWorkspaceReads = false },
    pick(which: 'one' | 'two') { fireEvent.click(screen.getByRole('button', { name: new RegExp('^Task ' + which) })) },
  }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps the workspace open when an old activity lookup arrives after Back', async () => {
  const nav = await showActivity()
  nav.pick('one')
  nav.resumeRoster()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await screen.findByRole('heading', { name: 'Workspaces' })
  await act(async () => nav.lookups[0]!.reply(workspaces))
  expect(screen.queryByRole('heading', { name: 'Workspaces' })).toBeTruthy()
  expect(nav.chatReads).toEqual([])
  expect(nav.lookups[0]!.signal?.aborted).toBe(true)
})

it('opens only the latest chosen task when two workspace lookups finish out of order', async () => {
  const nav = await showActivity()
  nav.pick('one')
  nav.pick('two')
  await act(async () => nav.lookups[1]!.reply(workspaces))
  await screen.findByRole('heading', { name: 'Task two' })
  await act(async () => nav.lookups[0]!.reply(workspaces))
  expect(screen.queryByRole('heading', { name: 'Task two' })).toBeTruthy()
  expect(nav.chatReads).toEqual(['two'])
  expect(nav.lookups[0]!.signal?.aborted).toBe(true)
})

it('shows only a current lookup failure and lets a fresh selection succeed', async () => {
  const nav = await showActivity()
  nav.pick('one')
  nav.pick('two')
  await act(async () => nav.lookups[0]!.fail())
  expect(screen.queryByText('Unavailable. Reconnecting…')).toBeNull()
  await act(async () => nav.lookups[1]!.reply([]))
  expect(await screen.findByText('Unavailable. Reconnecting…')).toBeTruthy()
  nav.pick('two')
  await act(async () => nav.lookups[2]!.reply(workspaces))
  expect(await screen.findByRole('heading', { name: 'Task two' })).toBeTruthy()
  expect(nav.chatReads).toEqual(['two'])
})
