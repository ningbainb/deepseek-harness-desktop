/**
 * Host loader entry for the task-board plugin.
 *
 * The host half owns profile-isolated file persistence and a loopback,
 * same-origin route pair; it also announces the plugin to every agent.
 * The section registers while this plugin is in the host composition (mount /
 * DSH restart) and disappears when the plugin leaves it (unmount / restart),
 * so agents always know the board exists and how to cooperate with it. The
 * announcement can be turned off through the web settings plugin-configuration
 * surface (`announceToAgent`); the section then disappears live.
 */

import { boardActivity } from './host/workbench.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { SessionId, WorkspaceId } from '@ningbainb/dsh-user-scope'
import { HostTaskFileStore, resolveTaskBoardStatePath } from './host/file-store.ts'
import { makeTaskBoardRoutes } from './host/routes.ts'
import { fieldValue, type ConfigField } from './host/config-field.ts'
import { makeTaskBoardV3Routes } from './host/v3-routes.ts'
import { makeTaskBoardRunCostRoute } from './host/run-cost-route.ts'
import { makeDeliveryRoute } from './host/delivery-route.ts'
import type { DeliveryHistory } from './host/delivery-evidence.ts'
import { makeTaskBoardGrowthReportRoute } from './host/growth-report-route.ts'
import { DELEGATED_TASK_COST_SERVICE, type DelegatedTaskCostSource } from './core/delegated-cost.ts'
import { TASK_RUN_MODEL_METER_SERVICE, type TaskRunModelSource } from './core/task-run-model-meter.ts'
import {
  makeTaskBoardRunFeedbackRoute, makeTaskBoardSkillCandidateRoute, makeTaskBoardSkillDraftRoute, makeTaskBoardTaskReviewRoute,
  type SkillDraftArchive, type SkillDraftArtifacts,
} from './host/run-feedback-route.ts'
import { makeTaskBoardSkillEvaluationRoute, type SkillEvaluationCalendarPreview, type SkillEvaluationModel } from './host/skill-evaluation-route.ts'
import type { SkillEvaluationEpubPreview } from './host/skill-epub-evaluation.ts'
import { makeTaskBoardSkillDistillationRoute, type SkillDistillationSource } from './host/skill-distillation-route.ts'
import { makeTaskBoardSkillAutomationRoute } from './host/skill-automation-route.ts'
import { runSkillAutomationWhenIdle } from './host/skill-automation-runtime.ts'
import { makeTaskBoardSkillOptimizationRoute } from './host/skill-optimization-route.ts'
import { runSkillOptimizationWhenIdle } from './host/skill-optimization-runtime.ts'
import type { ScheduledGrowthScope } from './host/scheduled-growth-sqlite.ts'
import { makeTaskBoardSkillReleaseRoute } from './host/skill-release-route.ts'
import { createSkillReleaseSource, privateSkillTrialOwner } from './host/skill-release-source.ts'
import { HostTaskStoreV3, resolveTaskBoardV3StatePath } from './host/v3-file-store.ts'
import { HostDurableScheduler, type HostScheduledTaskRunner } from './host/durable-scheduler.ts'
import { createPersonalRoutineService, type PersonalRoutineService } from './host/personal-routines.ts'
import type { RoutineModelBudgetSource } from './core/task-scheduler-contract.ts'
import { GROWTH_MEMORY_REVIEW_IDLE_SERVICE, type GrowthMemoryReviewWhenIdle } from './core/growth-memory-idle.ts'
import { GROWTH_REPORT_MEMORY_SERVICE, type GrowthReportMemorySource } from './core/growth-report.ts'

/** Order of the announcement section within the tool-guidance band. */
const SECTION_ORDER = 200

export const inject = ['systemPrompt', 'webServer']

// Public 2.6 domain/Host seams. They are intentionally typed exports so the
// Desktop shell and Candidate fixture can compose them without reaching into
// unstable DSH Workspace or Session objects.
export * from './core/runs.ts'
export * from './core/store-v3.ts'
export * from './core/evidence.ts'
export * from './core/review.ts'
export * from './core/worktree-execution.ts'
export * from './core/workflow-compiler.ts'
export * from './host/v3-file-store.ts'
export * from './host/durable-scheduler.ts'
export * from './core/scheduler-authority.ts'

/** Model-facing announcement: plugin presence, capabilities, and limits. */
export const TASK_BOARD_GUIDANCE = '本机已安装 dsh-task-board 插件（DSH Web GUI 的任务看板）：侧边栏「任务看板」入口；在 dsh-web-ui 插件全家桶仓库（packages/dsh-task-board）统一维护，经聚合包 web-ui-all 一键安装。能力：多列看板管理任务；任务可真实执行（驱动 agent 会话）；任务支持 5 段 cron 定时执行（如 0 23 * * *）；Desktop 2.6 可记录 Project、Task Run 和派生 Evidence，并在 Runtime Provider 支持时使用受控 Git Worktree 审核。Desktop 2.7 在用户明确开启后台自动化且 Runtime Provider 提供 host-job adapter 时，可由 Host 以租约、时区 cron 和确定性 TaskRun 认领计划；否则保留浏览器调度回退，避免双执行。数据保存到当前 DSH profile 的 state/task-board/tasks-v3.sqlite，并兼容旧 Host 与浏览器 localStorage v1；缺少 Worktree 能力会明确回退 shared-workspace，不伪造隔离状态。限制：应用完全退出后不承诺调度继续执行；执行消耗 API 额度。用户提到「任务看板 / 看板 / 定时任务」时即指本插件，请据此协作。'

/**
 * Settings namespace of the board's announcement capability — the section the
 * web settings surface edits. Spelled here rather than imported: the browser
 * half spells the same value and must not depend on a Host package.
 */
export const TASK_BOARD_SETTINGS_NAMESPACE = 'task-board'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'workbench/task-changed'(sessionId: string): void
    'task-board/execution-finished'(event: { taskId: string; status: 'done' | 'failed'; title: string; sessionId: string }): void
    'task-board/task-deleted'(taskId: string): void
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
  interface Context {
    /**
     * Optional Runtime Provider adapter. Desktop supplies it only after the
     * user has opted into background automation; ordinary dsh web leaves it
     * absent and keeps the legacy browser scheduler as the explicit fallback.
     */
    taskBoardHostScheduleRunner?: HostScheduledTaskRunner
    taskBoardPersonalRoutines?: PersonalRoutineService
    taskBoardRoutineModelBudget?: RoutineModelBudgetSource
  }
}

/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /**
   * When true (default), a system-prompt section announces the board to every
   * agent. Set false to keep the board silent in prompts; agents then learn
   * about it only when the user mentions it.
   */
  announceToAgent?: boolean
  /** Master switch for the plugin (browser half + host announcement). */
  enabled?: boolean
  /** Profile whose state directory owns this ledger (defaults to DSH_PROFILE/web). */
  profileName?: string
}

export const Config = z.object({
  announceToAgent: z.boolean().default(true).volatile(),
  enabled: z.boolean().default(true).volatile(),
  profileName: z.string().default(process.env.DSH_PROFILE ?? 'web'),
})

type LiveConfig = { announceToAgent?: ConfigField<boolean>; enabled?: ConfigField<boolean>; profileName?: string }

/** Schema default, re-read for hand-built test contexts (the loader applies them normally). */
const DEFAULT_ANNOUNCE = true

/**
 * Register the board's announcement section, gated on the composition entry's
 * `announceToAgent` (and the live settings value once the web settings
 * surface is served). The section is re-registered whenever the source
 * changes, so a settings edit takes effect without a restart.
 * @param ctx - the plugin context (systemPrompt injected).
 * @param config - resolved plugin config (schema defaults applied by the loader).
 */
export function apply(ctx: Context, config?: LiveConfig): void {
  const profileName = config?.profileName ?? process.env.DSH_PROFILE ?? 'web'
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const fileStore = new HostTaskFileStore({
    path: resolveTaskBoardStatePath(dshHome, profileName),
  })
  ctx.effect(() => {
    const family = makeTaskBoardRoutes(fileStore)
    const disposers = family.routes.map(route => ctx.webServer.register(route))
    return () => {
      family.dispose()
      for (const dispose of disposers) dispose()
    }
  }, 'task-board: host file store')
  const v3Store = new HostTaskStoreV3({
    path: resolveTaskBoardV3StatePath(dshHome, profileName),
    v2Path: resolveTaskBoardStatePath(dshHome, profileName),
    storage: 'sqlite',
  })
  let hostScheduler: HostDurableScheduler | undefined
  let scheduledGrowthOwner: ((run: ScheduledGrowthScope) => string | undefined) | undefined
  let taskReviewOwner: (() => string | undefined) | undefined
  let autoDistillWhenIdle: ((allowsIdleWork: () => boolean | Promise<boolean>) => Promise<boolean>) | undefined
  let optimizeWhenIdle: ((allowsIdleWork: () => boolean | Promise<boolean>) => void) | undefined
  ctx.effect(() => async () => {
    await hostScheduler?.dispose()
    await v3Store.close()
  }, 'task-board: v3 ledger database')
  ctx.effect(() => {
    const board = boardActivity(v3Store, sessionId => ctx.emit('workbench/task-changed', sessionId), {
      onExecutionFinished: event => ctx.emit('task-board/execution-finished', event),
      onTaskDeleted: taskId => ctx.emit('task-board/task-deleted', taskId),
    })
    void board.source.read().catch(() => {})
    const dispose = ctx.provide('workbenchBoard', board.source)
    return () => { dispose(); board.dispose() }
  })
  const schedulerStatus = {
    status: () => hostScheduler?.status() ?? {
      available: false,
      mode: 'client-fallback' as const,
      provider: 'unavailable' as const,
      reason: 'Runtime Provider host-job capability is unavailable; browser scheduler remains active.',
    },
  }
  ctx.effect(() => {
    const family = makeTaskBoardV3Routes(v3Store, { scheduler: schedulerStatus })
    const disposers = family.routes.map(route => ctx.webServer.register(route))
    return () => {
      family.dispose()
      for (const dispose of disposers) dispose()
    }
  }, 'task-board: v3 Host file store')
  ctx.inject(['userScope'], feedbackCtx => {
    const userScope = feedbackCtx.userScope
    const localScope = () => {
      if (!fieldValue(config?.enabled, true)) return undefined
      const scope = userScope.currentScope() ?? userScope.desktopScope()
      return scope?.source === 'desktop' && userScope.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed
        ? scope : undefined
    }
    const sessionOwner = (sessionId: string) => {
      const scope = localScope()
      if (scope === undefined || !userScope.canAccess(scope, { kind: 'session', sessionId: sessionId as SessionId }).allowed) return undefined
      const ownsRun = userScope.snapshot().sessions.some(session => session.sessionId === sessionId && session.createdByPrincipalId === scope.principalId)
      return ownsRun ? scope.principalId : undefined
    }
    let releaseSource: ReturnType<typeof createSkillReleaseSource> | undefined
    const releaseChanged = () => { releaseSource?.changed() }
    const releaseRuntimeReady = () => releaseSource !== undefined
      && feedbackCtx.get('desktopSkillReleaseRuntime' as never, false) === true
    const feedback = makeTaskBoardRunFeedbackRoute(v3Store, sessionOwner, releaseChanged)
    const runCostOwner = (sessionId: string) => {
      const scope = userScope.currentScope()
      return scope?.source === 'desktop' && scope.principalId === userScope.desktopScope()?.principalId ? sessionOwner(sessionId) : undefined
    }
    const runCost = makeTaskBoardRunCostRoute(v3Store, runCostOwner, () =>
      feedbackCtx.get(DELEGATED_TASK_COST_SERVICE, false) as DelegatedTaskCostSource | undefined)
    const modelMeter: TaskRunModelSource = input => v3Store.createTaskRunModelMeter(input, sessionOwner)
    const disposeModelMeter = feedbackCtx.provide(TASK_RUN_MODEL_METER_SERVICE, modelMeter)
    const owner = () => localScope()?.principalId
    taskReviewOwner = owner
    const privateRunOwner = privateSkillTrialOwner(userScope, () => true)
    const privateWorkspaceRunOwner = (run: ScheduledGrowthScope) => {
      const scope = localScope()
      if (scope !== undefined && privateRunOwner(run.sessionId, { workspaceId: run.workspaceId }) === scope.principalId
        && userScope.canAccess(scope, { kind: 'workspace', workspaceId: run.workspaceId as WorkspaceId }).allowed) return scope.principalId
      return undefined
    }
    const canReadRun = (principal: string, run: ScheduledGrowthScope) => privateWorkspaceRunOwner(run) === principal
    scheduledGrowthOwner = privateWorkspaceRunOwner
    const reportOwner = () => {
      const scope = userScope.currentScope()
      if (scope?.source !== 'desktop' || scope.principalId !== userScope.desktopScope()?.principalId) return undefined
      return owner() === scope.principalId ? scope.principalId : undefined
    }
    const growthReport = makeTaskBoardGrowthReportRoute((readOwner, window) => v3Store.growthReport(readOwner, window, canReadRun), reportOwner, () => {
      const source: unknown = feedbackCtx.get(GROWTH_REPORT_MEMORY_SERVICE as never, false)
      return typeof source === 'function' ? source as GrowthReportMemorySource : undefined
    })
    const routineBudget: RoutineModelBudgetSource = principal => {
      const activeOwner = owner()
      if (activeOwner === undefined) return undefined
      const resolvedPrincipal = principal === activeOwner || principal === 'scheduled-task'
        ? activeOwner
        : undefined
      if (resolvedPrincipal === undefined) return undefined
      const currentOwner = () => owner() === resolvedPrincipal ? resolvedPrincipal : undefined
      return {
        admit: request => v3Store.routineModelBudget(currentOwner, { kind: 'admit', request }),
        settle: result => v3Store.routineModelBudget(() => resolvedPrincipal, { kind: 'settle', result }),
        listUnsettled: () => v3Store.routineModelBudget(currentOwner, { kind: 'list-unsettled' }),
      } as ReturnType<RoutineModelBudgetSource>
    }
    const disposeRoutineBudget = feedbackCtx.provide('taskBoardRoutineModelBudget', routineBudget)
    const skillDraftArchive = () => {
      const builder: unknown = feedbackCtx.get('utilityKitSkillDraftArchive' as never)
      return typeof builder === 'function' ? builder as SkillDraftArchive : undefined
    }
    const skillDraftArtifacts = () => {
      const artifacts: unknown = feedbackCtx.get('utilityKitSkillDraftArtifacts' as never)
      return typeof artifacts === 'object' && artifacts !== null && 'format' in artifacts && 'pack' in artifacts
        && typeof artifacts.format === 'function' && typeof artifacts.pack === 'function' ? artifacts as SkillDraftArtifacts : undefined
    }
    const distillationSource = () => {
      const source = feedbackCtx.get('desktopSkillDistillationSource' as never, false) as SkillDistillationSource | undefined
      return typeof source?.read === 'function' ? source : undefined
    }
    const canDistill = () => distillationSource() !== undefined && skillDraftArtifacts() !== undefined
    const statistics = makeTaskBoardTaskReviewRoute(v3Store, owner, () => skillDraftArchive() !== undefined, () => skillDraftArtifacts() !== undefined,
      canDistill, canDistill)
    const skillDraft = makeTaskBoardSkillDraftRoute(v3Store, owner, skillDraftArchive)
    const skillCandidates = makeTaskBoardSkillCandidateRoute(v3Store, owner, skillDraftArtifacts)
    const skillDistillation = makeTaskBoardSkillDistillationRoute(v3Store, owner, distillationSource, canReadRun, skillDraftArtifacts)
    const skillAutomation = makeTaskBoardSkillAutomationRoute(v3Store, owner, () => hostScheduler?.status().available === true && canDistill(), canReadRun)
    const automationLifetime = new AbortController()
    const prepareWhenIdle: NonNullable<typeof autoDistillWhenIdle> = allowsIdleWork => runSkillAutomationWhenIdle(v3Store, {
      reviewOwner: owner, resolveSource: distillationSource, resolveArtifacts: skillDraftArtifacts, canReadRun,
    }, allowsIdleWork, automationLifetime.signal)
    autoDistillWhenIdle = prepareWhenIdle
    const resolveModel = () => {
      const model = feedbackCtx.get('desktopSkillEvaluationModel' as never, false) as SkillEvaluationModel | undefined
      return typeof model?.providers === 'function' && typeof model.models === 'function' && typeof model.prepare === 'function'
        ? model : undefined
    }
    const resolveCalendarPreview = () => {
      const preview: unknown = feedbackCtx.get('utilityKitCalendarPreview' as never, false)
      return typeof preview === 'function' ? preview as SkillEvaluationCalendarPreview : undefined
    }
    const resolveEpubPreview = () => {
      const preview = feedbackCtx.get('utilityKitEpubPreview' as never, false) as SkillEvaluationEpubPreview | undefined
      return typeof preview?.generate === 'function' && typeof preview.unpack === 'function' ? preview : undefined
    }
    const release = { ready: releaseRuntimeReady, changed: releaseChanged }
    const skillEvaluations = makeTaskBoardSkillEvaluationRoute(v3Store, owner, resolveModel, release, resolveCalendarPreview, resolveEpubPreview)
    const optimization = { reviewOwner: owner, resolveModel, resolveArtifacts: skillDraftArtifacts, resolveCalendarPreview, release }
    const skillOptimization = makeTaskBoardSkillOptimizationRoute(v3Store, optimization, () => hostScheduler?.status().available === true)
    let optimizing: Promise<void> | undefined
    const startOptimization: NonNullable<typeof optimizeWhenIdle> = allowsIdleWork => {
      if (optimizing !== undefined) return
      // A paired run can outlast a scheduler tick. Foreground and scheduled
      // runs retain their priority through the live admission check.
      optimizing = runSkillOptimizationWhenIdle(v3Store, optimization, allowsIdleWork, automationLifetime.signal)
        .then(() => undefined, () => { feedbackCtx.logger.warn('task-board: idle skill optimization interrupted') })
        .finally(() => { optimizing = undefined })
    }
    optimizeWhenIdle = startOptimization
    feedbackCtx.inject(['agents'] as never, trialCtx => {
      const agents = trialCtx.get('agents' as never, false) as { get(sessionId: SessionId): unknown } | undefined
      if (!agents || typeof agents.get !== 'function') return
      const trialOwner = privateSkillTrialOwner(userScope, sessionId => agents.get(sessionId) != null)
      const source = createSkillReleaseSource(v3Store, (sessionId, use) =>
        fieldValue(config?.enabled, true) ? trialOwner(sessionId, use) : undefined)
      releaseSource = source
      const disposeSource = trialCtx.provide('taskBoardSkillReleaseSource' as never, source as never)
      const skillReleases = makeTaskBoardSkillReleaseRoute(v3Store, owner,
        () => trialCtx.get('desktopSkillReleaseRuntime' as never, false) === true, source.changed)
      const disposeRoute = trialCtx.webServer.register(skillReleases)
      return () => {
        if (releaseSource === source) releaseSource = undefined
        disposeRoute()
        disposeSource()
      }
    })
    feedbackCtx.inject(['sessionQuery'] as never, queryCtx => {
      const history = queryCtx.get('sessionQuery' as never, false) as DeliveryHistory | undefined
      if (!history?.readEvent) return
      const lifetime = new AbortController()
      const dispose = queryCtx.webServer.register(makeDeliveryRoute(v3Store, {
        owner: reportOwner, canReadRun, history, model: resolveModel, budget: routineBudget, lifetime: lifetime.signal,
      }))
      return () => { lifetime.abort(); dispose() }
    })
    const disposers = [feedback, runCost, growthReport, statistics, skillDraft, skillCandidates, skillDistillation, skillAutomation, skillEvaluations, skillOptimization]
      .map(route => feedbackCtx.webServer.register(route))
    return async () => {
      if (scheduledGrowthOwner === privateWorkspaceRunOwner) scheduledGrowthOwner = undefined
      if (taskReviewOwner === owner) taskReviewOwner = undefined
      if (autoDistillWhenIdle === prepareWhenIdle) autoDistillWhenIdle = undefined
      if (optimizeWhenIdle === startOptimization) optimizeWhenIdle = undefined
      automationLifetime.abort()
      disposeRoutineBudget()
      disposeModelMeter()
      for (const dispose of disposers) dispose()
      await optimizing
    }
  })
  // This optional dependency is intentionally not part of the base `inject`
  // list: the browser-only runtime does not provide it. When a Desktop Runtime
  // Provider exposes a host-job adapter, the scheduler starts and the fixed
  // status route atomically flips clients to Host ownership.
  ctx.inject(['taskBoardHostScheduleRunner'], (schedulerCtx) => {
    const runner = schedulerCtx.taskBoardHostScheduleRunner
    if (runner === undefined || !fieldValue(config?.enabled, true)) return
    const scheduler = new HostDurableScheduler({
      store: v3Store,
      runner,
      ownerId: `task-board-${randomUUID()}`,
      scheduledGrowthOwner: run => scheduledGrowthOwner?.(run),
      reviewWhenIdle: async allowsIdleWork => {
        await v3Store.recapTaskReviewsIfDue(() => taskReviewOwner?.(), allowsIdleWork)
        await autoDistillWhenIdle?.(allowsIdleWork)
        const reviewMemory = schedulerCtx.get(GROWTH_MEMORY_REVIEW_IDLE_SERVICE as never, false) as GrowthMemoryReviewWhenIdle | undefined
        await reviewMemory?.(allowsIdleWork).catch(() => {})
        optimizeWhenIdle?.(allowsIdleWork)
      },
    })
    hostScheduler = scheduler
    scheduler.start()
    const disposeRoutines = runner.taskOwnership.supportsPersonalRoutines === true
      ? schedulerCtx.provide('taskBoardPersonalRoutines', createPersonalRoutineService(v3Store))
      : undefined
    return () => {
      disposeRoutines?.()
      return scheduler.dispose().finally(() => {
        if (hostScheduler === scheduler) hostScheduler = undefined
      })
    }
  })

  // The live source the announcement reads: the settings section once the web
  // settings surface is served, the composition entry otherwise
  // (the settings service swaps it when the namespace registers).
  const current = (): Config => ({
    announceToAgent: fieldValue(config?.announceToAgent, true),
    enabled: fieldValue(config?.enabled, true),
    profileName: config?.profileName,
  })
  let disposeSection: (() => void) | undefined

  // Register (or drop) the announcement to match the current source. The
  // section is kept under one disposer: re-registering first tears the old
  // one down so a duplicate-name registration never throws.
  const sync = (): void => {
    if (disposeSection !== undefined) {
      disposeSection()
      disposeSection = undefined
    }
    if ((current().enabled ?? true) === false) return
    if ((current().announceToAgent ?? DEFAULT_ANNOUNCE) === false) return
    disposeSection = ctx.systemPrompt.section({
      name: 'plugin:task-board',
      order: SECTION_ORDER,
      text: TASK_BOARD_GUIDANCE,
    })
  }

  ctx.on('loader/volatile-update', sync)

  // Initial registration from the composition entry (covers deployments with
  // no settings service, whose section installation never fires its hooks).
  sync()
}
