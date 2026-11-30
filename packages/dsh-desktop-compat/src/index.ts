import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { createDesktopTaskBoardHostScheduleRunner } from './background-scheduler-runner.ts'
import {
  createQueueRecoveryScheduler,
  normalizeCancellationDecision,
} from './recovery.ts'
import { DesktopSkinStateService } from './skin-state.ts'
import { installToolCallArgumentNormalization } from './tool-call-normalization.ts'
import { installTranscriptBalanceGuard } from './transcript-balance.ts'
import { registerDesktopConversationImportRoute } from './conversation-import-route.ts'
import { registerDesktopWorkspaceFileOpenRoute } from './workspace-file-open-route.ts'
import { installSessionCheckpointRecovery } from './session-checkpoint-recovery.ts'
import { installSessionTitleCheckpoint } from './session-title-checkpoint.ts'
import { installControlToolApproval } from './control-tool-approval.ts'
import { installAgentWslTool } from './agent-wsl-tool.ts'
import { installNingbaiuse } from './ningbaiuse-tool.ts'
import { installVisualPreview } from './ningbaiuse-visual.ts'
import { ConnectorRegistryService } from './connectors/connector-registry-service.ts'
import { registerConnectorRoutes } from './connectors/connector-routes.ts'
import { registerWorkOfficePreset } from './connectors/work-office-preset.ts'
import { AcpAgentManager } from './acp/acp-agent-manager.ts'
import { registerAcpRoutes } from './acp/acp-routes.ts'

export const name = 'desktop-compat'
// The import route resolves the optional log-backed title service through
// ctx.get(), so a minimal Host composition without sessionTitle can still
// load Desktop Compat. The normal DSH composition provides the service and
// the route persists titles through it.
export const inject = ['llm', 'tools', 'webServer', 'workspaceRegistry', 'sessions']

/** Install Desktop-only compatibility behavior through public DSH hooks. */
export function apply(ctx: Context): void {
  new DesktopSkinStateService(ctx)
  const connectorRegistry = new ConnectorRegistryService(ctx)
  void connectorRegistry.init().catch((error) => {
    ctx.logger?.warn?.(`dsh-desktop-compat: connector registry init failed: ${error instanceof Error ? error.message : String(error)}`)
  })
  ctx.effect(() => () => connectorRegistry.dispose(), 'dsh-desktop-compat: connector registry cleanup')
  ctx.effect(() => registerConnectorRoutes(ctx, connectorRegistry), 'dsh-desktop-compat: connector HTTP routes')
  registerWorkOfficePreset(ctx)
  const acpManager = new AcpAgentManager(ctx)
  ctx.effect(() => () => { void acpManager.dispose() }, 'dsh-desktop-compat: ACP agent cleanup')
  ctx.effect(() => registerAcpRoutes(ctx, acpManager), 'dsh-desktop-compat: ACP HTTP routes')
  installToolCallArgumentNormalization(ctx)
  installTranscriptBalanceGuard(ctx)
  installSessionCheckpointRecovery(ctx)
  installSessionTitleCheckpoint(ctx)
  installControlToolApproval(ctx, { lookupConnectorRisk: name => connectorRegistry.matchToolRisk(name) })
  installAgentWslTool(ctx)
  installNingbaiuse(ctx)
  ctx.inject(['attachments', 'llm'], installVisualPreview)
  ctx.effect(
    () => registerDesktopWorkspaceFileOpenRoute(ctx),
    'dsh-desktop-compat: workspace native-open authority',
  )
  ctx.effect(
    () => registerDesktopConversationImportRoute(ctx),
    'dsh-desktop-compat: conversation import authority',
  )

  // Background execution is off by default. Electron passes this exact
  // process environment only after the user chose the persistent
  // minimize-to-tray/background-automation mode, so ordinary DSH Web and
  // Desktop's default quit behavior retain the browser-side scheduler.
  if (process.env.DSH_DESKTOP_BACKGROUND_AUTOMATION === '1') {
    ctx.inject(['agents', 'agentDefaultModel', 'sessions', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry'], (schedulerCtx) => {
      const runner = createDesktopTaskBoardHostScheduleRunner({
        agents: schedulerCtx.agents,
        defaultModel: schedulerCtx.agentDefaultModel,
        sessions: schedulerCtx.sessions,
        sessionPersistence: schedulerCtx.sessionPersistence,
        sessionQuery: schedulerCtx.sessionQuery,
        workspaceRegistry: schedulerCtx.workspaceRegistry,
      })
      return schedulerCtx.provide('taskBoardHostScheduleRunner', runner)
    })
  }

  const scheduleRecovery = createQueueRecoveryScheduler(queueMicrotask, (error) => {
    const detail = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`dsh-desktop-compat: queued turn recovery failed: ${detail}`)
  })

  ctx.on('agent/status', ({ agent, status }) => {
    scheduleRecovery(agent, status)
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    return normalizeCancellationDecision(exec, result, decision)
  })
}

export {
  connectorToolApprovalDecision,
  controlToolApprovalDecision,
  installControlToolApproval,
} from './control-tool-approval.ts'

export {
  ConnectorRegistryService,
  classifyConnectorFailure,
  resolveConnectorsHome,
  type ConnectorInstallRunnerSpec,
  type ConnectorRegistryDeps,
  type LoginChildProcessLike,
} from './connectors/connector-registry-service.ts'
export { ConnectorSecretVault, type SecretCipherAdapter } from './connectors/secret-vault.ts'
export { registerConnectorRoutes } from './connectors/connector-routes.ts'
export { registerWorkOfficePreset } from './connectors/work-office-preset.ts'
export { loadBuiltinCatalog } from './connectors/builtin-catalog.ts'
export * from './connectors/types.ts'

export {
  ANTIGRAVITY_ACP_AGENT,
  BUILTIN_ACP_PRESETS,
  AcpAgentManager,
  AcpComplianceError,
  assertAcpUsageAllowed,
  type AcpAgentManagerDeps,
} from './acp/acp-agent-manager.ts'
export {
  AcpClient,
  AcpClientError,
  assertWorkspaceContained,
  type AcpClientHandlers,
  type AcpClientLaunchOptions,
} from './acp/acp-client.ts'
export { registerAcpRoutes } from './acp/acp-routes.ts'
export * from './acp/types.ts'

export { installAgentWslTool } from './agent-wsl-tool.ts'

export {
  FRIENDLY_CANCELLED_MESSAGE,
  createQueueRecoveryScheduler,
  normalizeCancellationDecision,
  recoverQueuedTurns,
} from './recovery.ts'

export {
  DesktopSkinStateService,
  DesktopSkinStateStore,
  SKIN_STATE_END,
  SKIN_STATE_START,
  type DesktopSkinStateFace,
  type SkinLoaderEntry,
} from './skin-state.ts'

export {
  DESKTOP_COMPAT_PATCHES,
  validateCompatPatchRegistry,
  type DesktopCompatPatch,
} from './patch-registry.ts'

export {
  DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP,
  createDesktopTaskBoardHostScheduleRunner,
  type DesktopScheduledProject,
  type DesktopScheduledTaskEligibilityInput,
  type DesktopScheduledTaskOwnership,
  type DesktopScheduledRunInput,
  type DesktopScheduledRunReference,
  type DesktopScheduledRunResult,
  type DesktopScheduledTask,
  type DesktopTaskBoardHostScheduleRunner,
} from './background-scheduler-runner.ts'

export {
  installToolCallArgumentNormalization,
  normalizeToolCallArgumentStream,
  normalizeRedundantSandboxEscalation,
  normalizeWrappedToolCallArguments,
  type ToolCallArgumentNormalization,
  type ToolCallNormalizationDiagnostic,
  type ToolCallNormalizationReason,
} from './tool-call-normalization.ts'

export {
  balanceTranscriptMessages,
  extractToolCallsFromAssistantMessage,
  installTranscriptBalanceGuard,
  type TranscriptBalanceDiagnostic,
} from './transcript-balance.ts'

export {
  DESKTOP_WORKSPACE_FILE_OPEN_TARGET_PATH,
  createDesktopWorkspaceFileOpenRoute,
  registerDesktopWorkspaceFileOpenRoute,
  resolveDesktopWorkspaceFileOpenTarget,
} from './workspace-file-open-route.ts'

export {
  DESKTOP_CONVERSATION_IMPORT_PATH,
  createDesktopConversationImportRoute,
  importConversationIntoHost,
  registerDesktopConversationImportRoute,
} from './conversation-import-route.ts'
