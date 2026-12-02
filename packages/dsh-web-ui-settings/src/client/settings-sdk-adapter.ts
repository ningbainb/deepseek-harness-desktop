import { createElement, type ComponentType } from 'react'
import { openExternalUrl as openDesktopExternalUrl } from './open-external.ts'
import type { Context } from '@deepseek-ai/cordis'
export type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
export type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
export type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
export type { HostObservable, PropsRuntime, PropsRenderSlots, RenderFactorySlot, SlotEntryDef, SlotSpec, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
export type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
export type { Context }

export {
  Button,
  IconAlarmClockOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconDeliverDocRegular,
  IconFolderOpenOutlineRegular,
  IconListPenOutlineRegular,
  IconPlayOutlineRegular,
  IconQueueOutlineRegular,
  IconUsersOutlineRegular,
  Menu,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'

export const WORK_OFFICE_PRESET_ID = 'work-office'

export interface OfficeAppsIntegrationOptions<K extends string> {
  localeNamespace?: string
  zh: Record<K, string>
  en: Record<K, string>
  OfficeAppsComposerTrigger: ComponentType<{
    t: (key: K) => string
    locale: 'zh' | 'en'
    isBlankSession?: boolean
    onOpenExtensions: () => void
    onOpenExternalUrl: (url: string) => void
    onRunPrompt: (prompt?: string) => void
  }>
  OfficeStarterDock?: ComponentType<{
    t: (key: K) => string
    locale: 'zh' | 'en'
    isBlankSession: boolean
    onRunPrompt: (prompt?: string) => void
  }>
  onOpenExtensions: () => void
}

interface WorkspacesLike {
  list?: { getSnapshot(): { items?: ReadonlyArray<{ workspaceId?: string; id?: string }> } }
}

export function ensureOfficeWorkSession(ctx: Context): void {
  const sessions = ctx.get('sessions') as Context['sessions'] | undefined
  if (!sessions) return
  const { byId } = sessions.list.getSnapshot()
  if (Object.values(byId).some(summary => (summary.retainedBy.mainView ?? 0) > 0)) return
  startOfficeWorkSession(ctx)
}

export function startOfficeWorkSession(
  ctx: Context,
  prompt?: string,
): void {
  const runtimeCtx = ctx as Context & {
    uiWorkspace?: Pick<UiWorkspace, 'startSession'>
    workspaces?: WorkspacesLike
    get?(service: string): unknown
  }
  const workspace = (typeof runtimeCtx.get === 'function'
    ? runtimeCtx.get('uiWorkspace')
    : runtimeCtx.uiWorkspace) as Pick<UiWorkspace, 'startSession'> | undefined
  const workspacesSvc = (typeof runtimeCtx.get === 'function'
    ? runtimeCtx.get('workspaces')
    : runtimeCtx.workspaces) as WorkspacesLike | undefined
  const firstWs = workspacesSvc?.list?.getSnapshot().items?.[0]
  const workspaceId = (firstWs?.workspaceId ?? firstWs?.id) as Parameters<UiWorkspace['startSession']>[0]
  workspace?.startSession?.(workspaceId, {
    agentPreset: WORK_OFFICE_PRESET_ID,
    ...(prompt ? { prompt, whenDraftExists: 'append' as const } : {}),
  })
}

export function registerOfficeAppsIntegration<K extends string>(
  ctx: Context,
  options: OfficeAppsIntegrationOptions<K>,
): () => void {
  const ns = options.localeNamespace ?? 'work-mode'
  const runtimeCtx = ctx as Context & {
    locale?: {
      register(namespace: string, dict: Record<string, Record<string, string>>): () => void
      bind(namespace: string): (key: string) => string
      getSnapshot(): { active: string }
    }
    slots?: {
      inject(slotName: string, factory: () => () => void): () => void
      register(spec: Record<string, unknown>, component: ComponentType<any>): () => void
    }
  }

  const locale = runtimeCtx.locale
  const slots = runtimeCtx.slots
  if (!locale || !slots) return () => {}

  const translate = locale.bind(ns) as (key: K) => string
  const currentLang = (): 'zh' | 'en' =>
    (locale.getSnapshot?.().active ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const openExternalUrl = (url: string) => {
    openDesktopExternalUrl(url)
  }

  const disposers: Array<() => void> = []
  disposers.push(locale.register(ns, { zh: options.zh, en: options.en }))

  disposers.push(slots.inject('conversation.input.left', () => slots.register({
    name: 'conversation.input.left',
    id: 'office-apps-trigger',
    order: 20,
    locale: ns,
    inject: () => ({
      t: translate,
      locale: currentLang(),
      onOpenExtensions: options.onOpenExtensions,
      onOpenExternalUrl: openExternalUrl,
      onRunPrompt: (prompt?: string) => startOfficeWorkSession(ctx, prompt),
    }),
  }, options.OfficeAppsComposerTrigger as ComponentType<any>)))

  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch {}
    }
  }
}
