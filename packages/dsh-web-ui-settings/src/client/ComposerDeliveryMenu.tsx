import { useCallback, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  Button, IconChevronDownOutlineRegular, IconCloseOutlineRegular, Menu, Tooltip, type PropsRuntime,
} from './settings-sdk-adapter.ts'
import type { WebUIPluginsKey } from './locales.ts'
import css from './composer-delivery.module.css'
import { openSessionAside, SessionAside, useAsideRequest, type AsideLine } from './SessionAside.tsx'
import { AskAboutSelection } from './AskAboutSelection.tsx'

type Delivery = 'queue' | 'steer'

export function ComposerDeliveryMenu(props: Pick<PropsRuntime<'conversation.input.right'>, 'useSession' | 'sessionId'> & {
  t(key: WebUIPluginsKey): string
  send(mode: Delivery): void
  notifyUnavailable(): void
}) {
  const running = props.useSession(view => view.running)
  const { sessionId } = props
  const [open, setOpen] = useState(false)
  const label = props.t('sendMode')
  function openQuestion(mode: 'side' | 'btw', quote?: string) {
    const accepted = openSessionAside(sessionId, { mode, question: '', quote })
    if (!accepted) props.notifyUnavailable()
    return accepted
  }
  return <>
    <AskAboutSelection sessionId={sessionId} label={props.t('aside.askSelection')}
      onAsk={quote => openQuestion('side', quote)} />
    <span className={css.actions} data-open={open ? 'true' : undefined} data-running={running ? 'true' : undefined}>
      <Tooltip label={props.t('sideActionTip')} side="top" delayMs={450} disabled={open} portal>
        <Button type="button" size="sm" variant="ghost" className={css.sideAction}
          data-dsh-aside-action="" onClick={() => openQuestion('side')}>
          {props.t('sideAction')}
        </Button>
      </Tooltip>
      <Menu open={open} align="end" side="top" portal compact autoFocus
        anchor={<Tooltip label={props.t(running ? 'sendModeBusyTip' : 'sendModeIdleTip')} side="top" delayMs={450} disabled={open} portal>
          <Button type="button" size="sm" variant="ghost" className={css.trigger}
            data-dsh-delivery-menu="" aria-label={label} aria-haspopup="menu" aria-expanded={open}
            onClick={() => setOpen(value => !value)}
            onKeyDown={event => {
              if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                setOpen(true)
              }
            }}>
            <IconChevronDownOutlineRegular size={12} className={open ? css.chevronOpen : css.chevron} />
          </Button>
        </Tooltip>}
        items={[
          ...(running ? [
            { id: 'queue', label: props.t('sendQueued') },
            { id: 'steer', label: props.t('sendSteer') },
            { id: 'questions', type: 'separator' as const },
          ] : []),
          { id: 'btw', label: props.t('sendBtw') },
        ]}
        onClose={() => setOpen(false)}
        onSelect={mode => {
          setOpen(false)
          if (running && (mode === 'queue' || mode === 'steer')) props.send(mode)
          if (mode === 'btw') openQuestion(mode)
        }} />
    </span>
  </>
}

export function ComposerAsideDock(props: Pick<PropsRuntime<'conversation.input.dock'>, 'sessionId'> & {
  t(key: WebUIPluginsKey): string
  history(): AsideLine[]
  remember(lines: AsideLine[]): void
  focusComposer(): void
}) {
  const { sessionId } = props
  const seat = useRef<HTMLDivElement>(null)
  // A composer takeover can keep the SDK fallback mounted behind display:none.
  const canOpen = useCallback(() => {
    const node = seat.current
    return !!node && !node.closest('[hidden], [inert]') && (node.checkVisibility?.({ visibilityProperty: true }) ?? true)
  }, [])
  const [aside, setAside, setEditing] = useAsideRequest(sessionId, canOpen)
  return <div ref={seat} aria-hidden={aside ? undefined : true} className={aside ? css.frame : css.seat}>
    {aside && <SessionAside key={aside.id} inline className={css.aside} closeIcon={<IconCloseOutlineRegular size={16} />}
      sessionId={sessionId} mode={aside.mode} question={aside.question} quote={aside.quote} copy={props.t} initial={props.history()}
      focusRequest={aside.focusRequest} conflict={aside.conflict} onEditingChange={setEditing}
      remember={props.remember} close={() => { setAside(undefined); props.focusComposer() }}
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
  </div>
}

export function registerComposerDelivery(ctx: Context) {
  // Each Host composition owns its own short-lived side histories.
  const histories = new Map<string, AsideLine[]>()
  const copy = ctx.locale.bind('web-ui-plugins')
  const menu = ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'workbench-delivery', order: 90, locale: 'web-ui-plugins',
    inject: sessionId => ({
      notifyUnavailable() {
        const scope = ctx.sessions.scope(sessionId as Parameters<typeof ctx.sessions.scope>[0])
        if (scope) ctx.conversation.input.for(scope).notify('error', copy('asideNeedsSession'))
      },
      send(mode: Delivery) {
        const scope = ctx.sessions.scope(sessionId as Parameters<typeof ctx.sessions.scope>[0])
        if (scope) ctx.conversation.input.for(scope).submit(mode, 'click')
      },
    }),
  }, ComposerDeliveryMenu))
  const dock = ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'workbench-aside', order: 90, locale: 'web-ui-plugins',
    inject: sessionId => ({
      history: () => histories.get(sessionId) ?? [],
      remember(lines: AsideLine[]) {
        histories.delete(sessionId)
        if (histories.size >= 8) histories.delete(histories.keys().next().value!)
        histories.set(sessionId, lines)
      },
      focusComposer() {
        const scope = ctx.sessions.scope(sessionId as Parameters<typeof ctx.sessions.scope>[0])
        if (scope) ctx.conversation.input.for(scope).focus()
      },
    }),
  }, ComposerAsideDock))
  return () => { dock(); menu() }
}
