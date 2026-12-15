import type { Context, HostObservable, PropsLocale } from '../sdk-adapter.ts'
import { useCallback, useId, useState, useSyncExternalStore } from 'react'
import type { NS } from '../locales.ts'
import { IslandIcon } from './IslandIcon.tsx'
import type { ComposerHistory, IslandReturn, ReturnPath } from './return-path.ts'
import { attentionOptions, navigateAttention, type Review } from './session-attention.ts'
import css from './ReturnButton.module.css'

type Copy = PropsLocale<typeof NS>['t']
type Props = {
  ctx: Context
  t: Copy
  sessionId: string
  history: ComposerHistory
  path: ReturnPath
  resume(target: IslandReturn): void
}

function reviewKind(item: Review, t: Copy) {
  if (item.kind === 'question') return t('chat.question')
  if (item.kind === 'approval') return t('chat.approval')
  if (item.kind === 'plan-review') return t('chat.plan')
  return t('chat.pending')
}

function RequestPicker({ items, label, t, select }: {
  items: Review[]
  label: string
  t: Copy
  select(request: Review): void
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const first = items[0]!
  const many = items.length > 1
  const detail = many ? t('chat.choose') : (first.title || t('island.work.unnamed'))
  const kind = reviewKind(first, t)
  const tip = (many ? label + ' ' + items.length : label === kind ? label : label + ' · ' + kind) + ' · ' + detail
  return <>
    <button key={many ? 'choose' : first.key} type="button" className={css.pending}
      data-dsh-review="" title={tip} aria-label={tip} aria-haspopup={many ? 'dialog' : undefined}
      aria-expanded={many ? expanded : undefined} popoverTarget={many ? id : undefined}
      onClick={many ? undefined : () => select(first)}>
      <IslandIcon name={!many && first.kind === 'approval' ? 'approval' : 'review'} /><span>{label}</span>
      {many && <b>{items.length}</b>}
    </button>
    {many && <div id={id} popover="auto" role="dialog" aria-label={t('chat.choose')}
      className={css.picker} data-dsh-review-list=""
      onToggle={event => {
        const open = event.newState === 'open'
        setExpanded(open)
        if (open) event.currentTarget.querySelector('button')?.focus({ preventScroll: true })
      }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        const rows = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = rows.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
        rows[next]?.focus()
      }}>
      <div className={css.heading}>{t('chat.choose')}</div>
      {items.map((item, index) => <button key={JSON.stringify([item.id, item.key])} type="button" title={item.title || undefined} onClick={event => {
        event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
        select(item)
      }}>
        <IslandIcon name={item.kind === 'approval' ? 'approval' : 'review'} />
        <bdi>{item.title || (t('island.work.unnamed') + ' ' + (index + 1))}</bdi>
        <span className={css.kind}>{reviewKind(item, t)}</span>
        <IslandIcon name="next" size={14} />
      </button>)}
    </div>}
  </>
}

// List subscriptions live only while there is something to review or return to.
function ReviewActions({ ctx, path, sessionId, t, history, link }: Props & { link?: IslandReturn }) {
  const catalog = ctx.get('sessions', false)?.list
  const workspaces = ctx.get('workspaces', false)?.list
  useObservable(catalog)
  useObservable(workspaces)
  const [failed, setFailed] = useState(false)
  const options = attentionOptions(ctx, sessionId, link)
  if (!options) return null
  const { back, requests } = options
  const go = (request?: Review) => setFailed(!navigateAttention(ctx, path, history, options, link, request))
  const backTitle = back?.title ? t('chat.back') + ' · ' + back.title : t('chat.back')
  return <>
    {back && <div className={css.return}>
      <button type="button" title={backTitle} aria-label={backTitle} data-dsh-review-back="" onClick={() => go()}>
        <IslandIcon name="return" /><span>{t('chat.back')}</span>
      </button>
      <button type="button" title={t('island.work.dismiss')} aria-label={t('island.work.dismiss')}
        data-dsh-review-dismiss="" onClick={() => path.set()}><IslandIcon name="close" size={13}/></button>
    </div>}
    {!!requests.length && <RequestPicker key={requests.length > 1 ? 'list' : 'direct'} t={t} items={requests} select={go}
      label={link?.sessionId === sessionId ? t('chat.next') : t('chat.pending')} />}
    {failed && <span role="status" className={css.error}>{t('chat.stale')}</span>}
  </>
}

// RC1 exposes both arrow functions and receiver-dependent store methods.
function useObservable<T>(source?: HostObservable<T>) {
  const subscribe = useCallback((notify: () => void) => source?.subscribe(notify) ?? (() => {}), [source])
  return useSyncExternalStore(subscribe, () => source?.getSnapshot())
}

export function SessionActions(props: Props) {
  const { ctx, sessionId, t, path, resume } = props
  const link = useSyncExternalStore(path.subscribe, path.getSnapshot)
  const pending = ctx.get('uiSession', false)?.pendingInteractions
  const requests = useObservable(pending)
  const here = link?.sessionId === sessionId
  const island = here && !link.chat
  const review = (here && !!link.chat) || !!requests?.size
  if (!island && !review) return null
  const label = t('island.work.resume')
  return <div className={css.actions}>
    {island && <div className={css.return}>
      <button type="button" title={label} aria-label={label} data-island-resume="" onClick={() => {
        if (link === path.getSnapshot()) resume(link)
      }}>
        <IslandIcon name="game" size={16}/><span>{label}</span>
      </button>
      <button type="button" title={t('island.work.dismiss')} aria-label={t('island.work.dismiss')}
        data-island-dismiss="" onClick={() => path.set()}><IslandIcon name="close" size={13}/></button>
    </div>}
    {review ? <ReviewActions key={sessionId} {...props} link={link} /> : null}
  </div>
}
