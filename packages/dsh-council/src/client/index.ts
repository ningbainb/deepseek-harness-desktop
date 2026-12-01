import { councilEventSource, type Context } from './sdk-adapter.ts'
import { councilCommand } from '../core/protocol.ts'
import { CouncilDock } from './CouncilDock.tsx'
import { dictionaries } from './locales.ts'

export const inject = ['slots', 'locale', 'sessions']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(councilCommand, dictionaries), 'council translations')
  ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
    name: 'conversation.chat.commandview', key: councilCommand,
  }, () => null))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: councilCommand, locale: councilCommand,
    inject: sessionId => ({ source: councilEventSource(ctx, sessionId) }),
  }, CouncilDock))
}
