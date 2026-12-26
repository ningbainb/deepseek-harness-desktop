import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ComposerAsideDock, ComposerDeliveryMenu, createAsideDrafts, registerComposerDelivery } from '../src/client/ComposerDeliveryMenu.tsx'
import { en, zh, type WebUIPluginsKey } from '../src/client/locales.ts'
import { openSessionAside } from '../src/client/SessionAside.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

function asideFixture(strict = false) {
  type Dock = Parameters<typeof ComposerAsideDock>[0]
  const drafts = createAsideDrafts()
  const focusComposer = vi.fn()
  const remember = vi.fn()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const dock = (id: string) => <ComposerAsideDock sessionId={id as Dock['sessionId']} drafts={drafts} t={key => en[key]}
    history={() => [{ role: 'user', text: 'prior context' }]} remember={remember} focusComposer={focusComposer} />
  const view = render(strict ? <StrictMode>{dock('a')}</StrictMode> : dock('a'))
  onTestFinished(() => { drafts.dispose() })
  function open(sessionId: string, mode: 'side' | 'btw', question = '', quote?: string) {
    let accepted = false
    act(() => { accepted = openSessionAside(sessionId, { mode, question, quote }) })
    return accepted
  }
  const input = () => screen.getByRole('textbox', { name: en['aside.question'] }) as HTMLTextAreaElement
  const close = () => fireEvent.click(screen.getByRole('button', { name: en['aside.close'] }))
  const ask = () => fireEvent.click(screen.getByRole('button', { name: en['aside.ask'] }))
  return { open, input, close, ask, remember, fetch, focusComposer, select: (id: string) => view.rerender(dock(id)) }
}

it('restores separate unsent drafts per conversation and mode after close, Escape and a session switch', () => {
  const f = asideFixture()
  expect(f.open('a', 'side')).toBe(true)
  fireEvent.change(f.input(), { target: { value: 'working draft' } })
  fireEvent.keyDown(f.input(), { key: 'Escape', isComposing: true, keyCode: 229 })
  expect(f.input().value).toBe('working draft')
  fireEvent.keyDown(f.input(), { key: 'Escape' })
  expect(f.focusComposer).toHaveBeenCalledOnce()
  expect(screen.queryByRole('region')).toBeNull()
  expect(f.open('a', 'btw')).toBe(true)
  expect(f.input().value).toBe('')
  fireEvent.change(f.input(), { target: { value: 'quick draft' } })
  f.close()
  expect(f.open('a', 'side')).toBe(true)
  expect(screen.getByRole('status').textContent).toBe(en['aside.restored'])
  expect(f.input().value).toBe('working draft')
  fireEvent.change(f.input(), { target: { value: 'edited before switch' } })
  f.select('b')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(f.open('b', 'side')).toBe(true)
  expect(f.input().value).toBe('')
  f.select('a')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(f.open('a', 'side')).toBe(true)
  expect(f.input().value).toBe('edited before switch')
  fireEvent.click(screen.getByRole('button', { name: en['aside.clearDraft'] }))
  expect(document.activeElement).toBe(f.input())
  f.close()
  expect(f.open('a', 'side')).toBe(true)
  expect(f.input().value).toBe('')
  f.close()
  expect(f.open('a', 'btw')).toBe(true)
  expect(f.input().value).toBe('quick draft')
  expect(f.fetch).not.toHaveBeenCalled()
})

it('does not recover an earlier cleared question after a Strict Mode effect remount', () => {
  const f = asideFixture(true)
  expect(f.open('a', 'side', 'earlier', 'original quote')).toBe(true)
  fireEvent.change(f.input(), { target: { value: 'newer' } })
  f.close()
  expect(f.open('a', 'side')).toBe(true)
  expect(f.input().value).toBe('newer')
  fireEvent.click(screen.getByRole('button', { name: en['aside.clearDraft'] }))
  expect(f.open('a', 'side', 'fresh question')).toBe(true)
  expect(f.input().value).toBe('fresh question')
  expect(document.querySelector('[data-dsh-aside-quote]')).toBeNull()
})

it('refuses a new command or selection instead of merging it into a saved draft', () => {
  const f = asideFixture()
  expect(f.open('a', 'side', 'original', 'attached passage')).toBe(true)
  f.close()
  expect(f.open('a', 'side', 'different', 'unrelated passage')).toBe(false)
  expect(f.input().value).toBe('original')
  expect(screen.getByText('attached passage')).toBeTruthy()
  expect(screen.queryByText('unrelated passage')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe(en['aside.finishDraft'])
  fireEvent.click(screen.getByRole('button', { name: en['aside.removeQuote'] }))
  f.close()
  expect(f.open('a', 'side', '', 'unrelated passage')).toBe(false)
  expect(f.input().value).toBe('original')
  expect(document.querySelector('[data-dsh-aside-quote]')).toBeNull()
  expect(f.fetch).not.toHaveBeenCalled()
})

it('preserves privacy review and the question-only decision, and forgets the draft on success', async () => {
  const f = asideFixture()
  f.fetch.mockResolvedValueOnce(Response.json({ code: 'aside-privacy-review' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ text: 'answer' }))
  f.open('a', 'side', 'my question', 'sensitive passage')
  f.ask()
  expect((await screen.findByRole('alert')).textContent).toBe(en['aside.review'])
  fireEvent.click(screen.getByRole('checkbox'))
  f.close()
  f.open('a', 'side')
  expect(f.fetch).toHaveBeenCalledOnce()
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  expect(screen.queryByText('sensitive passage')).toBeNull()
  f.ask()
  await screen.findByText('answer')
  expect(JSON.parse(f.fetch.mock.calls[1]![1].body)).toEqual({
    sessionId: 'a', mode: 'side', question: 'my question', context: 'question-only', history: [],
  })
  f.close()
  f.open('a', 'side')
  expect(f.input().value).toBe('')
  expect(screen.queryByRole('button', { name: en['aside.clearDraft'] })).toBeNull()
})

it('aborts a dismissed request before a late answer can replace the reopened draft', async () => {
  const f = asideFixture()
  let finish!: (response: Response) => void
  f.fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
  f.open('a', 'side', 'pending')
  f.ask()
  const signal = f.fetch.mock.calls[0]![1].signal
  f.close()
  expect(signal.aborted).toBe(true)
  f.open('a', 'side')
  fireEvent.change(f.input(), { target: { value: 'revised' } })
  await act(async () => { finish(Response.json({ text: 'late response' })) })
  expect(f.input().value).toBe('revised')
  expect(f.remember).not.toHaveBeenCalled()
  expect(f.fetch).toHaveBeenCalledOnce()
})

it('bounds retained drafts to the current renderer, evicts old entries and drops them on teardown', () => {
  vi.useFakeTimers()
  const book = createAsideDrafts()
  const draft = { question: 'private', quote: undefined, onlyQuestion: false, error: undefined }
  for (let i = 0; i < 17; i++) book.keep(String(i), 'side', draft)
  expect(book.take('0', 'side')).toBeUndefined()
  expect(book.take('1', 'side')).toEqual(draft)
  expect(createAsideDrafts().take('2', 'side')).toBeUndefined()
  vi.advanceTimersByTime(20 * 60_000)
  expect(book.take('2', 'side')).toBeUndefined()
  book.keep('3', 'btw', draft)
  book.dispose()
  book.keep('3', 'btw', draft)
  expect(book.take('3', 'btw')).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves a request for the visible composer when the SDK keeps a hidden fallback mounted', async () => {
  type Dock = Parameters<typeof ComposerAsideDock>[0]
  const props: Dock = { sessionId: 's' as Dock['sessionId'], t: key => en[key], history: () => [],
    remember: () => {}, focusComposer: () => {} }
  const view = render(<div hidden><ComposerAsideDock {...props} /></div>)
  const ask = () => openSessionAside('s', { mode: 'side', question: 'from companion' })
  expect(ask()).toBe(false)
  view.rerender(<><div hidden><ComposerAsideDock {...props} /></div><ComposerAsideDock {...props} /></>)
  await act(async () => { expect(ask()).toBe(true) })
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('from companion')
  expect(view.container.querySelector('[hidden] textarea')).toBeNull()
})

it('opens the native composer menu from the keyboard and only dispatches available delivery actions', async () => {
  const send = vi.fn()
  function menu(running: boolean) {
    // The selector reads the session projection's running flag.
    type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
    const useSession = (() => running) as Slot['useSession']
    const sessionId = 'a' as Slot['sessionId']
    return <ComposerDeliveryMenu sessionId={sessionId} useSession={useSession} useAccess={() => true} t={key => en[key]}
      send={send} notifyUnavailable={() => {}} />
  }
  const view = render(menu(false))
  const trigger = screen.getByRole('button', { name: en.sendMode })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  expect(await screen.findByRole('menuitem', { name: en.sendBtw })).toBeTruthy()
  expect(screen.getAllByRole('menuitem')).toHaveLength(1)
  expect(screen.queryByRole('menuitem', { name: en.sendSteer })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: en.sendInterruptUnavailable })).toBeNull()
  expect(send).not.toHaveBeenCalled()
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)

  view.rerender(menu(true))
  fireEvent.click(trigger)
  expect(await screen.findByRole('menuitem', { name: en.sendQueued })).toBeTruthy()
  expect(screen.getAllByRole('menuitem')).toHaveLength(3)
  expect(screen.queryByRole('menuitem', { name: en.sendInterruptUnavailable })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: en.sendQueued }))
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: en.sendSteer }))
  expect(send.mock.calls).toEqual([['queue'], ['steer']])
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  view.rerender(menu(false))
  expect(screen.queryByRole('menuitem', { name: en.sendSteer })).toBeNull()
  expect(screen.getAllByRole('menuitem')).toHaveLength(1)
})

it('withdraws prompt actions when the SDK denies session/prompt and leaves the side question available', () => {
  type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
  const send = vi.fn()
  const menu = (allowed: boolean) => <ComposerDeliveryMenu sessionId={'a' as Slot['sessionId']} useSession={(() => true) as Slot['useSession']}
    useAccess={action => action !== 'session/prompt' || allowed} t={key => en[key]} send={send} notifyUnavailable={() => {}} />
  const view = render(menu(true))
  fireEvent.click(screen.getByRole('button', { name: en.sendMode }))
  expect(screen.getAllByRole('menuitem')).toHaveLength(3)
  view.rerender(menu(false))
  expect(screen.queryByRole('menuitem', { name: en.sendQueued })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: en.sendSteer })).toBeNull()
  expect(screen.getByRole('menuitem', { name: en.sendBtw })).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
})

it.each(['ended', 'blocked', 'rebound', 'background'])('rechecks a menu action before dispatch during a session transition (%s)', change => {
  type Entry = { inject(id: string): { send(mode: 'queue' | 'steer'): void } }
  const register = vi.fn((_entry: Entry) => () => {})
  const submit = vi.fn()
  let running = true
  let editable = true
  let visible = true
  let binding = { sessionId: 'a', ctx: {}, session: { getSnapshot: () => ({ running }) } }
  const dispose = registerComposerDelivery({
    locale: { bind: () => (key: WebUIPluginsKey) => en[key] },
    slots: { inject: (_slot: string, install: () => unknown) => install(), register },
    sessions: {
      scope: () => binding.ctx, binding: () => binding,
      retainInfo: () => ({ getSnapshot: () => ({
        retainedBy: visible ? { mainView: 1 } : { recentViews: 1 },
        retainedFacets: visible ? { conversation: 1 } : undefined,
      }) }),
    },
    conversation: { input: { for: () => ({ submit, canInsertReferences: () => editable }) } },
  } as unknown as Parameters<typeof registerComposerDelivery>[0])
  onTestFinished(dispose)
  const [entry] = register.mock.calls[0]!
  const menu = entry.inject('a')
  menu.send('queue')
  expect(submit).toHaveBeenCalledExactlyOnceWith('queue', 'click')
  if (change === 'ended') running = false
  if (change === 'blocked') editable = false
  if (change === 'rebound') binding = { ...binding, ctx: {} }
  if (change === 'background') visible = false
  menu.send('steer')
  expect(submit).toHaveBeenCalledOnce()
})

it('subscribes the composer slot to the DSH locale and retranslates an open question without losing its draft', async () => {
  const register = vi.fn()
  registerComposerDelivery({ locale: { bind: () => (key: WebUIPluginsKey) => en[key] }, slots: {
    inject: (_slot: string, install: () => unknown) => install(), register,
  } } as unknown as Parameters<typeof registerComposerDelivery>[0])
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ locale: 'web-ui-plugins' }), ComposerDeliveryMenu)

  expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: 'conversation.input.dock', locale: 'web-ui-plugins' }), ComposerAsideDock)
  type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
  const props = {
    sessionId: 'a' as Slot['sessionId'], useSession: (() => false) as Slot['useSession'], useAccess: () => true,
    send: () => {}, notifyUnavailable: () => {},
  }
  function composer(dict: Record<WebUIPluginsKey, string>) {
    return <><ComposerAsideDock sessionId={props.sessionId} t={key => dict[key]}
      history={() => []} remember={() => {}} focusComposer={() => {}} />
      <ComposerDeliveryMenu {...props} t={key => dict[key]} /></>
  }
  const view = render(composer(en))
  fireEvent.click(screen.getByRole('button', { name: en.sideAction }))
  expect(await screen.findByRole('region', { name: en.sendSide })).toBeTruthy()
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['aside.close'] }))
  fireEvent.click(screen.getByRole('button', { name: en.sendMode }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en.sendBtw }))
  const question = await screen.findByRole('textbox', { name: en['aside.question'] })
  expect(screen.getByRole('region', { name: en.sendBtw })).toBeTruthy()
  fireEvent.change(question, { target: { value: 'unfinished question' } })
  view.rerender(composer(zh))
  expect(screen.getByRole('region', { name: zh.sendBtw })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: zh['aside.question'] })).toBe(question)
  expect((question as HTMLTextAreaElement).value).toBe('unfinished question')
  expect(screen.getByRole('button', { name: zh['aside.ask'] })).toBeTruthy()
  expect(screen.getByRole('button', { name: zh['aside.close'] })).toBeTruthy()
})
