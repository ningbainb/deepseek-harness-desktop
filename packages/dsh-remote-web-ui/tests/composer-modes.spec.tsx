// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DeliveryControls } from '../src/mobile/views/DeliveryControls.tsx'
import { foldEvents } from '../src/mobile/messages.ts'
import { createAsideAnswer } from '../src/session-aside.ts'
import { openSessionAside, parseAsideCommand } from '../src/client/SessionAside.tsx'
import type { MobileApiProxy } from '../src/mobile-contract.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it.each([false, true])('honors the mobile Enter-to-send preference (%s) inside the native aside sheet', async enterToSend => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const questions: string[] = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const req = JSON.parse(String(opts.body))
    if (req.method === 'session.aside') questions.push(req.payload.question)
    const value = req.method === 'session.queue' ? { running: false, total: 0, items: [] } : { text: 'phone reply' }
    return Response.json({ type: 'server-response', rpcId: req.rpcId, result: { ok: true, value } })
  })
  render(<DeliveryControls sessionId="phone" mode="queue" onChange={() => {}} enterToSend={enterToSend} />)
  await act(async () => { openSessionAside('phone', { mode: 'side', question: 'first draft' }) })
  const input = await screen.findByRole('textbox') as HTMLTextAreaElement
  expect(screen.getByRole('dialog').hasAttribute('open')).toBe(true)
  fireEvent.change(input, { target: { value: 'edited draft' } })
  await act(async () => { expect(openSessionAside('phone', { mode: 'btw', question: 'replacement' })).toBe(false) })
  expect(input.value).toBe('edited draft')
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(questions).toEqual([])
  fireEvent.keyDown(input, { key: 'Enter' })
  if (!enterToSend) {
    expect(questions).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /^(Ask|提问)$/ }))
  }
  await screen.findByText('phone reply')
  expect(questions).toEqual(['edited draft'])
})
it('opens a typed phone command only in its own session and retains the question on a provider refusal', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const methods: string[] = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const req = JSON.parse(String(opts.body))
    methods.push(req.method)
    return Response.json({ type: 'server-response', rpcId: req.rpcId, result: req.method === 'session.queue'
      ? { ok: true, value: { running: true, total: 0, items: [] } }
      : { ok: false, error: { code: 'unavailable', message: 'model unavailable' } } })
  })
  render(<DeliveryControls key="a" sessionId="a" mode="queue" onChange={() => {}} />)
  const request = parseAsideCommand('/btw   private question')!
  expect(openSessionAside('b', request)).toBe(false)
  await act(async () => { expect(openSessionAside('a', request)).toBe(true) })
  const question = await screen.findByRole('textbox') as HTMLTextAreaElement
  expect(question.value).toBe('private question')
  fireEvent.click(screen.getByRole('button', { name: /^(Ask|提问)$/ }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/provider|模型/)
  expect(question.value).toBe('private question')
  expect(methods).toEqual(['session.queue', 'session.aside'])
})
it('uses Host queue state for steering and applies withdrawal to the exact occurrence', async () => {
  const calls: { method: string; payload: unknown }[] = []
  let queued = true
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const req = JSON.parse(String(options.body))
    calls.push({ method: req.method, payload: req.payload })
    if (req.method === 'session.updateQueue') queued = false
    const items = queued ? [{ id: 'item-1', text: 'first follow-up', placement: 'queued' }] : []
    const value = req.method === 'session.queue' ? { total: items.length, running: true, items } : { accepted: true }
    return Response.json({ type: 'server-response', rpcId: req.rpcId, result: { ok: true, value } })
  })
  const change = vi.fn()
  render(<DeliveryControls sessionId="s1" mode="queue" onChange={change} />)
  await screen.findByText('first follow-up')
  expect((screen.getByRole('option', { name: /Steer|插话/ }) as HTMLOptionElement).disabled).toBe(false)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'steer' } })
  expect(change).toHaveBeenCalledWith('steer')
  await act(async () => { fireEvent.click(screen.getByText(/^(Withdraw|撤回)$/)) })
  await waitFor(() => expect(screen.queryByText('first follow-up')).toBeNull())
  expect(calls.map(row => row.method)).toEqual(['session.queue', 'session.updateQueue', 'session.queue'])
  expect(calls[1]?.payload).toEqual({ sessionId: 's1', itemId: 'item-1', action: { kind: 'remove' } })
})

it('shows file names without a local path or a sensitive attachment reference', () => {
  const rows = foldEvents([{ seq: 2, type: 'user/message', time: 1, data: { id: 'u',
    content: [{ type: 'image', attachment: { name: 'private/sub/scan.png', attachmentId: 'secret-ref' } }] } }])
  expect(rows[0]?.attachments).toEqual([{ type: 'image', name: 'scan.png' }])
  expect(JSON.stringify(rows)).not.toMatch(/private|secret-ref/)
})

it('sends the preceding Side exchange to the model after reopening, isolates BTW and a second session', async () => {
  // jsdom has no top layer. Electron E2E exercises the actual native dialog.
  const prototype = HTMLDialogElement.prototype
  if (!prototype.showModal) prototype.showModal = function () { this.open = true }
  if (!prototype.close) prototype.close = function () { this.open = false }
  const modelInputs: { question: string; history: { role: string; text: string }[] }[] = []
  const answer = createAsideAnswer({ sessions: {
    history: async () => ({ result: { ok: true, value: { events: [] } } }),
    models: async () => ({ result: { ok: true, value: { routable: true, current: { provider: 'p', model: 'm' } } } }),
  } } as unknown as MobileApiProxy, () => async function* (options) {
    const part = options.messages[0]?.content[0]
    if (part?.type !== 'text') throw new Error('missing question')
    modelInputs.push(JSON.parse(part.text))
    yield { type: 'text-delta', index: 0, text: `reply-${modelInputs.length}` }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, (_selection, texts) => texts)
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const req = JSON.parse(String(opts.body))
    const value = req.method === 'session.aside'
      ? await answer(req.payload, opts.signal!, () => true)
      : { running: true, total: 0, items: [] }
    return Response.json({ type: 'server-response', rpcId: req.rpcId, result: { ok: true, value } })
  })
  function controls(id: string) { return <DeliveryControls key={id} sessionId={id} mode="queue" onChange={() => {}} /> }
  const view = render(controls('first'))
  async function ask(mode: 'btw' | 'side', question: string, reply: string) {
    fireEvent.change(screen.getByRole('combobox'), { target: { value: mode } })
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: question } })
    fireEvent.click(screen.getByRole('button', { name: /^(Ask|提问)$/ }))
    await screen.findByText(reply)
    fireEvent.click(screen.getByRole('button', { name: /^(Close|关闭)$/ }))
  }
  await ask('side', 'first topic', 'reply-1')
  await ask('side', 'follow up', 'reply-2')
  await ask('btw', 'quick', 'reply-3')
  view.rerender(controls('second'))
  await ask('side', 'fresh topic', 'reply-4')
  expect(modelInputs.map(value => value.history)).toEqual([
    [], [{ role: 'user', text: 'first topic' }, { role: 'assistant', text: 'reply-1' }], [], [],
  ])
})


it('keeps the draft after a Host privacy hold and retries explicitly without earlier context', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const inputs: Array<{ question: string; history: unknown[]; context?: string }> = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const req = JSON.parse(String(opts.body))
    let result
    if (req.method === 'session.queue') result = { ok: true, value: { running: false, total: 0, items: [] } }
    else {
      inputs.push(req.payload)
      result = inputs.length === 1
        ? { ok: false, error: { code: 'aside-privacy-review', message: 'resource is unavailable' } }
        : { ok: true, value: { text: 'clean answer' } }
    }
    return Response.json({ type: 'server-response', rpcId: req.rpcId, result })
  })
  render(<DeliveryControls sessionId="s" mode="queue" onChange={() => {}} />)
  await act(async () => { openSessionAside('s', { mode: 'side', question: 'original question' }) })
  const question = await screen.findByRole('textbox') as HTMLTextAreaElement
  fireEvent.click(screen.getByRole('button', { name: /^(Ask|提问)$/ }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/Privacy checks|隐私检查/)
  expect(question.value).toBe('original question')
  fireEvent.click(screen.getByRole('checkbox', { name: /Use only my current question|仅使用当前问题/ }))
  fireEvent.change(question, { target: { value: 'edited question' } })
  fireEvent.click(screen.getByRole('button', { name: /^(Ask|提问)$/ }))
  await screen.findByText('clean answer')
  expect(inputs).toHaveLength(2)
  expect(inputs[1]).toMatchObject({ question: 'edited question', history: [], context: 'question-only' })
})
