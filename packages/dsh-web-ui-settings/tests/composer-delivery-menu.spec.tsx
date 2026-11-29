import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposerDeliveryMenu, registerComposerDelivery } from '../src/client/ComposerDeliveryMenu.tsx'
import { en, zh, type WebUIPluginsKey } from '../src/client/locales.ts'

afterEach(cleanup)

it('opens the native composer menu from the keyboard and only dispatches available delivery actions', async () => {
  const send = vi.fn()
  function menu(running: boolean) {
    // The selector reads the session projection's running flag.
    type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
    const useSession = (() => running) as Slot['useSession']
    const sessionId = 'a' as Slot['sessionId']
    return <ComposerDeliveryMenu sessionId={sessionId} useSession={useSession} t={key => en[key]}
      history={() => []} remember={() => {}} send={send} />
  }
  const view = render(menu(false))
  const trigger = screen.getByRole('button', { name: en.sendMode })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const disabledSteer = await screen.findByRole('menuitem', { name: en.sendSteer })
  expect((disabledSteer as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(disabledSteer)
  expect(send).not.toHaveBeenCalled()
  expect((screen.getByRole('menuitem', { name: en.sendInterruptUnavailable }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)

  view.rerender(menu(true))
  fireEvent.click(trigger)
  expect(await screen.findByRole('menuitem', { name: en.sendQueued })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: en.sendSteer }))
  expect(send.mock.calls).toEqual([['steer']])
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('subscribes the composer slot to the DSH locale and retranslates an open question without losing its draft', async () => {
  const register = vi.fn()
  registerComposerDelivery({ slots: {
    inject: (_slot: string, install: () => unknown) => install(), register,
  } } as unknown as Parameters<typeof registerComposerDelivery>[0])
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ locale: 'web-ui-plugins' }), ComposerDeliveryMenu)

  // jsdom does not implement the browser's modal top layer.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  type Slot = Parameters<typeof ComposerDeliveryMenu>[0]
  const props = {
    sessionId: 'a' as Slot['sessionId'], useSession: (() => false) as Slot['useSession'],
    history: () => [], remember: () => {}, send: () => {},
  }
  function composer(dict: Record<WebUIPluginsKey, string>) {
    return <ComposerDeliveryMenu {...props} t={key => dict[key]} />
  }
  const view = render(composer(en))
  fireEvent.click(screen.getByRole('button', { name: en.sendMode }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en.sendBtw }))
  const question = await screen.findByRole('textbox', { name: en['aside.question'] })
  expect(screen.getByRole('dialog', { name: en.sendBtw })).toBeTruthy()
  fireEvent.change(question, { target: { value: 'unfinished question' } })
  view.rerender(composer(zh))
  expect(screen.getByRole('dialog', { name: zh.sendBtw })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: zh['aside.question'] })).toBe(question)
  expect((question as HTMLTextAreaElement).value).toBe('unfinished question')
  expect(screen.getByRole('button', { name: zh['aside.ask'] })).toBeTruthy()
  expect(screen.getByRole('button', { name: zh['aside.close'] })).toBeTruthy()
})
