import type { MediaClientContext } from './sdk-adapter.ts'
import { MediaTurnTail } from './media-card.tsx'
import { dictionaries, MEDIA_LOCALE } from './media-locales.ts'

export const inject = ['slots', 'locale']

export function apply(ctx: MediaClientContext): void {
  if (!('dshDesktop' in globalThis)) return
  ctx.effect(() => ctx.locale.register(MEDIA_LOCALE, dictionaries), 'dsh-doc-ingest: media dictionaries')
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: MEDIA_LOCALE, locale: MEDIA_LOCALE,
  }, MediaTurnTail))
}