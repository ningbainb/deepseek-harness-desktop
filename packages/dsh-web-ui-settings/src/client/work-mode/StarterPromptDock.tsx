import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  IconAlarmClockOutlineRegular,
  IconDeliverDocRegular,
  IconFolderOpenOutlineRegular,
  IconListPenOutlineRegular,
  IconPlayOutlineRegular,
  IconUsersOutlineRegular,
  Tooltip,
  type Context,
  type PropsRuntime,
} from '../settings-sdk-adapter.ts'
import type { WorkModeLocaleKey } from './locales.ts'
import { officeAppsStore } from './office-apps-store.ts'
import css from './work-mode.module.css'

const examples = [
  ['starterPdf', 'starterPdfPrompt', 'starterPdfTip', IconDeliverDocRegular],
  ['starterDocument', 'starterDocumentPrompt', 'starterDocumentTip', IconListPenOutlineRegular],
  ['starterCouncil', 'starterCouncilPrompt', 'starterCouncilTip', IconUsersOutlineRegular],
  ['starterOrganize', 'starterOrganizePrompt', 'starterOrganizeTip', IconFolderOpenOutlineRegular],
  ['starterAutomation', 'starterAutomationPrompt', 'starterAutomationTip', IconPlayOutlineRegular],
  ['starterReminder', 'starterReminderPrompt', 'starterReminderTip', IconAlarmClockOutlineRegular],
] as const

const useNoInput = () => ''

interface StarterPromptDockProps extends Pick<PropsRuntime<'conversation.input.dock'>, 'useSession'> {
  useInput?: (select: (state: { draft: string }) => string) => string | undefined
  t(key: WorkModeLocaleKey): string
  draftPrompt(prompt: string): void
}

export function registerStarterPromptDock(ctx: Context): () => void {
  return ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'starter-prompts',
    order: 30,
    locale: 'work-mode',
    inject: sessionId => ({
      draftPrompt(prompt: string) {
        const binding = ctx.sessions.binding(sessionId as Parameters<typeof ctx.sessions.binding>[0])
        if (!binding) return
        const shell = ctx.conversation.input.for(binding.ctx)
        const currentDraft = shell.state.getSnapshot().draft.trim()
        const target = prompt.trim()
        const translate = ctx.locale.bind('work-mode') as (key: WorkModeLocaleKey) => string
        const isStarterDraft = currentDraft !== '' && examples.some(([, promptKey]) => translate(promptKey).trim() === currentDraft)
        if (currentDraft === target) {
          const cleared = ctx.conversation.input.requestDraftInitialization(binding, { prompt: '', whenDraftExists: 'replace' })
          if (cleared === 'applied') shell.focus()
          return
        }
        const whenDraftExists = isStarterDraft ? 'replace' : 'append'
        const result = ctx.conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists })
        if (result === 'applied') shell.focus()
      },
    }),
  }, StarterPromptDock))
}

export function StarterPromptDock({ useSession, useInput = useNoInput, t, draftPrompt }: StarterPromptDockProps) {
  const store = useSyncExternalStore(officeAppsStore.subscribe, officeAppsStore.getSnapshot, officeAppsStore.getSnapshot)
  const visible = useSession(session => session.blank && !session.running && !session.awaitingFirstTurn && !session.subagent)
  const rawDraft = useInput(state => state.draft) ?? ''
  const seatRef = useRef<HTMLSpanElement>(null)
  const [dockTarget, setDockTarget] = useState<Element | null>(null)
  const show = visible && store.experienceMode !== 'office'

  useLayoutEffect(() => {
    if (!show) {
      if (dockTarget !== null) setDockTarget(null)
      return
    }
    const seat = seatRef.current
    const container = seat?.closest('[data-composer-seat]') ?? seat?.parentElement?.parentElement ?? null
    const dock = container?.querySelector('[data-composer-dock]') ?? null
    if (dock !== dockTarget) setDockTarget(dock)
  })

  if (!show) return null

  const trimmedDraft = rawDraft.trim()
  const hasActiveStarter = trimmedDraft !== '' && examples.some(([, promptKey]) => t(promptKey).trim() === trimmedDraft)
  const subdued = trimmedDraft !== '' && !hasActiveStarter

  const dockNode = (
    <div
      className={css.starterDock}
      role="group"
      aria-label={t('starterPromptGroup')}
      data-dsh-starter-prompts
      data-subdued={subdued ? 'true' : undefined}
    >
      {examples.map(([label, prompt, tip, Icon]) => {
        const promptText = t(prompt)
        const active = trimmedDraft !== '' && trimmedDraft === promptText.trim()
        return (
          <Tooltip key={label} label={t(tip)} side="bottom" delayMs={350} maxWidth={260} portal>
            <button
              type="button"
              className={css.starterPill}
              aria-pressed={active}
              data-active={active ? 'true' : undefined}
              onClick={() => draftPrompt(promptText)}
            >
              <span className={css.starterIcon} aria-hidden="true">
                <Icon size={14} />
              </span>
              <span>{t(label)}</span>
            </button>
          </Tooltip>
        )
      })}
    </div>
  )

  return <>
    <span ref={seatRef} className={css.starterSeat} aria-hidden="true" />
    {dockTarget ? createPortal(dockNode, dockTarget) : dockNode}
  </>
}
