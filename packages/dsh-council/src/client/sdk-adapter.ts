import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { CouncilKey } from './locales.ts'
import type { CouncilEventSource } from './council-history.ts'

export type { Context }

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { council: CouncilKey }
}
export type CouncilDockProps = PropsRuntime<'conversation.input.dock'> & PropsLocale<'council'>

export function councilEventSource(ctx: Context, id: CouncilDockProps['sessionId']): CouncilEventSource | undefined {
  const sessions = ctx.get('sessions' as never, false) as
    { binding(sessionId: typeof id): { eventSource: CouncilEventSource } | undefined } | undefined
  return sessions?.binding(id)?.eventSource
}
