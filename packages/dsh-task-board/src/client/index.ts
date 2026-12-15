/**
 * Task-board client plugin: wires the framework-free core (controller,
 * execution service, store) to the real client runtime and mounts the two
 * DOM surfaces — the sidebar entry row and the board view in the center
 * column.
 *
 * Failure policy: DOM mounting problems are logged, never thrown — the web
 * shell fails the whole boot when a plugin apply throws, and an external
 * plugin must not take the GUI down.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions, WorkspaceId } from './sdk-adapter.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConfigForm as SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'

type SettingsScopeSpec<T> = { namespace: string; decode?: (section: unknown) => T | undefined }
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale) and its
// LocaleNamespaceMap merge table.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the settings-surface Context merge (ctx.settingsScope).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { BoardController } from '../core/controller.ts'
import { ExecutionService, type ExecutionHistoryEvent } from '../core/execution.ts'
import { InMemoryEvidenceStore } from '../core/evidence.ts'
import { SchedulerService } from '../core/scheduler.ts'
import { LocalStorageTaskStore } from '../core/store.ts'
import type { TaskStore } from '../core/store.ts'
import { claimTaskboardApply, releaseTaskboardApply } from './apply-guard.ts'
import { isDesktopMigrationProbe } from './migration-probe.ts'
import { mountBoard } from './board-mount.tsx'
import { workspaceTaskNotes } from './workspace-task-notes.ts'
import { WorkEntry } from './board/WorkHome.tsx'
import { selectPreferredTaskStore } from './host-store.ts'
import { RemoteTaskStoreV3 } from './v3-host-store.ts'
import { RemoteWorktreeReviewClient } from './worktree-client.ts'
import { shouldRunTaskInClientScheduler } from './host-scheduler.ts'
import { legacyScheduledRun } from './legacy-schedule.ts'
import { notifyDesktopExecutionSettled, type DesktopNotificationBridge } from './desktop-notifications.ts'
import { EvidenceReviewService } from '../core/review.ts'
import { mountSidebarEntry } from './sidebar-entry.ts'
import { TaskBoardSettingsCard, TaskBoardSettingsCardController, type TaskBoardSettings } from './TaskBoardSettingsCard.tsx'
import { en, zh, type TaskBoardKey } from './locales.ts'
import { mainSessionId } from './main-session.ts'

/** Locale namespace this plugin owns. */
const NS = 'task-board'

/** Settings namespace the settings card edits (the Host plugin registers it). */
const TASK_BOARD_NS = 'task-board'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Task-board surface copy. */
    'task-board': TaskBoardKey
  }

  interface SlotMap {
    'conversation.hero.options': { kind: 'list'; scope: 'session' }
    /**
     * The child slot the Web UI plugin group declares; this card registers
     * into the group instead of the top-level `settings.plugin.item` list.
     * Spelled here with the same shape so this package can register without
     * depending on the sibling UI package.
     */
    'web-ui.plugin.item': { kind: 'list'; scope: 'root'; owner: SettingsPluginItemOwnerProps }
  }
}

/** Owner share of a plugin card (the section supplies nothing). */
export interface SettingsPluginItemOwnerProps {
  /** Marker field: card owner props are intentionally empty. */
  children?: never
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Optional rc.6 compatibility binder provided by dsh-web-ui-settings;
     * absent when that group plugin is not installed, so callers fall back to
     * the official settings scope.
     */
    webUiSettings?: { bind<S>(spec: SettingsScopeSpec<S>): SettingsScope<S> }
  }
}


/** Required services (fiber inject waiting — the runtime must be up first). */
export const inject = ['slots', 'sessions', 'workspaces', 'connection', 'configForms', 'locale', 'remote', 'uiWorkspace']

/**
 * Mount the task board.
 * @param ctx - client root context (services: sessions, workspaces).
 */
export function apply(ctx: ClientContext): void {
  // The Desktop migration bridge opens a hidden, same-origin document solely
  // to read the pre-Host v1 localStorage ledger.  It must not mount this
  // plugin, start a browser scheduler, or execute a due task while recovery
  // is still deciding whether to continue or roll back.
  if (isDesktopMigrationProbe()) return

  // A duplicated client injection (module factory executed twice in one page
  // lifetime) would otherwise mount a second sidebar entry and board view.
  // First application wins; later calls become no-ops (see apply-guard.ts).
  if (!claimTaskboardApply()) return

  // Release the claim when this fiber unloads (the loader supports plugin
  // unloads / hot-reloads), so a rebuilt bundle can claim again in the same
  // page instead of being silently dropped.
  ctx.effect(() => releaseTaskboardApply, 'task-board: apply claim')

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'task-board: dictionaries')

  // Plugin configuration card: one staged form over the `task-board` settings
  // namespace, contributed to the Web UI plugin group.
  const binder = ctx.get('webUiSettings') ?? { bind: <S>(spec: SettingsScopeSpec<S>) => ctx.configForms.get<S>(spec.namespace) }
  const settingsScope = binder.bind<TaskBoardSettings>({ namespace: TASK_BOARD_NS })
  const settingsCard = new TaskBoardSettingsCardController(settingsScope)
  ctx.slots.inject('web-ui.plugin.item', () => ctx.slots.register({
    name: 'web-ui.plugin.item',
    id: 'task-board',
    order: 110,
    locale: NS,
    inject: () => settingsCard.inject(),
  }, TaskBoardSettingsCard))

  // A dock settings WebContents stays alive after it is hidden. Keep its form
  // registered, but leave scheduling, session reconciliation and notifications
  // to the actual board window. Otherwise both can settle the same execution.
  if (new URLSearchParams(globalThis.location?.search).has('desktop-dock-setting')) return

  // The sidebar entry and board view mount once the settings scope settles;
  // while the scope is still loading, the composition default is unknown, so
  // nothing mounts yet. Only an unavailable scope (no settings surface served)
  // falls back to the composition default (enabled).
  let uiDisposer: (() => void) | undefined
  let mountPending = false
  let mountGeneration = 0
  let desiredEnabled = false
  const mountUi = (): void => {
    if (uiDisposer !== undefined || mountPending) return
    mountPending = true
    const generation = mountGeneration
    void (async () => {
      // Host and client SDKs both augment Context.sessions. This scope is the browser client.
      const sessions = (ctx.get as (name: string) => unknown)('sessions') as ISessions
      const workspaces = ctx.workspaces
      const ownedSessions = new Set<{ release(): void }>()

      // HostTaskStore v3 is authoritative when reachable. Its Host half does
      // the copy-first v2 migration; the old v2/local path remains the safe
      // fallback for older DSH web hosts.
      const v3Store = new RemoteTaskStoreV3()
      let initialTasks: Awaited<ReturnType<RemoteTaskStoreV3['load']>> | undefined
      let store: TaskStore
      let evidenceStore: InMemoryEvidenceStore | RemoteTaskStoreV3
      try {
        // This read already validated the ledger and established its revision.
        initialTasks = await v3Store.load()
        store = v3Store
        evidenceStore = v3Store
      } catch {
        store = await selectPreferredTaskStore({ local: new LocalStorageTaskStore() })
        evidenceStore = new InMemoryEvidenceStore()
      }
      const exec = new ExecutionService({
        sessions: {
          list: sessions.list,
          binding: id => sessions.binding(id as SessionId),
          ...(typeof sessions.create === 'function'
            ? { create: (workspaceId: string) => sessions.create({ workspaceId: workspaceId as WorkspaceId }) }
            : {}),
          acquire: id => {
            const reference = sessions.retain(id as SessionId, { source: 'taskBoard' })
            ownedSessions.add(reference)
            let released = false
            return {
              binding: reference.binding,
              ready: reference.ready,
              release: () => {
                if (released) return
                released = true
                ownedSessions.delete(reference)
                reference.release()
              },
            }
          },
        },
        workspaces: {
          // DSH 1.1.5 moved Session creation out of the Workspace Controller.
          // Preserve the core's narrow legacy-shaped seam while deriving the
          // most recently selected Workspace from the current Session.
          list: {
            getSnapshot: () => {
              const snapshot = workspaces.list.getSnapshot()
              const currentSessionId = mainSessionId(sessions.list.getSnapshot())
              const recentWorkspaceId = currentSessionId === undefined
                ? undefined
                : snapshot.items.find(item => item.sessionIds.includes(currentSessionId))?.workspaceId
              return { items: snapshot.items, recentWorkspaceId }
            },
          },
          connectWorkspace: id => ctx.uiWorkspace.connectWorkspace(id as WorkspaceId),
        },
        history: {
          loadTail: async sessionId => {
            const binding = sessions.binding(sessionId as SessionId)
            if (binding === undefined) return undefined
            return {
              events: binding.eventSource.getSnapshot().entries.map((entry: { event: ExecutionHistoryEvent }) => entry.event),
            }
          },
        },
      })
      // SDK workspace lists are immutable. Share one lookup across all project
      // options and notes without retaining a superseded workspace snapshot.
      const titlesByList = new WeakMap<readonly unknown[], Map<string, string>>()
      const controller = new BoardController({
        workspaceTitle: id => {
          const { items } = workspaces.list.getSnapshot()
          let titles = titlesByList.get(items)
          if (!titles) {
            titles = new Map(items.map(item => [item.workspaceId, item.title]))
            titlesByList.set(items, titles)
          }
          return titles.get(id)
        },
        store,
        exec,
        evidenceStore,
        reviewService: store === v3Store ? new EvidenceReviewService({ store: v3Store, worktrees: new RemoteWorktreeReviewClient() }) : undefined,
        sessions: {
          list: {
            getSnapshot: () => {
              const list = sessions.list.getSnapshot()
              return { current: mainSessionId(list), readyIds: list.phase === 'ready' ? list.ids : undefined }
            },
            subscribe: fn => sessions.list.subscribe(fn),
          },
          open: id => ctx.uiWorkspace.openSession(id as SessionId),
        },
        onExecutionSettled: event => {
          const desktop = (window as typeof window & {
            dshDesktop?: DesktopNotificationBridge
          }).dshDesktop
          return notifyDesktopExecutionSettled(desktop, event)
        },
      })
      await controller.start(initialTasks)
      if (generation !== mountGeneration || !desiredEnabled) {
        controller.dispose()
        return
      }

      // The Host publishes an explicit ownership set for the subset its
      // Desktop runner can actually execute. Keep the browser ticker alive so
      // legacy/no-project, worktree, and transiently unsupported tasks still
      // run here; it yields only an individually Host-owned task.
      const scheduler = new SchedulerService({
        tasks: () => controller.getSnapshot().tasks,
        now: () => Date.now(),
        runTask: store === v3Store
          ? (id, canStart) => controller.runTask(id, canStart)
          : legacyScheduledRun(controller, store),
        applySchedule: (id, nextRunAt, lastTriggeredAt) =>
          controller.applyScheduleNextRun(id, nextRunAt, lastTriggeredAt),
        ready: () => sessions.list.getSnapshot().phase === 'ready',
        // Re-probe each task at admission. An unavailable, old, or malformed
        // status route deliberately yields browser ownership rather than
        // globally pausing scheduled work.
        canRunTask: task => shouldRunTaskInClientScheduler(task),
        environment: {
          addEventListener: (type, listener) => document.addEventListener(type, listener),
          removeEventListener: (type, listener) => document.removeEventListener(type, listener),
        },
      })
      scheduler.start()

      const disposers: Array<() => void> = []
      disposers.push(() => {
        for (const reference of ownedSessions) reference.release()
        ownedSessions.clear()
      })
      const openSessionFromDeepLink = async (sessionId: string): Promise<void> => {
        const refresh = (sessions as typeof sessions & { refresh?: () => Promise<void> }).refresh
        // Keep the SessionRuntime receiver when the optional compatibility
        // method is called. Extracting a class method and invoking it bare
        // loses `this`, so imported sessions would never trigger a fresh list
        // pull and the deep-link retry could only report "unknown session".
        const refreshList = typeof refresh === 'function'
          ? () => refresh.call(sessions)
          : undefined
        let lastError: unknown
        const deadline = Date.now() + 10_000
        let attempt = 0
        while (Date.now() < deadline) {
          try {
            ctx.uiWorkspace.openSession(sessionId as SessionId)
            return
          } catch (error) {
            lastError = error
          }

          // The Host commits the new session before the client stream publishes
          // its next list baseline. Refresh periodically while keeping the
          // first attempt fast and bounding the total wait.
          if (refreshList !== undefined && (attempt === 0 || attempt % 3 === 0)) {
            try {
              await refreshList()
            } catch (error) {
              lastError = error
            }
          }

          attempt += 1
          const remaining = deadline - Date.now()
          if (remaining <= 0) break
          await new Promise<void>((resolve) => setTimeout(resolve, Math.min(200, remaining)))
        }
        console.error('[dsh-task-board] imported session could not be opened:', lastError)
      }
      try {
        disposers.push(mountSidebarEntry(controller))
        const notes = workspaceTaskNotes(controller, sessions, workspaces.list)
        disposers.push(notes.dispose)
        disposers.push(mountBoard(controller, notes))
        disposers.push(ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options', id: 'ningbainb-work-home', order: 90, locale: NS,
          inject: () => ({ open: () => {
            controller.openBoard()
            window.dispatchEvent(new Event('dsh:task-board:home'))
          } }),
        }, WorkEntry)))
        const onOpenBoard = (event: Event): void => {
          const detail = (event as CustomEvent<{ taskId?: unknown; openReview?: unknown; openApprovals?: unknown; home?: unknown }>).detail
          // A deleted target must not dismiss the inbox and reveal an unrelated task.
          if (detail?.openApprovals !== true && typeof detail?.taskId === 'string'
            && !controller.getSnapshot().tasks.some(row => row.id === detail.taskId)) return
          event.preventDefault()
          controller.openBoard()
          if (detail?.openApprovals === true) {
            controller.closeTask()
            // Navigate by task only. Approval credentials stay in the fresh Host response.
            const taskId = typeof detail.taskId === 'string' ? detail.taskId : undefined
            window.dispatchEvent(new CustomEvent('dsh:task-board:approvals', { detail: { taskId } }))
            return
          }
          if (detail?.home === true) window.dispatchEvent(new Event('dsh:task-board:home'))
          if (typeof detail?.taskId === 'string') {
            controller.openTask(detail.taskId)
          } else if (detail?.openReview === true) {
            queueMicrotask(() => {
              window.dispatchEvent(new CustomEvent('dsh:task-board:open-review'))
            })
          }
        }
        window.addEventListener('dsh:task-board:open', onOpenBoard)
        disposers.push(() => { window.removeEventListener('dsh:task-board:open', onOpenBoard) })
        const desktop = (window as typeof window & {
          dshDesktop?: {
            onDeepLink?: (listener: (link: unknown) => void) => () => void
          }
        }).dshDesktop
        if (typeof desktop?.onDeepLink === 'function') {
          disposers.push(desktop.onDeepLink((raw) => {
            if (typeof raw !== 'object' || raw === null) return
            const link = raw as { kind?: unknown; id?: unknown }
            if (link.kind === 'task' && typeof link.id === 'string') {
              controller.openBoard()
              controller.openTask(link.id)
            } else if (link.kind === 'run' && typeof link.id === 'string') {
              controller.openRun(link.id)
            } else if (link.kind === 'session' && typeof link.id === 'string') {
              void openSessionFromDeepLink(link.id)
            }
          }))
        }
        disposers.push(ctx.provide('workspaceTaskNotes', notes.connect))
      } catch (error) {
        // DOM failures degrade the board, never the GUI.
        console.error('[dsh-task-board] mount failed:', error)
      }

      uiDisposer = () => {
        for (const dispose of disposers.splice(0)) dispose()
        scheduler.dispose()
        controller.dispose()
        uiDisposer = undefined
      }
    })().catch((error) => {
      console.error('[dsh-task-board] HostStore initialization failed:', error)
    }).finally(() => {
      mountPending = false
      if (desiredEnabled && uiDisposer === undefined) mountUi()
    })
  }
  const syncEnabled = (): void => {
    const snapshot = settingsScope.getSnapshot()
    const enabled = snapshot.status === 'ready'
      ? snapshot.value?.enabled ?? true
      : snapshot.status === 'unavailable'
    desiredEnabled = enabled
    if (enabled) mountUi()
    else {
      mountGeneration += 1
      uiDisposer?.()
    }
  }
  const stopSettings = settingsScope.subscribe(syncEnabled)
  ctx.effect(() => () => {
    stopSettings()
    desiredEnabled = false
    mountGeneration++
    uiDisposer?.()
  }, 'task-board: mounted UI')
  syncEnabled()
}
