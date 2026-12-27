import type { Context } from '@deepseek-ai/cordis';
import { type DesktopSkillDistillationSource } from './skill-distillation-source.ts';
import { createSkillEvaluationModel } from './skill-evaluation-model.ts';
import { installSkillReleaseProviders, type SkillReleaseSource } from './skill-release-provider.ts';
import { type WorkflowTriggerCoordinator } from './workflow-triggers.ts';
import { type ContextBudgetService } from './context-budget.ts';
import { type CacheOptimizerService } from './cache-optimizer.ts';
import { type LoopGuardService } from './loop-guard.ts';
import { installRelayDiagnostics } from './relay-diagnostics.ts';
export declare const name = "desktop-compat";
export declare const inject: string[];
declare module '@deepseek-ai/cordis' {
    interface Context {
        desktopReviewDeviceGate?: () => Promise<boolean>;
        desktopSkillDistillationSource?: DesktopSkillDistillationSource;
        desktopSkillEvaluationModel?: ReturnType<typeof createSkillEvaluationModel>;
        desktopSkillReleaseRuntime?: true;
        desktopSkillTrialCatalog?: {
            hasActiveTrial: NonNullable<SkillReleaseSource['hasActiveTrial']>;
            ensureProvider: ReturnType<typeof installSkillReleaseProviders>['ensureProvider'];
        };
        workflowTriggerCoordinator?: WorkflowTriggerCoordinator;
        contextBudget?: ContextBudgetService;
        cacheOptimizer?: CacheOptimizerService;
        loopGuard?: LoopGuardService;
        desktopRelayHistory?: ReturnType<typeof installRelayDiagnostics>;
    }
}
/** Install Desktop-only compatibility behavior through public DSH hooks. */
export declare function apply(ctx: Context): void;
export { connectorToolApprovalDecision, controlToolApprovalDecision, installControlToolApproval, } from './control-tool-approval.ts';
export { ConnectorRegistryService, classifyConnectorFailure, resolveConnectorsHome, type ConnectorInstallRunnerSpec, type ConnectorRegistryDeps, type LoginChildProcessLike, } from './connectors/connector-registry-service.ts';
export { ConnectorSecretVault, type SecretCipherAdapter } from './connectors/secret-vault.ts';
export { registerConnectorRoutes } from './connectors/connector-routes.ts';
export { registerWorkOfficePreset } from './connectors/work-office-preset.ts';
export { loadBuiltinCatalog } from './connectors/builtin-catalog.ts';
export * from './connectors/types.ts';
export { ANTIGRAVITY_ACP_AGENT, BUILTIN_ACP_PRESETS, AcpAgentManager, AcpComplianceError, assertAcpUsageAllowed, type AcpAgentManagerDeps, } from './acp/acp-agent-manager.ts';
export { AcpClient, AcpClientError, assertWorkspaceContained, type AcpClientHandlers, type AcpClientLaunchOptions, } from './acp/acp-client.ts';
export { registerAcpRoutes } from './acp/acp-routes.ts';
export { NingbaiusePlayStore, parsePlaySyncRecords } from './ningbaiuse-play-store.ts';
export { ENCRYPTED_SYNC_SCOPE_PATH } from './encrypted-sync-scope.ts';
export * from './acp/types.ts';
export { installAgentWslTool } from './agent-wsl-tool.ts';
export { FRIENDLY_CANCELLED_MESSAGE, createQueueRecoveryScheduler, normalizeCancellationDecision, recoverQueuedTurns, } from './recovery.ts';
export { DesktopSkinStateService, DesktopSkinStateStore, SKIN_STATE_END, SKIN_STATE_START, type DesktopSkinStateFace, type SkinLoaderEntry, } from './skin-state.ts';
export { DESKTOP_COMPAT_PATCHES, validateCompatPatchRegistry, type DesktopCompatPatch, } from './patch-registry.ts';
export { DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP, createDesktopTaskBoardHostScheduleRunner, type DesktopScheduledProject, type DesktopScheduledTaskEligibilityInput, type DesktopScheduledTaskOwnership, type DesktopScheduledRunInput, type DesktopScheduledRunReference, type DesktopScheduledRunResult, type DesktopScheduledTask, type DesktopTaskBoardHostScheduleRunner, } from './background-scheduler-runner.ts';
export { installToolCallArgumentNormalization, normalizeToolCallArgumentStream, normalizeRedundantSandboxEscalation, normalizeWrappedToolCallArguments, type ToolCallArgumentNormalization, type ToolCallNormalizationDiagnostic, type ToolCallNormalizationReason, } from './tool-call-normalization.ts';
export { balanceTranscriptMessages, extractToolCallsFromAssistantMessage, installTranscriptBalanceGuard, type TranscriptBalanceDiagnostic, } from './transcript-balance.ts';
export { DESKTOP_WORKSPACE_FILE_OPEN_TARGET_PATH, createDesktopWorkspaceFileOpenRoute, registerDesktopWorkspaceFileOpenRoute, resolveDesktopWorkspaceFileOpenTarget, } from './workspace-file-open-route.ts';
export { DESKTOP_CONVERSATION_IMPORT_PATH, createDesktopConversationImportRoute, importConversationIntoHost, registerDesktopConversationImportRoute, } from './conversation-import-route.ts';
