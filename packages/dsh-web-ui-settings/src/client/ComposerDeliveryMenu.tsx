import { useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  Button, IconChevronDownOutlineRegular, IconCloseOutlineRegular, IconQueueOutlineRegular, Menu, type PropsRuntime,
} from './settings-sdk-adapter.ts'
import type { WebUIPluginsKey } from './locales.ts'
import css from './composer-delivery.module.css'
import { SessionAside, useAsideRequest, type AsideLine } from './SessionAside.tsx'

type Delivery = 'queue' | 'steer'

export function ComposerDeliveryMenu(props: Pick<PropsRuntime<'conversation.input.right'>, 'useSession' | 'sessionId'> & {
  t(key: WebUIPluginsKey): string
  history(): AsideLine[]
  remember(lines: AsideLine[]): void
  send(mode: Delivery): void
}) {
  const running = props.useSession(view => view.running)
  const { sessionId } = props
  const [aside, setAside] = useAsideRequest(sessionId)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const label = props.t('sendMode')
  return <>
    <Menu open={open} align="end" side="top" portal compact autoFocus
      anchor={<Button type="button" ref={trigger} size="sm" variant="ghost" className={css.trigger}
        data-dsh-delivery-menu="" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        onKeyDown={event => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setOpen(true)
          }
        }}>
        <IconQueueOutlineRegular size={16} />
        <IconChevronDownOutlineRegular size={10} />
      </Button>}
      items={[
        { id: 'queue', label: props.t(running ? 'sendQueued' : 'sendNow') },
        { id: 'steer', label: props.t('sendSteer'), disabled: !running },
        { id: 'interrupt', label: props.t('sendInterruptUnavailable'), disabled: true },
        { id: 'questions', type: 'separator' },
        { id: 'side', label: props.t('sendSide') },
        { id: 'btw', label: props.t('sendBtw') },
      ]}
      onClose={() => setOpen(false)}
      onSelect={mode => {
        setOpen(false)
        if (mode === 'queue' || mode === 'steer') props.send(mode)
        if (mode === 'side' || mode === 'btw') {
          // Native <dialog> restores focus to the element active at showModal().
          trigger.current?.focus({ preventScroll: true })
          setAside({ sessionId, mode, question: '' })
        }
      }} />
    {aside && <SessionAside className={css.aside} closeIcon={<IconCloseOutlineRegular size={16} />}
      sessionId={sessionId} mode={aside.mode} question={aside.question} copy={props.t} initial={props.history()}
      remember={props.remember} close={() => setAside(undefined)}
      answer={async (payload, signal) => {
        const response = await fetch('/api/remote/session-aside', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
        })
        if (!response.ok) {
          const result = await response.json().catch(() => ({})) as { code?: string }
          throw new Error(result.code ?? 'unavailable')
        }
        return await response.json()
      }} />}
  </>
}

export function registerComposerDelivery(ctx: Context) {
  // Each Host composition owns its own short-lived side histories.
  const histories = new Map<string, AsideLine[]>()
  return ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'workbench-delivery', order: 90, locale: 'web-ui-plugins',
    inject: sessionId => ({
      history: () => histories.get(sessionId) ?? [],
      remember(lines: AsideLine[]) {
        histories.delete(sessionId)
        if (histories.size >= 8) histories.delete(histories.keys().next().value!)
        histories.set(sessionId, lines)
      },
      send(mode: Delivery) {
        const scope = ctx.sessions.scope(sessionId)
        if (scope) ctx.conversation.input.for(scope).submit(mode, 'click')
      },
    }),
  }, ComposerDeliveryMenu))
}
