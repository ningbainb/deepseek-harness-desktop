import type { Context, PropsRuntime } from '../settings-sdk-adapter.ts'
import type { WorkModeLocaleKey } from './locales.ts'
import css from './work-mode.module.css'

const examples = [
  ['starterPdf', 'starterPdfPrompt'],
  ['starterDocument', 'starterDocumentPrompt'],
  ['starterCouncil', 'starterCouncilPrompt'],
  ['starterOrganize', 'starterOrganizePrompt'],
  ['starterAutomation', 'starterAutomationPrompt'],
  ['starterReminder', 'starterReminderPrompt'],
] as const

interface StarterPromptDockProps extends Pick<PropsRuntime<'conversation.input.dock'>, 'useSession'> {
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
        const binding = ctx.sessions.binding(sessionId)
        if (!binding) return
        const result = ctx.conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'append' })
        if (result === 'applied') ctx.conversation.input.for(binding.ctx).focus()
      },
    }),
  }, StarterPromptDock))
}

export function StarterPromptDock({ useSession, t, draftPrompt }: StarterPromptDockProps) {
  const visible = useSession(session => session.blank && !session.running && !session.awaitingFirstTurn && !session.subagent)
  if (!visible) return null
  return <div className={css.starterDock} role="group" aria-label={t('starterPromptGroup')} data-dsh-starter-prompts>
    {examples.map(([label, prompt]) => <button key={label} type="button" className={css.starterPill}
      onClick={() => draftPrompt(t(prompt))}>{t(label)}</button>)}
  </div>
}
