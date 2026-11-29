import type { Context } from '@deepseek-ai/cordis'
import type {} from '@linxin666/dsh-client-ui-model-preferences/client'
import { openSessionAside, parseAsideCommand, type AsideMode } from './SessionAside.tsx'

/** The SDK handles bare client commands and delegates lines with arguments to input triggers. */
export function registerSessionAsideCommands(ctx: Context): void {
  const copy = ctx.locale.bind('web-ui-plugins')
  for (const mode of ['side', 'btw'] as const) {
    ctx.effect(() => ctx.commandUi.register({
      name: mode,
      label: () => copy(mode === 'side' ? 'sendSide' : 'sendBtw'),
      available: session => Boolean(session.sessionId),
      ui: { kind: 'action', run: session => {
        if (openSessionAside(session.sessionId, { mode, question: '' })) return
        const scope = ctx.sessions.scope(session.sessionId)
        if (scope) ctx.conversation.input.for(scope).notify('error', copy('asideNeedsSession'))
      } },
    }), `workbench: /${mode}`)
  }
  function claim(mode: AsideMode, sessionId: string) {
    return {
      name: mode, token: `/${mode} `,
      async submit(question: string) {
        if (question.length > 2400) return { kind: 'error' as const, text: copy('asideTextOnly') }
        if (!openSessionAside(sessionId, { mode, question })) return { kind: 'error' as const, text: copy('asideNeedsSession') }
        return { kind: 'success' as const }
      },
    }
  }
  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: '/', name: 'workbench-aside-arguments', candidates: async () => [], onPick: () => undefined,
    matchEnter: async (session, line, _signal, envelope) => {
      const request = parseAsideCommand(line)
      if (!request?.question) return undefined
      if (envelope.attachments || request.question.length > 2400) throw new Error(copy('asideTextOnly'))
      return { claim: claim(request.mode, session.sessionId) }
    },
  }), 'workbench: aside command arguments')
}
