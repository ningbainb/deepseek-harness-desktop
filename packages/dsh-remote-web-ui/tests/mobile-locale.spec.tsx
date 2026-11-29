// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatView } from '../src/mobile/views/ChatView.tsx'
import { App } from '../src/mobile/views/App.tsx'
import { DeliveryControls } from '../src/mobile/views/DeliveryControls.tsx'
import { ImagePicker } from '../src/mobile/views/ImagePicker.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function browser(languages: string[]) {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(languages[0]!)
  return vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
}

function mobileRpc() {
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const { rpcId, method } = JSON.parse(String(options.body))
    const responses: Record<string, unknown> = {
      'workspace.list': { items: [] },
      'session.queue': { running: false, total: 0, items: [] },
      'session.history': { events: [], hasMore: false },
      'session.models': { current: { provider: 'p', model: '测试模型' }, groups: [], failures: [] },
      'mobile.preferences': { mobileEnterToSend: true },
    }
    const value = responses[method]
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
  })
}

it('uses the same browser language for the workspace, theme and activity entry, and follows a language change', async () => {
  const choices = browser(['en-GB'])
  mobileRpc()
  render(<App />)
  expect(await screen.findByText('No workspaces')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Task activity' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeTruthy()
  expect(document.documentElement.lang).toBe('en')
  choices.mockReturnValue(['fr-FR', 'zh-TW', 'en-GB'])
  act(() => { window.dispatchEvent(new Event('languagechange')) })
  expect(await screen.findByText('暂无工作区')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '工作区' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '任务动态' })).toBeTruthy()
  expect(document.documentElement.lang).toBe('zh')
})

it('uses the SDK English fallback consistently for an unsupported browser language', async () => {
  browser(['fr-FR'])
  mobileRpc()
  render(<><DeliveryControls sessionId="s" mode="queue" onChange={() => {}} />
    <ImagePicker images={[]} change={() => {}} loading={() => {}} disabled={false} /></>)
  expect(await screen.findByRole('combobox', { name: 'Send mode' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Add images' })).toBeTruthy()
})

it('translates English chat controls and preserves labels supplied by the session and provider', async () => {
  browser(['en-US'])
  mobileRpc()
  render(<ChatView session={{ sessionId: 's', title: '项目审阅', updatedAt: 1, running: false, blank: false }} onBack={() => {}} />)
  expect(await screen.findByText('No messages yet. Send a message to begin.')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '项目审阅' })).toBeTruthy()
  expect(await screen.findByRole('button', { name: /Model.*测试模型/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Send mode' })).toBeTruthy()
})
