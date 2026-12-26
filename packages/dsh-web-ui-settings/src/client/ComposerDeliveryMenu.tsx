import { useCallback, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  Button, IconChevronDownOutlineRegular, IconCloseOutlineRegular, Menu, Tooltip, type PropsRuntime,
} from './settings-sdk-adapter.ts'
import type { WebUIPluginsKey } from './locales.ts'
import css from './composer-delivery.module.css'
import { openSessionAside, SessionAside, useAsideRequest, type AsideDraft, type AsideDrafts, type AsideLine } from './SessionAside.tsx'
import { AskAboutSelection } from './AskAboutSelection.tsx'

type Delivery = 'queue' | 'steer'

export function ComposerDeliveryMenu(props: Pick<PropsRuntime<'conversation.input.right'>, 'useSession' | 'sessionId' | 'useAccess'> & {
  t(key: WebUIPluginsKey): string
  send(mode: Delivery): void
  notifyUnavailable(): void
}) {
  const canPrompt = props.useAccess('session/prompt')
  const running = props.useSession(view => view.running) && canPrompt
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

// Owned by one desktop renderer's registration. A closed draft expires even
// when the user never reopens that conversation.
export function createAsideDrafts(): AsideDrafts & { dispose(): void } {
  const entries = new Map<string, { draft: AsideDraft; expires: number; timer: number }>()
  const lifetime = 20 * 60_000
  let disposed = false
  function remove(key: string) {
    const entry = entries.get(key)
    if (!entry) return
    window.clearTimeout(entry.timer)
    entries.delete(key)
    return entry
  }
  return {
    take(sessionId, mode) {
      const entry = remove(mode + ':' + sessionId)
      return entry && entry.expires > Date.now() ? entry.draft : undefined
    },
    keep(sessionId, mode, draft) {
      if (disposed || !sessionId || !draft || (!draft.question && !draft.quote)) return
      const key = mode + ':' + sessionId
      const previous = entries.get(key)
      if (previous && previous.expires > Date.now()) return
      if (previous) remove(key)
      if (entries.size >= 16) remove(entries.keys().next().value!)
      const timer = window.setTimeout(() => { entries.delete(key) }, lifetime)
      const entry = { draft, expires: Date.now() + lifetime, timer }
      entries.set(key, entry)
      return () => { if (entries.get(key) === entry) remove(key) }
    },
    dispose() {
      disposed = true
      for (const key of entries.keys()) remove(key)
    },
  }
}

type DockProps = Pick<PropsRuntime<'conversation.input.dock'>, 'sessionId'> & {
  drafts?: AsideDrafts | undefined
  t(key: WebUIPluginsKey): string
  history(): AsideLine[]
  remember(lines: AsideLine[]): void
  focusComposer(): void
}

export function ComposerAsideDock(props: DockProps) {
  return <SessionDock key={props.sessionId} {...props} />
}

function SessionDock(props: DockProps) {
  const { sessionId } = props
  const seat = useRef<HTMLDivElement>(null)
  // A composer takeover can keep the SDK fallback mounted behind display:none.
  const canOpen = useCallback(() => {
    const node = seat.current
    return !!node && !node.closest('[hidden], [inert]') && (node.checkVisibility?.({ visibilityProperty: true }) ?? true)
  }, [])
  const [aside, setAside, setEditing] = useAsideRequest(sessionId, canOpen, props.drafts)
  return <div ref={seat} aria-hidden={aside ? undefined : true} className={aside ? css.frame : css.seat}>
    {aside && <SessionAside key={aside.id} inline className={css.aside} closeIcon={<IconCloseOutlineRegular size={16} />}
      sessionId={sessionId} mode={aside.mode} question={aside.question} quote={aside.quote} copy={props.t} initial={props.history()}
      focusRequest={aside.focusRequest} conflict={aside.conflict} onEditingChange={setEditing}
      drafts={props.drafts} restored={aside.restored}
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
  const drafts = createAsideDrafts()
  const copy = ctx.locale.bind('web-ui-plugins')
  const menu = ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'workbench-delivery', order: 90, locale: 'web-ui-plugins',
    inject: sessionId => {
      // Match the SDK's conversation owner. A recent view can keep a binding
      // running after the composer has left it, and an id can be rebound.
      const id = sessionId as Parameters<typeof ctx.sessions.binding>[0]
      const binding = ctx.sessions.binding(id)
      const current = () => {
        if (!binding || ctx.sessions.binding(id) !== binding) return
        if (!ctx.sessions.retainInfo(id).getSnapshot().retainedFacets?.conversation) return
        return ctx.conversation.input.for(binding.ctx)
      }
      return {
        notifyUnavailable() { current()?.notify('error', copy('asideNeedsSession')) },
        send(mode: Delivery) {
          // submit() skips the native button's checks. The SDK's edit gate
          // covers a blocked, removed, read-only or already submitting draft.
          const input = current()
          if (input?.canInsertReferences() && binding?.session.getSnapshot().running) input.submit(mode, 'click')
        },
      }
    },
  }, ComposerDeliveryMenu))
  const dock = ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'workbench-aside', order: 90, locale: 'web-ui-plugins',
    inject: sessionId => ({
      drafts,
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
  return () => { drafts.dispose(); histories.clear(); dock(); menu() }
}
