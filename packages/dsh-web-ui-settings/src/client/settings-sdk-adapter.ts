import { createElement, type ComponentType } from 'react'
import { openExternalUrl as openDesktopExternalUrl } from './open-external.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-commands/client'
import type {} from '@deepseek-ai/dsh-client-input-trigger/client'
// Optional chat turn-tail contract. The client bundle mounts only if the host declares the slot.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
export type { ISessions, SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
export type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-directory-picker-browse/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
export type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
export type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
export type { HostObservable, PropsLocale, PropsRuntime, PropsRenderSlots, RenderFactorySlot, SlotEntryDef, SlotSpec, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
export type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
export type { Context }

export {
  Button,
  IconAlarmClockOutlineRegular,
  IconBranchOutlineRegular,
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
    draftFeedback?: OfficeDraftFeedback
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
  const items = workspacesSvc?.list?.getSnapshot().items
  // An omitted target lets the SDK inherit the current or most recent workspace.
  const only = items?.length === 1 ? items[0] : undefined
  const workspaceId = (only?.workspaceId ?? only?.id) as Parameters<UiWorkspace['startSession']>[0]
  workspace?.startSession?.(workspaceId, {
    agentPreset: WORK_OFFICE_PRESET_ID,
    ...(prompt ? { prompt, whenDraftExists: 'append' as const } : {}),
  })
}

type SessionId = Parameters<Context['sessions']['binding']>[0]
type Binding = NonNullable<ReturnType<Context['sessions']['binding']>>
type WorkspaceId = Parameters<UiWorkspace['openWorkspace']>[0]

interface OfficeDraftNotice {
  kind: 'existing' | 'filled' | 'busy' | 'unavailable'
  append?(): void
  back?(): void
  dismiss(): void
}

export interface OfficeDraftFeedback {
  cancelTemplate(): void
  getSnapshot(): OfficeDraftNotice | undefined
  subscribe(listener: () => void): () => void
}

/** Keep one pending template in this renderer. The SDK alone owns draft text, references and files. */
function officeDrafts(ctx: Context) {
  const listeners = new Set<() => void>()
  let notice: { sessionId: SessionId; value: OfficeDraftNotice } | undefined
  let release: (() => void) | undefined
  let revision = 0
  let disposed = false

  function clear() {
    release?.()
    release = undefined
    if (!notice) return
    notice = undefined
    listeners.forEach(listener => listener())
  }
  function cancelTemplate() {
    ++revision
    clear()
  }
  function feedback(sessionId: SessionId): OfficeDraftFeedback {
    return {
      cancelTemplate,
      getSnapshot: () => notice?.sessionId === sessionId ? notice.value : undefined,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
  }

  async function run(sourceId: SessionId, prompt?: string) {
    if (disposed) return
    const attempt = ++revision
    clear()
    const sessions = ctx.get('sessions')
    const workspaces = ctx.get('workspaces')
    const workspace = ctx.get('uiWorkspace')
    const input = ctx.get('conversation')?.input
    const source = sessions?.binding(sourceId)
    if (!source || !sessions || !workspace) return
    const live = (binding: Binding) => {
      if (disposed || attempt !== revision || sessions.binding(binding.sessionId) !== binding) return false
      const row = sessions.list.getSnapshot().byId[binding.sessionId]
      const state = binding.session.getSnapshot()
      return !!row?.retainedBy.mainView && state.sessionId === binding.sessionId && !state.removed
    }
    function owner(id: SessionId): WorkspaceId | undefined {
      const list = workspaces?.list.getSnapshot()
      if (list?.phase !== 'ready' || list.state === 'error' || list.archivedSessionIds.includes(id)) return
      const matches = list.items.filter(item => item.sessionIds.includes(id))
      if (matches.length === 1) return matches[0].workspaceId
    }
    const workspaceId = owner(sourceId)

    const show = (binding: Binding, kind: OfficeDraftNotice['kind'], append?: () => void, allowBack = true) => {
      if (!live(binding)) return
      clear()
      const active = () => notice?.value === value && live(binding)
      const back = allowBack && binding.sessionId !== sourceId ? () => {
        if (!active()) return
        if (!workspaceId || owner(sourceId) !== workspaceId || !sessions.list.getSnapshot().byId[sourceId]) {
          show(binding, 'unavailable', append, false)
          return
        }
        try {
          workspace.openSession(sourceId)
          clear()
        } catch { show(binding, 'unavailable', append, false) }
      } : undefined
      const value: OfficeDraftNotice = {
        kind, back,
        append: append && (() => { if (active()) append() }),
        dismiss() {
          if (!active()) return
          clear()
          input?.for(binding.ctx).focus()
        },
      }
      notice = { sessionId: binding.sessionId, value }
      // Listen only while the inline choice is visible. Never carry a template to another session.
      release = sessions.list.subscribe(() => {
        if (!live(binding)) return clear()
        const state = binding.session.getSnapshot()
        if ((kind === 'existing' || kind === 'filled') && (!state.blank || state.running || state.awaitingFirstTurn)) clear()
      })
      listeners.forEach(listener => listener())
    }

    if (!live(source)) return
    if (!workspaceId || !workspaces || !input) {
      show(source, 'unavailable')
      return
    }
    let destination: Binding | undefined
    let existing = false
    const busy = new Error('Office draft is busy')
    try {
      await workspace.openWorkspace(workspaceId, targetId => {
        // RC1 retains the target before publishing it. Both views can be live here.
        // Only the source may still be selected, and neither may have changed owner.
        const list = workspaces.list.getSnapshot()
        if (!live(source) || owner(sourceId) !== workspaceId || list.archivedSessionIds.includes(targetId)
          || list.items.some(item => item.workspaceId !== workspaceId && item.sessionIds.includes(targetId))) {
          throw new Error('Office workspace changed')
        }
        const binding = sessions.binding(targetId)
        const state = binding?.session.getSnapshot()
        if (!binding || !state || binding.sessionId !== targetId || state.sessionId !== targetId
          || state.removed || state.subagent || state.running || state.awaitingFirstTurn) throw busy
        if (prompt) {
          const result = input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'keep' })
          if (result === 'blocked') throw busy
          existing = result === 'preserved'
        }
        destination = binding
      }, { agentPreset: WORK_OFFICE_PRESET_ID })
    } catch (error) {
      show(source, error === busy ? 'busy' : 'unavailable')
      return
    }

    const target = destination
    // A superseded SDK navigation resolves without calling beforeOpen.
    if (!target || !live(target)) return
    const done = () => {
      clear()
      if (target.sessionId !== sourceId) show(target, 'filled')
      input.for(target.ctx).focus()
    }
    const append = () => {
      if (!live(target) || !prompt) return
      const state = target.session.getSnapshot()
      if (owner(target.sessionId) !== workspaceId || !state.blank || state.running || state.awaitingFirstTurn) {
        show(target, 'unavailable')
        return
      }
      try {
        const result = input.requestDraftInitialization(target, { prompt, whenDraftExists: 'append' })
        if (result === 'applied') done()
        else show(target, 'busy', append)
      } catch { show(target, 'unavailable') }
    }
    if (existing) show(target, 'existing', append)
    else if (prompt) done()
  }

  return { feedback, run, dispose() { disposed = true; clear(); listeners.clear() } }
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

  const drafts = officeDrafts(ctx)
  const disposers: Array<() => void> = [drafts.dispose]
  disposers.push(locale.register(ns, { zh: options.zh, en: options.en }))

  disposers.push(slots.inject('conversation.input.left', () => slots.register({
    name: 'conversation.input.left',
    id: 'office-apps-trigger',
    order: 20,
    locale: ns,
    inject: (sessionId: SessionId) => ({
      draftFeedback: drafts.feedback(sessionId),
      t: translate,
      locale: currentLang(),
      onOpenExtensions: options.onOpenExtensions,
      onOpenExternalUrl: openExternalUrl,
      onRunPrompt: (prompt?: string) => drafts.run(sessionId, prompt),
    }),
  }, options.OfficeAppsComposerTrigger as ComponentType<any>)))

  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch {}
    }
  }
}
