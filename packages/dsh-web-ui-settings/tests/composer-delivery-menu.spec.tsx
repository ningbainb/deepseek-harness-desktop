import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposerAsideDock, ComposerDeliveryMenu, registerComposerDelivery } from '../src/client/ComposerDeliveryMenu.tsx'
import { en, zh, type WebUIPluginsKey } from '../src/client/locales.ts'
import { openSessionAside } from '../src/client/SessionAside.tsx'

afterEach(cleanup)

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
    return <ComposerDeliveryMenu sessionId={sessionId} useSession={useSession} t={key => en[key]}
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

it('subscribes the composer slot to the DSH locale and retranslates an open question without losing its draft', async () => {
  const register = vi.fn()
  registerComposerDelivery({ locale: { bind: () => (key: WebUIPluginsKey) => en[key] }, slots: {
    inject: (_slot: string, install: () => unknown) => install(), register,
  } } as unknown as Parameters<typeof registerComposerDelivery>[0])
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ locale: 'web-ui-plugins' }), ComposerDeliveryMenu)

  expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: 'conversation.input.dock', locale: 'web-ui-plugins' }), ComposerAsideDock)
  type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
  const props = {
    sessionId: 'a' as Slot['sessionId'], useSession: (() => false) as Slot['useSession'],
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
