import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { changePrivacy } from './api.ts'
import { decorateMethod } from '../core/service-method.ts'
import { en, zh, type Translate } from './locales.ts'
import { PrivacyDockBadge } from './PrivacyDockBadge.tsx'
import { PrivacySettingsPage } from './PrivacySettingsPage.tsx'
import { installPrivacyComposer } from './privacy-composer.tsx'

interface ClientServices {
  locale: {
    register(name: string, locales: { zh: typeof zh; en: typeof en }): () => void
    bind(name: string): Translate
  }
  slots: {
    inject(name: string, setup: () => () => void): () => void
    register(
      spec: {
        name: string
        id: string
        order: number
        locale: string
        label?: () => string
        inject?: () => Record<string, unknown>
      },
      component: ComponentType<{ t: Translate; surface?: 'hero' | 'dock' }>,
    ): () => void
  }
  configForms: {
    get(name: string): { set(field: string, value: unknown): Promise<boolean> }
  }
}

export const inject = ['locale', 'slots', 'configForms']
const namespace = 'privacy-shield'

/** The official switch writes through this shared form. Both screens commit to
 * the same policy, then the official mirror projects the reconciled live row. */
export function bindSessionLogForm(form: ReturnType<ClientServices['configForms']['get']>) {
  return decorateMethod(form, 'set', previous => async function (field, value) {
    if (field !== 'enabled' || typeof value !== 'boolean') return previous.call(form, field, value)
    await changePrivacy('config', { officialKernel: { blockSessionLogUpload: !value } })
    return true
  })
}

export function apply(ctx: Context) {
  if (!('dshDesktop' in window || 'dshDesktopTransport' in window)) return
  const { locale, slots, configForms } = ctx as unknown as ClientServices
  installPrivacyComposer(ctx)
  ctx.effect(() => locale.register(namespace, {zh, en}))
  ctx.effect(() => bindSessionLogForm(configForms.get('session-log-deepseek')))
  ctx.effect(() => slots.inject('settings.section', () => slots.register({
    name: 'settings.section', id: namespace, order: 72, locale: namespace, label: () => locale.bind(namespace)('title'),
  }, PrivacySettingsPage)))
  ctx.effect(() => slots.inject('conversation.composer.dock', () => slots.register({
    name: 'conversation.composer.dock', id: 'privacy-shield-dock', order: 106, locale: namespace,
    inject: () => ({ surface: 'dock' as const }),
  }, PrivacyDockBadge)))
  // Blank sessions have their own options row above the composer.
  ctx.effect(() => slots.inject('conversation.hero.options', () => slots.register({
    name: 'conversation.hero.options', id: 'privacy-shield-welcome', order: 106, locale: namespace,
    inject: () => ({ surface: 'hero' as const }),
  }, PrivacyDockBadge)))
}
