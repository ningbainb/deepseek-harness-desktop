import { readFileIfPresent } from './read-file-if-present.mjs'
import { installElectronPrivacyGuard, watchDesktopNetworkPolicy } from './electron-privacy-guard.mjs'
import { createDesktopProviderHostReader } from './runtime-privacy-provider-hosts.mjs'
import { isModelCatalogPath } from './model-catalog-route.mjs'
import { spawnSync } from 'node:child_process'
import { homedir, release as osRelease } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'

import { applyWindowIcon, resolveAppIconPath } from './app-icon.mjs'
import { createAcpInteractionSigner } from './acp-interaction.mjs'
import { createFileOrganizationUndo } from './file-organization-undo.mjs'
import { resolveDesktopVersion } from './app-version.mjs'
import { createDesktopDataMigration } from './desktop-data-migration.mjs'
import { resolveDesktopDataLocation } from './desktop-data-location.mjs'
import { pathExists, STAGED_PROFILE_CONFLICT } from './profile-files.mjs'
import { recoverPowerLossStartupState } from './startup-crash-recovery.mjs'
import {
  CLOSE_BEHAVIORS,
  createCloseBehaviorController,
  createCloseBehaviorUpdater,
  DesktopClosePreferencesStore,
  isBackgroundAutomationEnabled,
} from './close-behavior.mjs'
import {
  GITHUB_DOWNLOADS_URL,
  GITHUB_FEEDBACK_URL,
  GITHUB_PROJECT_URL,
  AFDIAN_SPONSOR_URL,
  PRIVACY_POLICY_URL,
} from './community-links.mjs'
import { downloadsDirectoryOf, promptForDownloadDestination } from './download-destination.mjs'
import { DockNudgeStore } from './dock-nudge-state.mjs'
import { createDesktopToolNavigator } from './desktop-tool-navigation.mjs'
import { BoundedLogStore, sanitizeLogLine } from './log-store.mjs'
import {
  DESKTOP_LAN_GATEWAY_BASE_ENV,
  DesktopLanGateway,
  DesktopLanGatewayStore,
  desktopLanGatewayBaseUrl,
  validateDesktopLanGatewayBaseUrl,
} from './local-lan-gateway.mjs'
import { createDesktopIngress, registerDesktopProtocolClient } from './desktop-ingress.mjs'
import { CommunityHomeMigration } from './community-home-migration.mjs'
import { createDesktopStartupMigrations } from './desktop-startup-migrations.mjs'
import { DesktopV41Migration } from './desktop-v41-migration.mjs'
import { DesktopV42Migration, DesktopV53Migration } from './desktop-v42-migration.mjs'
import { LegacyPluginRecovery } from './legacy-plugin-recovery.mjs'
import { createRuntimePresentationGuard, waitForRuntimeRoot } from './runtime-presentation.mjs'
import { createDesktopInstallPreparation } from './install-preparation.mjs'
import { ControlCenterStore } from './control-center.mjs'
import { createDesktopCredentialHandoff } from './connectors/runtime-credential-storage.mjs'
import { createDesktopReviewDeviceGate, RUNTIME_REVIEW_DEVICE_GATE_ENV } from './runtime-review-device-gate.mjs'
import { registerExtensionIpc } from './extension-ipc.mjs'
import { createCommunityMarketService } from './extensions/community-market.mjs'
import { DESKTOP_COMMUNITY_INDEX_URL } from './dock-pages.mjs'
import {
  assertExternalPluginDescriptor,
  ExternalPluginSourceResolver,
  revalidateExternalPluginSource,
  stageExternalPluginSource,
} from './external-plugin-source.mjs'
import { writePrimaryFullUserOverlay } from './primary-full-user-overlay.mjs'
import { FreeModePermissionStore } from './free-mode-permission-store.mjs'
import { createManagedGitRuntimeService } from './managed-git-runtime-service.mjs'
import { DESKTOP_SURFACES, desktopContractForSurface, DESKTOP_API_VERSION } from './desktop-contract.mjs'
import { DesktopSurfaceRegistry } from './desktop-surfaces.mjs'
import {
  createHostCompatibilityProvider,
} from './extensions/plugin-compatibility.mjs'
import { PluginStagingManager } from './extensions/plugin-staging.mjs'
import { PluginManager, resolvePnpmCliPath } from './extensions/plugins.mjs'
import { PluginRegistry } from './extensions/plugin-registry.mjs'
import { defaultSkillRoots, discoverSkills } from './extensions/skills.mjs'
import {
  QqBotBindingService,
  QqBotCredentialStore,
} from './extensions/qqbot.mjs'
import { applyQqBotProfileEnabled } from './extensions/qqbot-profile-patch.mjs'
import { publicUpdateStatus, registerDesktopIpc, registerDesktopStartupIpc } from './ipc.mjs'
import { DesktopScreenshotShortcutStore, installDesktopScreenshotSelection } from './screenshot-selection.mjs'
import { registerDesktopEncryptedSync } from './sync/desktop.mjs'
import {
  UNSIGNED_MAC_PREVIEW_REASON,
  inspectMacCodeSignature,
  resolveUpdateAvailability,
} from './unsigned-mac-preview.mjs'
import { installApplicationMenu, installEditContextMenu, installTrayResidencyShortcut } from './menu.mjs'
import { installNavigationPolicy } from './navigation-policy.mjs'
import { createRelayBrowserReturn } from './relay-browser-return.mjs'
import { createDesktopNetworkDiagnostics } from './network-diagnostics.mjs'
import {
  applyElectronProxyConfiguration,
  createElectronSessionGet,
  describeDesktopProxyConfiguration as describeProxyConfiguration,
  resolveDesktopNetworkPlan,
  resolveDesktopProxyConfiguration as resolveProxyConfiguration,
  runtimeProxyEnvironmentFor,
} from './network-proxy.mjs'
import {
  readLegacyCredentialCompatibility,
  validateLegacyCredentialEnvironment,
} from './legacy-credential-compat.mjs'
import { builtinsFallbackNotification, DesktopNotificationService, sessionRecoveryNotification } from './notifications.mjs'
import { startQqBotConnector } from './optional-integrations.mjs'
import {
  DesktopPluginRecovery,
  PluginRecoveryStore,
} from './plugin-recovery.mjs'
import { ensurePrimaryRuntimeFullUserPermission } from './primary-runtime-permission.mjs'
import { ProductMetricsRecorder } from './product-metrics.mjs'
import { ProductAnalyticsIdentityStore } from './product-analytics-state.mjs'
import {
  AutomaticRepairRunner,
  discoverAutomaticRepairCommands,
} from './automatic-repair-runner.mjs'
import { directStartupFallbackCopy, projectDirectStartupState } from './repair-state.mjs'
import {
  AGENT_TEAM_PROFILE_BUNDLE,
  AGENT_TEAM_VERSION,
  BUILTIN_BUNDLES,
  classifyDesktopProfileBootstrapFailure,
  DESKTOP_PROFILE_FAILURE_CATEGORIES,
  ensureDesktopProfile,
  isDesktopProfileWriteConflict,
  readAgentTeamProfileEnabled,
  resolveDshCliPath,
  resolvePackageRoot,
  resolveStartupPackages,
  beginAgentTeamProfileChange,
  confirmAgentTeamProfileChoice,
} from './profile.mjs'
import { createRuntimeBaseline, resolveHostPackageVersion } from './runtime-baseline.mjs'
import { validateProtectedRuntimeGraph } from './runtime-graph-validator.mjs'
import { auditRuntimeIntegrity, migrateLegacyRuntimeIntegrity } from './runtime-integrity-audit.mjs'
import { DESKTOP_RUNTIME_PACKAGE_POLICY } from './runtime-package-policy.mjs'
import { WebProfileMigrationService } from './profile-migration.mjs'
import { PresetService } from './presets/preset-service.mjs'
import { persistRuntimePort, selectPreferredRuntimePort } from './runtime-port.mjs'
import { installRendererPermissions } from './renderer-permissions.mjs'
import { desktopRuntimeOrigin } from './runtime-origin.mjs'
import { installSettingsWindow } from './settings-window.mjs'
import { exportStartupDiagnostics } from './startup-diagnostics.mjs'
import { SettingsWindowStateStore } from './settings-window-state.mjs'
import { applyStarPromptSurface, installStarPromptSurface, STAR_PROMPT_VERSION, StarPromptStore } from './star-prompt.mjs'
import { readVersionPromptState } from './version-prompt-state.mjs'
import { applyReleaseGuideSurface, getReleaseGuide, installReleaseGuideSurface, RELEASE_GUIDE_VERSION, ReleaseGuideStore } from './release-guide.mjs'
import { createDesktopTerminalPanel } from './terminal-window.mjs'
import { TerminalShellPreferencesStore } from './terminal-shell-preferences.mjs'
import { ProductTelemetryClient } from './telemetry-client.mjs'
import { resolveTelemetryEndpoint } from './telemetry-config.mjs'
import { normalizeProductContext } from './telemetry-events.mjs'
import { parseValueModeRuntimeTelemetryLine } from './value-mode-telemetry.mjs'
import { DESKTOP_PROFILE_NAME, MANAGED_DESKTOP_PROFILE_NAMES, desktopCandidateProfileName, desktopProfileDirectory, isDesktopProfileName } from './desktop-profile-identity.mjs'
import { DEFAULT_STARTUP_TIMEOUT_MS, DshRuntimeController, resolveDesktopRuntimeHost } from './runtime-controller.mjs'
import { ActiveRuntimeProvider, DshRuntimeProvider, RUNTIME_PROVIDER_ID } from './runtime-provider.mjs'
import { RUNTIME_RELOCATION_VERIFY_ENV } from './runtime-readiness.mjs'
import {
  installDesktopRuntimeProtocol,
  registerDesktopRuntimeScheme,
  registerDesktopRuntimeStreamIpc,
} from './runtime-electron-transport.mjs'
import { RepairIncidentStore } from './repair-incident-store.mjs'
import { resolveRepairModelAvailability } from './repair-model-availability.mjs'
import { RepairRuntimeController } from './repair-runtime-controller.mjs'
import { RepairTransactionManager } from './repair-transaction.mjs'
import { createRegisteredRepairChecks, RepairVerifier } from './repair-verifier.mjs'
import { StartupRepairCoordinator } from './startup-repair-coordinator.mjs'
import { formatStartupActivity } from './startup-activity.mjs'
import { particleBootCss } from './ui/whale-particles.mjs'
import { openWorkspaceFile } from './workspace-files.mjs'
import { assertRuntimeIntegrity, resolveRuntimeCriticalFiles } from './runtime-integrity.mjs'
import {
  assessRuntimeSupport,
  readKnownGoodRuntimeEvidence,
  readRuntimePackageVersion,
  readRuntimeSupportMatrix,
  runtimeInstallationRepairDetail,
  runtimeSupportStartupLogDetails,
  verifyRuntimeFileEvidence,
} from './runtime-support-policy.mjs'
import {
  assessCandidateRuntimeSupport,
  candidateRuntimeOptions,
  normalizeCandidateRuntimeEvidence,
} from './runtime-candidate-policy.mjs'
import { DesktopUpdateController, loadElectronAutoUpdater } from './updater.mjs'
import { DesktopUpdateCheckStore } from './update-check-state.mjs'
import { parseUpdateMirrors, probeUpdateSource, UpdateDownloadRouter } from './update-mirrors.mjs'
import { parseUpdateShutdownRequest, writeUpdateShutdownReceipt } from './update-shutdown-receipt.mjs'
import { UpdateAnalyticsReceiptStore } from './update-analytics-receipt.mjs'
import { DesktopUpdateChannelStore } from './update-channel-preferences.mjs'
import { hasExistingDesktopState, initialUpdateChannel } from './release-channel.mjs'
import { installUpdateSurface } from './update-surface.mjs'
import {
  DesktopTrayLifecycle,
  preserveDarwinMainWindowOnClose,
  restoreDarwinMainWindowOnActivate,
  restoreDesktopWindow,
  shouldQuitWhenAllWindowsClosed,
} from './tray-lifecycle.mjs'
import { USER_PLUGIN_ARCHIVE_RECOVERY_CODES, UserPluginArchive } from './user-plugin-archive.mjs'
import { applyWindowChrome, decorateDesktopRuntimeUrl, getWindowChromeTheme, installWindowChrome, setWindowChromeTheme } from './window-chrome.mjs'
import { preparePersistedSkinRequest, syncPersistedSkinToMain } from './desktop-skin-sync.mjs'
import { desktopLocalPath } from './desktop-remote-path.mjs'
import { installConversationPolish } from './conversation-polish.mjs'
import { installConversationSkills } from './conversation-skills.mjs'
import { attachWindowStatePersistence, loadWindowStateForRestore } from './window-state.mjs'
import { ConversationImportService } from './conversation-import/service.mjs'
import { createUpdateShutdownCoordinator } from './update-shutdown-coordinator.mjs'
import { DESKTOP_DISTRIBUTION_IDENTITY, desktopDeepLink } from './distribution-identity.mjs'
import { loadVerifiedPackagedUpdateConfiguration } from './update-identity.mjs'
import {
  createDesktopWindowFactory,
  createMainWindow,
  SECONDARY_WINDOW_PARTITION,
  secondaryWindowWebPreferences,
} from './window-factory.mjs'

const SOURCE_DIR = dirname(fileURLToPath(import.meta.url))
const MAIN_PRELOAD_PATH = join(SOURCE_DIR, 'preload-main.cjs')
const DOCK_SETTINGS_PRELOAD_PATH = join(SOURCE_DIR, 'preload-dock-settings.cjs')
const EXTENSION_PRELOAD_PATH = join(SOURCE_DIR, 'preload-extension.cjs')
const STARTUP_PATH = join(SOURCE_DIR, 'ui', 'startup.html')
const STARTUP_URL = pathToFileURL(STARTUP_PATH).href
const isStartupDocument = url => url.split(/[?#]/u, 1)[0] === STARTUP_URL
const EXTENSIONS_PATH = join(SOURCE_DIR, 'ui', 'extensions.html')
const HANDOFF_PATH = join(SOURCE_DIR, 'ui', 'handoff.html')
const COMMUNITY_PATH = join(SOURCE_DIR, 'ui', 'community.html')

export { SECONDARY_WINDOW_PARTITION, secondaryWindowWebPreferences }

/** Planned Extension Dock restarts keep the current renderer visible. */
export function runtimeStatusNeedsStartupSurface(status, { extensionMaintenance = false } = {}) {
  const state = status?.state
  if (state === 'crashed') return true
  if (state === 'stopping' || state === 'restarting') return extensionMaintenance !== true
  return false
}

function runtimeHome() {
  return process.env.DSH_HOME || join(homedir(), DESKTOP_DISTRIBUTION_IDENTITY.defaultHomeDirectoryName)
}

function runtimeWorkspace(app) {
  if (!app.isPackaged) return join(SOURCE_DIR, '..', '..', '..')
  return homedir()
}

export function prioritizeRuntimeBinPathEntries(runtimeBin, pathEntries, { platform = process.platform } = {}) {
  if (typeof runtimeBin !== 'string' || runtimeBin.length === 0) {
    throw new TypeError('Desktop runtime-bin path is required')
  }
  if (!Array.isArray(pathEntries) || pathEntries.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
    throw new TypeError('Desktop child PATH entries are invalid')
  }
  const identity = (entry) => platform === 'win32' ? entry.toLowerCase() : entry
  const runtimeBinIdentity = identity(runtimeBin)
  return Object.freeze([
    runtimeBin,
    ...pathEntries.filter((entry) => identity(entry) !== runtimeBinIdentity),
  ])
}

export function desktopRuntimeEnvironmentFor({
  credentialEnvironment = {},
  proxyEnvironment = {},
  qqBotCredentials,
  backgroundAutomation = false,
  fullUser = false,
  lanGatewayBaseUrl,
} = {}) {
  if (typeof fullUser !== 'boolean') {
    throw new TypeError('fullUser must be a boolean')
  }
  const normalizedCredentialEnvironment = validateLegacyCredentialEnvironment(credentialEnvironment)
  const normalizedLanGatewayBaseUrl = validateDesktopLanGatewayBaseUrl(lanGatewayBaseUrl, { requireAvailable: false })
  if (proxyEnvironment === null || typeof proxyEnvironment !== 'object' || Array.isArray(proxyEnvironment)) {
    throw new TypeError('proxy environment must be an object')
  }
  return Object.freeze({
    ...normalizedCredentialEnvironment,
    ...proxyEnvironment,
    CI: '1',
    DSH_DESKTOP_PRODUCT_METRICS_BRIDGE: '1',
    DSH_DESKTOP_NO_INTERACTIVE: '1',
    QQBOT_DISABLE_CLI_SETUP: '1',
    DEBIAN_FRONTEND: 'noninteractive',
    ...(qqBotCredentials
      ? { QQBOT_APPID: qqBotCredentials.appId, QQBOT_SECRET: qqBotCredentials.appSecret }
      : { QQBOT_APPID: '', QQBOT_SECRET: '' }),
    DSH_DESKTOP_BACKGROUND_AUTOMATION: backgroundAutomation ? '1' : '0',
    // Always override ambient input. Only the Desktop-owned validated state
    // can advertise an exact private LAN gateway to the Runtime plugin.
    [DESKTOP_LAN_GATEWAY_BASE_ENV]: normalizedLanGatewayBaseUrl ?? '',
    // Do not inherit an ambient DSH_PERMISSION_MODE from the Desktop process.
    // The persistent primary Runtime receives full-user access only after its
    // Desktop-owned native authorization has been established.
    DSH_PERMISSION_MODE: fullUser ? 'danger-full-access' : 'workspace-write',
  })
}

export function requestsUpdateShutdown(commandLine = [], additionalData) {
  return parseUpdateShutdownRequest(commandLine, additionalData) !== undefined
}

export function requestsDisableUpdates(commandLine = [], env = process.env) {
  if (env?.DSH_DESKTOP_DISABLE_UPDATES === '1') return true
  for (const arg of commandLine) {
    if (typeof arg !== 'string') continue
    const lower = arg.toLowerCase().trim()
    if (
      lower === '--disable-updater'
      || lower === '--disable-updates'
      || lower === '--no-updater'
      || lower === '--no-update'
      || lower === '--no-updates'
    ) {
      return true
    }
  }
  return false
}

export function resolveDesktopProxyConfiguration(commandLine = [], env = process.env) {
  return resolveProxyConfiguration(commandLine, env)
}

/** Describe proxy shape without retaining endpoints, user names, or passwords. */
export function describeDesktopProxyConfiguration(config) {
  return describeProxyConfiguration(config)
}

export { desktopDeepLinkFrom } from './desktop-ingress.mjs'

export async function ensurePnpmCommandShim({ directory, executable, pnpmCli }) {
  await mkdir(directory, { recursive: true })
  const writeShim = async (name, content) => {
    const path = join(directory, name)
    const existing = await readFileIfPresent(path, 'utf8')
    if (existing !== content) await writeFile(path, content, { encoding: 'utf8', mode: 0o755 })
  }
  if (process.platform === 'win32') {
    let command = `"${executable}" "${pnpmCli}" %*`
    // A hidden Runtime's cmd.exe reads batch literals in its OEM code page.
    // Keep the batch text ASCII and let PowerShell read Unicode paths as UTF-8.
    if (/[\u0080-\uFFFF%]/u.test(executable + pnpmCli)) {
      const quote = path => `'${path.replaceAll("'", "''")}'`
      await writeShim('dsh-pnpm-unicode.ps1', `\uFEFF& ${quote(executable)} ${quote(pnpmCli)} @args\r\nexit $LASTEXITCODE\r\n`)
      command = '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0dsh-pnpm-unicode.ps1" %*'
    }
    await writeShim('pnpm.cmd', `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset ELECTRON_RUN_AS_NODE=1\r\n${command}\r\n`)
  } else {
    await writeShim('pnpm', `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${executable}" "${pnpmCli}" "$@"\n`)
  }
  return directory
}

/** Git discovery is an optional startup enhancement and may never hold the shell. */
export async function boundedManagedGitInspection(
  inspect,
  pathEntries,
  { timeoutMs = 4_000, schedule = setTimeout, cancel = clearTimeout } = {},
) {
  if (typeof inspect !== 'function') throw new TypeError('managed Git inspection must be a function')
  if (!Array.isArray(pathEntries)) throw new TypeError('managed Git inspection PATH entries must be an array')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 25 || timeoutMs > 30_000) {
    throw new TypeError('managed Git startup timeout must be between 25 and 30000 milliseconds')
  }
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(() => inspect(pathEntries)),
      new Promise((_, reject) => {
        timeout = schedule(() => {
          const error = new Error('managed Git inspection exceeded the startup deadline')
          error.code = 'MANAGED_GIT_STARTUP_TIMEOUT'
          reject(error)
        }, timeoutMs)
      }),
    ])
  } finally {
    cancel(timeout)
  }
}

/** Run independent filesystem and credential startup work in parallel. */
export async function prepareDesktopRuntimeInputs({
  prepareProfile,
  migrateSettings,
  loadCredentials,
  onCredentialError = async () => {},
}) {
  const profilePromise = Promise.resolve().then(prepareProfile)
  const settingsPromise = Promise.resolve().then(migrateSettings)
  const credentialsPromise = Promise.resolve()
    .then(loadCredentials)
    .catch(async (error) => {
      await onCredentialError(error)
      return undefined
    })
  const [profile, , credentials] = await Promise.all([
    profilePromise,
    settingsPromise,
    credentialsPromise,
  ])
  return { profile, credentials }
}

/**
 * Categorize a Runtime startup failure only in Electron main. The raw stderr
 * is never rendered by the local recovery UI; it stays in the bounded log
 * store and contributes only to the RepairState fingerprint.
 */
export function runtimeStartupRepairCategory(status) {
  const failure = typeof status?.error === 'string' ? status.error : ''
  if (/\bspawn\s+git(?:\.exe)?\s+ENOENT\b/iu.test(failure)) return 'external-tool-missing'
  if (/\bERR_MODULE_NOT_FOUND\b|failed to import loader entry|app\.asar\.unpacked/iu.test(failure)) {
    return 'packaged-dependency-missing'
  }
  return 'plugin-startup-failure'
}

/** Start the runtime without serializing it behind the local startup surface. */
export function beginDesktopStartup({ loadShell, startRuntime, holdRuntime = false }) {
  if (typeof loadShell !== 'function' || typeof startRuntime !== 'function') {
    throw new TypeError('loadShell and startRuntime must be functions')
  }
  const shellPromise = Promise.resolve().then(loadShell)
  const runtimePromise = holdRuntime ? undefined : Promise.resolve().then(startRuntime)
  return Object.freeze({ shellPromise, runtimePromise })
}

/** A hidden window can finish loading without delivering its first paint signal. */
export function revealMainWindowOnStartup(window, canShow) {
  const contents = window.webContents
  const stopEvents = ['show', 'hide', 'minimize', 'closed']
  let fallback
  function cancel() {
    clearTimeout(fallback)
    contents.off('did-finish-load', loaded)
    window.off('ready-to-show', reveal)
    for (const event of stopEvents) window.off(event, cancel)
  }
  function reveal() {
    if (!canShow() || window.isDestroyed() || window.isMinimized() || window.isVisible()) return cancel()
    window.show()
  }
  function loaded() {
    // Give the normal first paint priority. Never hold up runtime startup.
    fallback = setTimeout(() => { cancel(); reveal() }, 1_000)
    fallback.unref()
  }
  for (const event of stopEvents) window.once(event, cancel)
  window.once('ready-to-show', reveal)
  contents.once('did-finish-load', loaded)
}

/** Keep local startup-page navigations from cancelling one another. */
export function createSerializedStartupSurfaceLoader({ load, capture = () => () => true } = {}) {
  if (typeof load !== 'function') throw new TypeError('startup surface load must be a function')
  if (typeof capture !== 'function') throw new TypeError('startup surface capture must be a function')
  let queue = Promise.resolve()
  return (...argumentsList) => {
    const isCurrent = capture()
    const operation = queue.catch(() => {}).then(() => {
      if (isCurrent()) return load(...argumentsList)
    })
    queue = operation
    return operation
  }
}

/** Build a canonical file URL instead of relying on Electron's platform path coercion. */
export function desktopLocalSurfaceUrl(path, options = {}) {
  const url = pathToFileURL(path)
  if (options.search !== undefined) {
    url.search = String(options.search)
  } else {
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
  }
  if (options.hash !== undefined) url.hash = String(options.hash)
  return url.href
}

/** Coordinate reversible update preparation separately from final app disposal. */
export function createDesktopShutdownLifecycle({
  prepareStop = async () => {},
  saveState,
  stopRuntime,
  resumeOperations = async () => {},
  startRuntime,
  disposeResources,
  log = async () => {},
}) {
  let runtimeStopped = false
  let operationsQuiesced = false
  let resourcesDisposed = false
  let stopPromise
  let shutdownPromise
  let recoveryPromise
  let stopGeneration = 0

  const report = async (error) => {
    const message = error instanceof Error ? error.message : String(error)
    try {
      await log(message)
    } catch {
      // Shutdown diagnostics must never prevent the remaining cleanup steps.
    }
  }

  const stopNow = () => {
    if (runtimeStopped && operationsQuiesced) return Promise.resolve()
    if (stopPromise && !runtimeStopped) return stopPromise
    const operation = Promise.resolve()
      .then(prepareStop)
      .then(() => { operationsQuiesced = true })
      .then(() => Promise.resolve().then(saveState).catch(report))
      .then(stopRuntime)
      .then(() => { runtimeStopped = true })
      .catch(async (error) => {
        await report(error)
        try {
          await resumeOperations()
          operationsQuiesced = false
        } catch (resumeError) {
          await report(resumeError)
        }
        throw error
      })
      .finally(() => {
        if (!runtimeStopped && stopPromise === operation) stopPromise = undefined
      })
    stopPromise = operation
    return operation
  }

  const stop = () => {
    stopGeneration += 1
    // A quit during recovery must stop the Runtime that recovery is starting,
    // not reuse the completed stop promise for the previous process.
    if (recoveryPromise) return recoveryPromise.then(stopNow, stopNow)
    return stopNow()
  }

  const dispose = async () => {
    if (resourcesDisposed) return
    resourcesDisposed = true
    try {
      await disposeResources()
    } catch (error) {
      await report(error)
    }
  }

  const shutdown = () => {
    if (shutdownPromise) return shutdownPromise
    const operation = stop()
      .then(dispose)
      .catch((error) => {
        if (shutdownPromise === operation) shutdownPromise = undefined
        throw error
      })
    shutdownPromise = operation
    return operation
  }

  const recover = ({ canRecover = () => true } = {}) => {
    if (typeof canRecover !== 'function') throw new TypeError('canRecover must be a function')
    if (resourcesDisposed || !canRecover()) return Promise.resolve(false)
    if (recoveryPromise) return recoveryPromise
    const initialStop = stop()
    const generation = stopGeneration
    const isCurrent = () => !resourcesDisposed && generation === stopGeneration && canRecover()
    const operation = (async () => {
      try { await initialStop } catch { return false }
      if (!isCurrent()) return false
      try {
        await resumeOperations()
        operationsQuiesced = false
        if (!isCurrent()) {
          await stopNow()
          return false
        }
        runtimeStopped = false
        stopPromise = undefined
        await startRuntime()
        if (!isCurrent()) {
          await stopNow()
          return false
        }
        return true
      } catch (error) {
        await report(error)
        return false
      }
    })().finally(() => { if (recoveryPromise === operation) recoveryPromise = undefined })
    recoveryPromise = operation
    return operation
  }

  return Object.freeze({
    stop,
    shutdown,
    recover,
    get runtimeStopped() { return runtimeStopped },
    get operationsQuiesced() { return operationsQuiesced },
    get resourcesDisposed() { return resourcesDisposed },
  })
}

export async function prepareDesktopRuntimeStop({ quiesceExtensions, stopGateway, quiesceProtocol, quiesceStreams }) {
  await quiesceExtensions()
  await stopGateway()
  await quiesceProtocol()
  await quiesceStreams()
}

export async function completeDesktopQuit({ saveState, shutdown, prepareDestroy,
  destroyWindows, finalize, afterDestroy = () => {}, quit, finalizationTimeoutMs = 30_000 }) {
  const drain = async (operation, phase) => {
    let timer
    try {
      await Promise.race([
        Promise.resolve().then(operation),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error(`Desktop quit is still waiting for ${phase}; pending I/O was not cancelled`)
            error.code = 'DESKTOP_SHUTDOWN_DRAIN_PENDING'
            reject(error)
          }, finalizationTimeoutMs)
        }),
      ])
    } finally { clearTimeout(timer) }
  }
  let saveTimer
  try {
    await Promise.race([
      saveState(),
      new Promise((_, reject) => {
        saveTimer = setTimeout(() => {
          const error = new Error('Desktop quit is still waiting for the initial window snapshot; pending I/O was not cancelled')
          error.code = 'DESKTOP_SHUTDOWN_DRAIN_PENDING'
          reject(error)
        }, finalizationTimeoutMs)
      }),
    ])
  } finally { clearTimeout(saveTimer) }
  if (prepareDestroy) await drain(prepareDestroy, 'the final window snapshot')
  await shutdown()
  if (finalize) await drain(finalize, 'accepted diagnostics and extension cleanup')
  destroyWindows()
  afterDestroy()
  quit()
}

export async function startElectronApp(metadata) {
  const applicationStartedAt = performance.now()
  const bootId = randomUUID().replaceAll('-', '').slice(0, 16)
  const electron = await import('electron')
  const { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, net: electronNet, Notification, powerMonitor, protocol: electronProtocol, safeStorage, screen, session: electronSession, shell, Tray, WebContentsView } = electron
  registerDesktopRuntimeScheme(electronProtocol)
  if (process.env.DSH_DESKTOP_USER_DATA) app.setPath('userData', process.env.DSH_DESKTOP_USER_DATA)
  if (process.platform !== 'darwin') {
    // Shell windows already disable spellcheck. Clear the session dictionaries
    // before Chromium can download them for a window or a network-only session.
    app.on('session-created', (session) => {
      session.setSpellCheckerLanguages([])
      session.setSpellCheckerEnabled(false)
    })
  }
  const initialUpdateShutdownRequest = parseUpdateShutdownRequest(process.argv)
  const updateShutdownCoordinator = createUpdateShutdownCoordinator({
    initialRequest: initialUpdateShutdownRequest,
  })
  let requestUpdateShutdown
  const enqueueUpdateShutdownRequest = (request) => {
    updateShutdownCoordinator.enqueue(request)
  }
  let mainWindow
  const runtimePresentation = createRuntimePresentationGuard()
  let quitInProgress = false
  let appQuitStarted = false
  let terminalQuitReady = false
  let terminalBuffersDrained = false
  let terminalExtensionIpcFinalization
  const setQuitInProgress = value => {
    quitInProgress = value
    if (value) runtimePresentation.suspend()
    else runtimePresentation.resume()
  }
  let mainWindowChromeReady = false
  let terminalSurface
  let terminalPanelPromise
  let releaseDesktopProfileIngress
  const desktopProfileIngressReady = new Promise((resolve) => {
    releaseDesktopProfileIngress = resolve
  })
  const desktopIngress = createDesktopIngress({
    app,
    protocol: metadata.protocol,
    legacyProtocols: [DESKTOP_DISTRIBUTION_IDENTITY.legacyProtocol],
    initialCommandLine: process.argv,
    onUpdateShutdownRequest: enqueueUpdateShutdownRequest,
    getMainWindow: () => mainWindow,
  })
  const { deepLinkRouter } = desktopIngress
  const launchDetail = desktopIngress.launchDetail
  if (!app.requestSingleInstanceLock({
    shutdownForUpdate: updateShutdownCoordinator.requested,
    ...(initialUpdateShutdownRequest?.token ? { shutdownToken: initialUpdateShutdownRequest.token } : {}),
  })) {
    app.quit()
    return
  }
  desktopIngress.register()
  app.setName(metadata.productName)
  app.setAppUserModelId(metadata.appId)
  await app.whenReady()
  registerDesktopProtocolClient({ app, protocol: metadata.protocol })
  const applicationReadyAt = performance.now()

  const appIconPath = resolveAppIconPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    sourceDir: SOURCE_DIR,
  })
  const appIcon = nativeImage.createFromPath(appIconPath)
  if (appIcon.isEmpty()) throw new Error(`desktop app icon is missing or invalid: ${appIconPath}`)
  const windowChromeIconDataUrl = appIcon.resize({ width: 40, height: 40, quality: 'best' }).toDataURL()
  const desktopVersion = await resolveDesktopVersion({
    isPackaged: app.isPackaged,
    appVersion: app.getVersion(),
    manifestPath: join(SOURCE_DIR, '..', 'package.json'),
  })
  const userData = app.getPath('userData')
  const logsDirectory = join(userData, 'logs')
  const logStore = new BoundedLogStore({ directory: logsDirectory })
  const legacyHome = join(homedir(), '.dsh')
  const stopRuntimeForDataMigration = async (options) => {
    await unregisterExtensionIpc.quiesce()
    extensionRuntimeMaintenance = true
    return runtimeProvider.stop(options)
  }
  const dataMigration = createDesktopDataMigration({
    userData,
    forbidden: app.isPackaged ? [dirname(app.getPath('exe')), process.resourcesPath] : [dirname(SOURCE_DIR)],
    available: () => runtimeProvider?.status?.state === 'ready',
    requiredReadiness: () => runtimeProvider.profileName === DESKTOP_PROFILE_NAME ? 'ready-full' : 'ready-builtins',
    choose: async home => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择数据迁移目录', defaultPath: home, properties: ['openDirectory', 'createDirectory'],
      })
      return result.canceled ? undefined : result.filePaths[0]
    },
    confirm: async ({ source, target }) => (await dialog.showMessageBox(mainWindow, {
      type: 'question', title: '迁移数据目录',
      message: '迁移期间将停止运行时，完成复制后桌面应用会重新启动。',
      detail: source + '\n' + target + '\n旧目录将保留。',
      buttons: ['取消', '开始迁移'], defaultId: 0, cancelId: 0,
    })).response === 1,
    stop: stopRuntimeForDataMigration,
    stopForRelocation: () => stopRuntimeForDataMigration({ captureRelocationCatalog: true }),
    restart: async () => {
      extensionRuntimeMaintenance = false
      await unregisterExtensionIpc.resume()
      await runtimeProvider.start()
    },
    relaunch: async () => { app.relaunch(); app.quit() },
  })
  const userDataStartupRecovery = await recoverPowerLossStartupState({
    userData,
    log: line => void logStore.append(line).catch(() => {}),
  })
  let verifyingDataMigration = await dataMigration.prepareBoot()
  const migrationForHome = targetHome => new CommunityHomeMigration({
    sourceHome: legacyHome, targetHome, journalPath: join(userData, 'community-home-migration-v4.json'), desktopVersion,
  })
  let dataLocation
  try {
    dataLocation = await resolveDesktopDataLocation({
      userData, defaultHome: runtimeHome(), legacyHome,
      recoverExistingHome: async home => {
        if (resolve(home) === resolve(legacyHome)) return
        try { await migrationForHome(home).recoverVerifiedMarker() } catch (error) {
          await logStore.append(`[startup-recovery] community-home marker recovery failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
        }
      },
      isPackaged: app.isPackaged,
      programDirectory: app.isPackaged ? dirname(app.getPath('exe')) : undefined,
      chooseDirectory: async ({ defaultPath }) => {
        const choice = await dialog.showMessageBox({
          type: 'question', title: '选择聊天数据目录',
          message: '将会话、项目配置和模型设置保存在哪里？',
          detail: `默认目录：${defaultPath}\n程序目录：${dirname(app.getPath('exe'))}\n缓存位于数据目录下的 cache 文件夹。`,
          buttons: ['使用默认目录', '选择其他目录', '退出'], defaultId: 0, cancelId: 2,
        })
        if (choice.response === 0) return defaultPath
        if (choice.response === 2) return undefined
        return dialog.showOpenDialog({ title: '选择新的聊天数据目录', defaultPath, properties: ['openDirectory', 'createDirectory'] })
      },
    })
  } catch (error) {
    if (error?.code === 'DESKTOP_DATA_LOCATION_CANCELLED') { app.quit(); return }
    throw error
  }
  const dataMigrationActions = Object.fromEntries(['status', 'choose', 'preflight', 'execute']
    .map(action => [action, () => dataMigration[action](dataLocation)]))
  const dshHome = dataLocation.home
  await recoverPowerLossStartupState({
    dshHome,
    log: line => void logStore.append(line).catch(() => {}),
  })
  const legacyHomeExists = await pathExists(legacyHome)
  const explicitlySelectedHome = dataLocation.relocated || (['selected', 'persisted'].includes(dataLocation.source) && !legacyHomeExists)
  const communityHomeMigration = process.env.DSH_HOME || explicitlySelectedHome
    ? undefined
    : migrationForHome(dshHome)
  let communityHomeMigrationResult
  if (communityHomeMigration !== undefined) {
    try {
      communityHomeMigrationResult = await communityHomeMigration.prepare()
      await logStore.append(
        `[migration] community-home state=${communityHomeMigrationResult.state}`
        + ` classification=${communityHomeMigrationResult.classification}`
        + ` migrated=${communityHomeMigrationResult.migrated === true}`
        + ` manual=${communityHomeMigrationResult.manualRecoveryRequired === true}`,
      )
    } catch (error) {
      communityHomeMigrationResult = Object.freeze({
        state: 'PAUSED',
        usable: false,
        manualRecoveryRequired: true,
      })
      await logStore.append(`[migration] community-home preparation failed: ${error instanceof Error ? error.name : 'unknown'}`)
    }
  }
  const desktopMigrations = createDesktopStartupMigrations([
    new DesktopV53Migration({ dshHome, desktopVersion }),
    new DesktopV41Migration({ dshHome, desktopVersion }),
    new DesktopV42Migration({ dshHome, desktopVersion }),
  ], line => logStore.append(line))
  const telemetryEndpoint = await resolveTelemetryEndpoint({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    automatedRun: process.env.CI === 'true' || process.env.CI === '1' || process.env.NODE_ENV === 'test',
    testEndpoint: process.env.NODE_ENV === 'test'
      ? process.env.DSH_DESKTOP_TELEMETRY_TEST_ENDPOINT
      : undefined,
  })
  let productAnalyticsIdentity
  if (telemetryEndpoint !== undefined) {
    try {
      productAnalyticsIdentity = await new ProductAnalyticsIdentityStore({
        path: join(userData, 'product-analytics-state.json'),
      }).loadOrCreate()
    } catch (error) {
      await logStore.append(
        `[telemetry] anonymous identity unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
      )
    }
  }
  const networkPrivacyPolicy = await watchDesktopNetworkPolicy(dshHome, telemetryEndpoint !== undefined, () => productTelemetry.refreshConsent())
  let runtimeProvider
  const rendererPrivacy = installElectronPrivacyGuard([electronSession.defaultSession], {
    ...networkPrivacyPolicy, getProviderHosts: createDesktopProviderHostReader(() => runtimeProvider),
  })
  const productTelemetry = new ProductTelemetryClient({
    endpoint: productAnalyticsIdentity === undefined ? undefined : telemetryEndpoint,
    consent: () => networkPrivacyPolicy.getConfig().communityTelemetry.enabled,
    fetchImpl: (input, init) => electronSession.defaultSession.fetch(input, { ...init, credentials: 'omit' }),
    actorProvider: productAnalyticsIdentity === undefined
      ? undefined
      : () => productAnalyticsIdentity.actorsAt(new Date()),
    context: normalizeProductContext({
      version: desktopVersion,
      platform: process.platform,
      osRelease: osRelease(),
      locale: app.getLocale(),
    }),
  })
  const productMetrics = new ProductMetricsRecorder({ client: productTelemetry })
  const dockNudgeStore = new DockNudgeStore({
    path: join(userData, 'dock-nudge-state.json'),
  })
  const updateAnalyticsReceiptStore = new UpdateAnalyticsReceiptStore({
    path: join(userData, 'update-analytics-receipt.json'),
    onLockCleanupError: error => logStore.append(
      `[telemetry] update receipt lock cleanup failed: ${error instanceof Error ? error.name : 'unknown'}`,
    ),
  })
  let completedInAppUpdate = false
  if (productTelemetry.enabled) {
    try {
      completedInAppUpdate = await updateAnalyticsReceiptStore.consumeCompleted(desktopVersion, { withReceipt: true })
    } catch (error) {
      await logStore.append(
        `[telemetry] update receipt unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
      )
    }
  }
  productMetrics.recordLaunch(completedInAppUpdate ? 'updated' : launchDetail)
  if (completedInAppUpdate) {
    productMetrics.recordUpdateCompleted(completedInAppUpdate)
    if (completedInAppUpdate.update) void logStore.append(`[update-diagnostic] ${JSON.stringify({ ...completedInAppUpdate.update, phase: 'completed', stage: 'complete', timestamp: new Date().toISOString() })}`).catch(() => {})
  }

  const desktopProfileDir = desktopProfileDirectory(dshHome)
  const primaryRuntimeBinDirectory = join(userData, 'runtime-bin')
  let latestStartupAttempt
  let repairAvailabilityReason
  let repairRetry = async () => ({ accepted: false })
  const desktopWindowStatePath = join(userData, 'window-state.json')
  const desktopPreferencesPath = join(userData, 'desktop-preferences.json')
  const terminalShellPreferences = new TerminalShellPreferencesStore(join(userData, 'terminal-shell.json'))
  const updateChannelPreferencesPath = join(userData, 'update-channel-preferences.json')
  const updateCheckStatePath = join(userData, 'update-check-state.json')
  const settingsWindowStatePath = join(userData, 'settings-window-state.json')
  const lanGatewayStatePath = join(userData, 'lan-gateway-state.json')
  const lanGatewayStore = new DesktopLanGatewayStore(lanGatewayStatePath)
  const statePath = desktopWindowStatePath
  // These independent local reads follow home recovery. Loading the saved
  // gateway settings does not start a listener or contact another machine.
  const [initialLanGatewayConfig, { state, restoredBounds }, legacyCompatibility] = await Promise.all([
    lanGatewayStore.load(),
    loadWindowStateForRestore(statePath, screen.getAllDisplays()),
    readLegacyCredentialCompatibility({ userDataDir: userData, dshHomeDir: dshHome }).catch(async error => {
      await logStore.append(
        `[credentials] legacy compatibility unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
      )
    }),
  ])
  let lanGateway
  const legacyCredentialEnvironment = legacyCompatibility?.environment ?? Object.freeze({})
  if (legacyCompatibility?.summary.candidates > 0) {
    await logStore.append(
      `[credentials] legacy candidates=${legacyCompatibility.summary.candidates}`
      + ` valid=${legacyCompatibility.summary.validCandidates}`
      + ` recovered=${legacyCompatibility.summary.recoveredRefs}`
      + ` current=${legacyCompatibility.summary.skippedCurrentRefs}`
      + ` rejected=${legacyCompatibility.summary.rejectedRefs}`
      + ` invalid=${legacyCompatibility.summary.invalidCandidates}`,
    )
  }
  const settingsWindowStateStore = new SettingsWindowStateStore(settingsWindowStatePath)
  const surfaceRegistry = new DesktopSurfaceRegistry()
  mainWindow = createMainWindow({
    BrowserWindow,
    appIcon,
    productName: metadata.productName,
    preload: MAIN_PRELOAD_PATH,
    state,
  })
  const networkPlan = resolveDesktopNetworkPlan(process.argv, process.env)
  const acpInteraction = createAcpInteractionSigner(mainWindow)
  const marketNetworkSession = electronSession.fromPartition('dsh-network-market', { cache: false })
  const updateProbeSession = electronSession.fromPartition('dsh-network-update-probe', { cache: false })
  for (const session of [mainWindow.webContents.session, marketNetworkSession, updateProbeSession]) rendererPrivacy.attach(session)
  const marketFetch = createElectronSessionGet(electronNet, marketNetworkSession)
  const updateProbeFetch = createElectronSessionGet(electronNet, updateProbeSession)
  const runtimeProxyProjection = runtimeProxyEnvironmentFor(networkPlan.api)
  const marketChildProxyProjection = runtimeProxyEnvironmentFor(networkPlan.market)
  const [updateNetworkStatus, updateProbeNetworkStatus, marketNetworkStatus] = await Promise.all([
    applyElectronProxyConfiguration(mainWindow.webContents.session, networkPlan.update, {
      scope: 'update',
      log: (line) => logStore.append(line),
    }),
    applyElectronProxyConfiguration(updateProbeSession, networkPlan.update, {
      scope: 'update',
      log: async () => {},
    }),
    applyElectronProxyConfiguration(marketNetworkSession, networkPlan.market, {
      scope: 'market',
      log: (line) => logStore.append(line),
    }),
  ])
  await logStore.append(
    `[network] scope=api ${describeProxyConfiguration(networkPlan.api)}`
    + ` status=${runtimeProxyProjection.status} reason=${runtimeProxyProjection.reason}`,
  )
  const desktopNetworkStatus = Object.freeze({
    api: Object.freeze({
      applied: runtimeProxyProjection.status === 'configured',
      status: runtimeProxyProjection.status,
      reason: runtimeProxyProjection.reason,
      summary: describeProxyConfiguration(networkPlan.api),
    }),
    update: Object.freeze({
      ...updateNetworkStatus,
      probeApplied: updateProbeNetworkStatus.applied,
    }),
    market: Object.freeze({
      ...marketNetworkStatus,
      packageInstaller: marketChildProxyProjection.status === 'configured'
        ? 'cooperative-environment'
        : 'process-environment-unverified',
    }),
  })
  const networkDiagnostics = createDesktopNetworkDiagnostics({
    updateFetch: updateProbeFetch,
    marketFetch,
    networkStatus: desktopNetworkStatus,
  })
  const relayReturn = createRelayBrowserReturn(async () => {
    const endpoint = new URL('/api/dsh-relay/connect/status', runtimeProvider.status.url)
    const response = await runtimeProvider.fetch(endpoint.href, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(3000),
    })
    return response.ok ? (await response.json()).connection : undefined
  })
  const desktopWindowFactory = createDesktopWindowFactory({
    relayReturn,
    BrowserWindow,
    dialog,
    WebContentsView,
    getRuntimeOrigin: () => activeOrigin,
    getRuntimeGeneration: () => runtimeProvider?.status?.pid,
    appIcon,
    windowChromeIconDataUrl,
    mainPreload: MAIN_PRELOAD_PATH,
    runtimePreload: DOCK_SETTINGS_PRELOAD_PATH,
    extensionPreload: EXTENSION_PRELOAD_PATH,
    extensionsPath: EXTENSIONS_PATH,
    handoffPath: HANDOFF_PATH,
    communityPath: COMMUNITY_PATH,
    communityQrResourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    surfaceRegistry,
    screen,
    shell,
    getMainWindow: () => mainWindow,
    log: (line) => void logStore.append(line),
    productMetrics,
  })
  const unregisterMainSurface = surfaceRegistry.register(mainWindow.webContents, DESKTOP_SURFACES.MAIN)
  const screenshotShortcutStore = new DesktopScreenshotShortcutStore(join(dshHome, 'desktop-screenshot-shortcut.json'))
  const initialScreenshotShortcut = (await screenshotShortcutStore.load()).shortcut
  const screenshotSelection = installDesktopScreenshotSelection({
    window: mainWindow,
    BrowserWindow,
    desktopCapturer,
    globalShortcut,
    nativeImage,
    screen,
    locale: app.getLocale(),
    initialShortcut: initialScreenshotShortcut,
    onError: error => void logStore.append(`[screenshot-selection] ${error}`).catch(() => {}),
  })
  app.once('will-quit', screenshotSelection.dispose)
  const unregisterEncryptedSync = registerDesktopEncryptedSync({
    ipcMain,
    BrowserWindow,
    dialog,
    surfaces: surfaceRegistry,
    mainWindow,
    getRuntime: () => runtimeProvider,
    getHome: () => dshHome,
    getLocale: () => app.getLocale(),
  })
  app.once('will-quit', unregisterEncryptedSync)
  applyWindowIcon(mainWindow, appIcon)
  const removeEditContextMenu = installEditContextMenu({ webContents: mainWindow.webContents, Menu })
  const removeMainWindowChrome = installWindowChrome({
    browserWindow: mainWindow,
    iconDataUrl: windowChromeIconDataUrl,
    showHelpMenu: () => mainWindowChromeReady,
    showToolsMenu: () => mainWindowChromeReady,
    onError: (error) => void logStore.append(`[window-chrome] ${error.message}`),
  })
  const removeConversationPolish = installConversationPolish({
    browserWindow: mainWindow,
    onError: (error) => void logStore.append(`[conversation-polish] ${error.message}`),
  })
  const removeConversationSkills = installConversationSkills({
    browserWindow: mainWindow,
    onError: (error) => void logStore.append(`[conversation-skills] ${error.message}`),
  })
  const removeUpdateSurface = installUpdateSurface({
    browserWindow: mainWindow,
    onError: (error) => void logStore.append(`[update-surface] ${error.message}`),
  })
  const removeReleaseGuideSurface = installReleaseGuideSurface({
    browserWindow: mainWindow,
    forceVisible: process.env.DSH_DESKTOP_RELEASE_GUIDE_PREVIEW === '1',
    onError: (error) => void logStore.append(`[release-guide] ${error.message}`),
  })
  const unregisterStartupIpc = registerDesktopStartupIpc({
    metadata,
    version: desktopVersion,
    platform: process.platform,
    getStatus: () => runtimeProvider?.status ?? { state: 'starting' },
    ipcMain,
    surfaceRegistry,
    setWindowChromeTheme: (sender, theme, palette) => {
      const target = BrowserWindow.fromWebContents(sender)
      if (!target || target.isDestroyed()) return undefined
      return setWindowChromeTheme(target, theme, palette)
    },
  })
  const saveWindowState = attachWindowStatePersistence(mainWindow, statePath, {
    restoredBounds: process.platform === 'win32' ? restoredBounds : undefined,
    visibleBounds: process.platform === 'win32' ? state : undefined,
  })
  if (state.maximized) mainWindow.maximize()
  let activeOrigin
  let updateController
  // The launch and workbench documents have different origins. Transfer only
  // the sampled numeric poses for this navigation, never a screenshot or URL.
  // The isolated preload can request the fixed atlas once, on the same window.
  const launchContents = mainWindow.webContents
  // Windows can keep reporting a visible document after a native hide.
  // Only the local launch document subscribes to this one-way signal.
  let launchPaused = false
  const publishLaunchVisibility = () => {
    if (launchContents.isDestroyed() || !isStartupDocument(launchContents.getURL())) return
    launchContents.send('desktop:launch-paused', launchPaused)
  }
  const pauseLaunch = () => { launchPaused = true; publishLaunchVisibility() }
  const resumeLaunch = () => {
    if (!mainWindow?.isVisible() || mainWindow.isMinimized()) return
    launchPaused = false
    publishLaunchVisibility()
  }
  mainWindow.on('hide', pauseLaunch)
  mainWindow.on('minimize', pauseLaunch)
  mainWindow.on('show', resumeLaunch)
  mainWindow.on('restore', resumeLaunch)
  launchContents.on('dom-ready', publishLaunchVisibility)
  const voyageEnabled = process.env.DSH_DESKTOP_STARTUP_ANIMATION === 'voyage'
  let approach, readyAt = 0
  launchContents.ipc.on('desktop:whale-approach', (event, frames) => {
    if (!readyAt || approach || performance.now() - readyAt > 850 ||
        event.senderFrame !== launchContents.mainFrame || !isStartupDocument(event.senderFrame?.url ?? '')) return
    if (!Array.isArray(frames) || frames.length !== 42 ||
        !frames.every(row => Array.isArray(row) && row.length === 5 && row.every(Number.isFinite))) return
    approach = { frames, started: performance.now() }
  })
  launchContents.ipc.handle('desktop:whale-arrival', async event => {
    if (!readyAt || !activeOrigin || event.senderFrame !== launchContents.mainFrame ||
        desktopRuntimeOrigin(event.senderFrame?.url) !== activeOrigin) return
    const elapsed = performance.now() - readyAt
    const pass = approach
    readyAt = 0
    approach = undefined
    if (!pass || pass.first >= 41 || elapsed > 1400) return
    const atlas = await readFile(join(SOURCE_DIR, 'ui', 'voyage', 'whale-pass.webp')).catch(() => undefined)
    if (!atlas) return
    return { frames: pass.frames, atlas, first: pass.first ?? 0 }
  })
  launchContents.on('did-navigate', (_event, url) => {
    if (!voyageEnabled && activeOrigin && desktopRuntimeOrigin(url) === activeOrigin) {
      void launchContents.insertCSS(particleBootCss()).catch(() => {})
      return
    }
    if (!approach || isStartupDocument(url)) return
    // Continue from the last visible pose. Time spent swapping documents is
    // not screen time and must not skip the turn or the near shoulder.
    approach.first = Math.floor((performance.now() - approach.started) * .06)
  })
  const loadStartupSurface = createSerializedStartupSurfaceLoader({
    capture: () => runtimePresentation.capture(),
    load: async (options) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (voyageEnabled) {
        options = { ...options, query: { ...options?.query, animation: 'voyage' } }
      }
      await mainWindow.loadURL(desktopLocalSurfaceUrl(STARTUP_PATH, options))
    },
  })
  const recordDirectStartupState = async (startupState, { reason } = {}) => {
    const projection = projectDirectStartupState({
      state: startupState,
      ...(reason === undefined ? {} : { reason }),
    })
    const reasonSuffix = projection.reason === undefined ? '' : ' reason=' + projection.reason
    await logStore.append('[startup] direct-state=' + projection.state + reasonSuffix).catch(() => {})
    return projection
  }
  const showDirectStartupState = async (startupState, options = {}) => {
    const isCurrent = runtimePresentation.capture()
    if (!isCurrent()) return
    const projection = await recordDirectStartupState(startupState, options)
    if (!isCurrent()) return
    const currentUrl = mainWindow?.webContents?.getURL() ?? ''
    const isAlreadyOnStartup = isStartupDocument(currentUrl)
    if (isAlreadyOnStartup && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('desktop:direct-state', {
          directState: projection.state,
          directReason: projection.reason,
        })
        return
      } catch {
        // Fallback to loadStartupSurface
      }
    }
    await loadStartupSurface({
      query: {
        directState: projection.state,
        ...(projection.reason === undefined ? {} : { directReason: projection.reason }),
      },
    })
  }
  revealMainWindowOnStartup(mainWindow, () => !quitInProgress && !updateShutdownCoordinator.requested)
  mainWindow.on('closed', () => { mainWindow = undefined })
  await showDirectStartupState('preparing')
  if (communityHomeMigrationResult?.usable === false) {
    await logStore.append('[migration] community-home target is not safe to use; Runtime startup blocked')
    productMetrics.recordInstallationRepairRequired('runtime-integrity-failed')
    await showDirectStartupState('installation-repair-required')
    return
  }
  // Application-only discovery can overlap preferences and archive recovery.
  // Never inspect the mutable profile or start the runtime until both finish.
  const packageResolutionStartedAt = performance.now()
  const packageDiscovery = resolveStartupPackages().then(runtimePackages => {
    const runtimeCriticalFiles = resolveRuntimeCriticalFiles()
    return { runtimePackages, runtimeCriticalFiles, elapsed: performance.now() - packageResolutionStartedAt }
  })
  // A failed lookup must still propagate at the original startup boundary.
  void packageDiscovery.catch(() => {})
  const existingHomeAtLaunch = await hasExistingDesktopState({ userData, desktopProfileDir })
  const confirmManagedGitInstall = async () => {
    const parent = mainWindow ?? desktopWindowFactory.extensionWindow
    const options = {
      type: 'warning',
      title: '修复 Desktop Git',
      message: '内置 Git 和系统 Git 均不可用。是否下载并安装修复副本？',
      detail: '只会下载固定校验的官方 Git 文件并安装到当前用户的 Desktop 数据目录。不会修改系统 PATH、注册表，也不会请求管理员权限。',
      buttons: ['下载并安装', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }
    const response = parent && !parent.isDestroyed?.()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
    return response?.response === 0
  }
  const managedGitRuntimeService = createManagedGitRuntimeService({
    userDataDirectory: userData,
    bundledGitDirectory: app.isPackaged ? process.resourcesPath : undefined,
    confirm: confirmManagedGitInstall,
    fetchImpl: marketFetch,
  })
  const toggleDesktopTerminal = async ({ openOnly = false } = {}) => {
    if (terminalSurface && !terminalSurface.disposed) {
      if (openOnly) {
        terminalSurface.webContents.focus()
        return true
      }
      terminalSurface.dispose()
      return false
    }
    if (terminalPanelPromise) return terminalPanelPromise
    let operation
    operation = (async () => {
      // Build the visible panel first. Optional Git verification must not
      // block opening/closing the UI; the session waits for PATH alongside
      // native PTY loading, before starting the actual shell.
      const resolveTerminalPathEntries = async () => {
        const runtimeBin = await ensurePnpmCommandShim({
          directory: primaryRuntimeBinDirectory,
          executable: process.execPath,
          pnpmCli: resolvePnpmCliPath(),
        })
        let pathEntries = [runtimeBin]
        try {
          const git = await boundedManagedGitInspection(
            entries => managedGitRuntimeService.inspect(entries),
            pathEntries,
          )
          pathEntries = prioritizeRuntimeBinPathEntries(runtimeBin, git.pathEntries)
          if (git.source === 'bundled') {
            await logStore.append('[terminal] verified bundled Git added to the session PATH').catch(() => {})
          } else if (git.source === 'managed') {
            await logStore.append('[terminal] verified managed Git added to the session PATH').catch(() => {})
          }
        } catch (error) {
          await logStore.append(
            `[terminal] Git inspection unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
          ).catch(() => {})
        }
        return pathEntries
      }
      const parent = mainWindow ?? desktopWindowFactory.extensionWindow
      if (!parent || parent.isDestroyed?.()) throw new Error('terminal parent window is unavailable')
      const theme = getWindowChromeTheme(parent)
      let created
      created = await createDesktopTerminalPanel({
        WebContentsView,
        browserWindow: parent,
        ipcMain,
        Menu,
        cwd: desktopProfileDir,
        resolvePathEntries: resolveTerminalPathEntries,
        shellId: process.platform === 'win32' ? await terminalShellPreferences.load() : 'auto',
        shellPreferences: terminalShellPreferences,
        theme,
        onError: (error) => {
          void logStore.append(`[terminal] ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
        },
        onDidDispose: () => {
          if (terminalSurface === created) terminalSurface = undefined
        },
      })
      terminalSurface = created
      return created.webContents
    })()
    const pending = operation.finally(() => {
      if (terminalPanelPromise === pending) terminalPanelPromise = undefined
    })
    terminalPanelPromise = pending
    return terminalPanelPromise
  }
  /**
   * A managed Git directory is never made process-global. Each Runtime gets
   * an explicit, short-lived PATH list only after the service has verified
   * the installed executable. A probe failure is deliberately non-fatal:
   * startup must remain usable, and no download is attempted automatically.
   */
  const resolveManagedGitRuntime = async (pathEntries, runtimeKind) => {
    try {
      const result = await boundedManagedGitInspection(
        entries => managedGitRuntimeService.inspect(entries),
        pathEntries,
      )
      if (result.source === 'bundled') {
        await logStore.append(`[managed-git] verified bundled Git selected for ${runtimeKind} Runtime`).catch(() => {})
      } else if (result.source === 'managed') {
        await logStore.append(`[managed-git] verified managed Git selected for ${runtimeKind} Runtime`).catch(() => {})
      }
      return {
        pathEntries: prioritizeRuntimeBinPathEntries(pathEntries[0], result.pathEntries),
        executablePath: result.executablePath,
      }
    } catch (error) {
      await logStore.append(
        `[managed-git] inspection unavailable for ${runtimeKind} Runtime: ${error instanceof Error ? error.name : 'unknown'}`,
      ).catch(() => {})
      return { pathEntries: Object.freeze([...pathEntries]) }
    }
  }
  /**
   * A confirmed external plugin is installed transactionally by pnpm in the
   * persistent Desktop profile. An npm/file/HTTPS top-level source can still
   * have a Git dependency, so inspect Git for every such child. Only when it
   * is unavailable do we offer the fixed-artifact managed Git repair. A
   * declined or unavailable repair falls back to the ordinary pnpm attempt,
   * because packages without a Git dependency must still load. This helper
   * never changes process.env, Windows PATH, or any system setting.
   */
  const resolveManagedGitExternalPluginPathEntries = async (descriptor) => {
    assertExternalPluginDescriptor(descriptor)
    const runtimeBin = await ensurePnpmCommandShim({
      directory: primaryRuntimeBinDirectory,
      executable: process.execPath,
      pnpmCli: resolvePnpmCliPath(),
    })
    let inspected
    try {
      inspected = await managedGitRuntimeService.inspect([runtimeBin])
    } catch (error) {
      await logStore.append(
        `[managed-git] external plugin Git inspection failed: ${error instanceof Error ? error.name : 'unknown'}`,
      ).catch(() => {})
      return Object.freeze([runtimeBin])
    }
    if (['bundled', 'managed', 'system'].includes(inspected.source)) {
      return prioritizeRuntimeBinPathEntries(runtimeBin, inspected.pathEntries)
    }
    let outcome
    try {
      outcome = await managedGitRuntimeService.repair([runtimeBin])
    } catch (error) {
      await logStore.append(
        `[managed-git] external plugin Git preparation failed: ${error instanceof Error ? error.name : 'unknown'}`,
      ).catch(() => {})
      return Object.freeze([runtimeBin])
    }
    if (!['bundled', 'managed', 'system'].includes(outcome.source)) {
      return Object.freeze([runtimeBin])
    }
    if (outcome.source === 'bundled') {
      await logStore.append('[managed-git] verified bundled Git selected for external plugin installation').catch(() => {})
    } else if (outcome.source === 'managed') {
      await logStore.append('[managed-git] verified managed Git selected for external plugin installation').catch(() => {})
    }
    return prioritizeRuntimeBinPathEntries(runtimeBin, outcome.pathEntries)
  }
  // Keep the legacy approval ledger readable so users can revoke grants
  // created by earlier releases. Startup no longer creates an isolated
  // recovery session or asks users to choose a loading mode.
  let fullUserPermissionStore
  try {
    fullUserPermissionStore = new FreeModePermissionStore({
      path: join(userData, 'free-mode-permissions.json'),
    })
    await fullUserPermissionStore.load()
  } catch (error) {
    fullUserPermissionStore = undefined
    await logStore.append(
      `[plugins] legacy permission ledger unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
    ).catch(() => {})
  }
  const revokeFullUserTrust = async () => {
    if (fullUserPermissionStore === undefined) {
      throw new Error('the local permission store could not be opened')
    }
    const revokedCount = await fullUserPermissionStore.revokePersistentGrants()
    await logStore.append(`[plugins] revoked legacy full-user trust count=${revokedCount}`).catch(() => {})
    return true
  }
  const starPromptStatePath = join(userData, 'star-prompt-state.json')
  const starPromptStore = new StarPromptStore({ path: starPromptStatePath })
  const previewStarPrompt = process.env.DSH_DESKTOP_STAR_PROMPT_PREVIEW === '1'
  const removeStarPromptSurface = installStarPromptSurface({
    browserWindow: mainWindow,
    forceVisible: previewStarPrompt,
    isEligible: () => starPromptStore.isEligible(),
    onError: (error) => void logStore.append(`[star-prompt] ${error.message}`),
  })
  const releaseGuideStore = new ReleaseGuideStore({ path: join(userData, 'release-guide-state.json') })
  let starPromptPreSeededForCurrentRelease = false
  let starPromptHadPriorRelease = false
  try {
    const { shownVersions } = await readVersionPromptState(starPromptStatePath)
    starPromptPreSeededForCurrentRelease = shownVersions.includes(STAR_PROMPT_VERSION)
    starPromptHadPriorRelease = shownVersions.length > 0 && !starPromptPreSeededForCurrentRelease
  } catch (error) {
    await logStore.append(`[star-prompt] failed to inspect pre-seeded state: ${error instanceof Error ? error.message : String(error)}`)
  }
  let starPromptClaimedThisSession = false
  const openReleaseGuideSurface = async () => {
    productMetrics.recordSurface('help')
    const opened = await applyReleaseGuideSurface({ webContents: mainWindow?.webContents, forceVisible: true, showDelayMs: 0 })
    if (opened) await releaseGuideStore.markSeen(RELEASE_GUIDE_VERSION).catch(() => {})
    return opened
  }
  const closePreferencesStore = new DesktopClosePreferencesStore(desktopPreferencesPath)
  const updateChannelStore = new DesktopUpdateChannelStore(updateChannelPreferencesPath, {
    // Renderer pages can request a channel, but only this native dialog can
    // approve a Stable-to-Beta transition when the store processes the request.
    confirmBeta: async () => {
      const confirmation = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '切换到 Beta 更新通道',
        message: 'Beta 更新可能包含未完成验证的功能。',
        detail: 'Stable 用户不会被自动切换到 Beta。切回 Stable 不会自动降级已安装的更高 Beta。',
        buttons: ['切换到 Beta', '保持 Stable'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      return confirmation.response === 0
    },
    onLockCleanupError: error => {
      void logStore.append(`[updater] preferences lock cleanup failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
    },
    onCommit: (next) => {
      const channelChanged = next.channel !== updatePreferences.channel
      updatePreferences = next
      if (channelChanged) updateController?.setUpdateChannel(next.channel)
    },
  })
  let [{ closeBehavior }, updatePreferences] = await Promise.all([
    closePreferencesStore.load(),
    updateChannelStore.loadPreferences(),
  ])
  let trayLifecycle
  let closeBehaviorController
  let refreshApplicationMenu = () => {}
  const getCloseBehavior = () => closeBehavior
  const synchronizeBackgroundMode = () => {
    if (!trayLifecycle) return
    if (closeBehavior === CLOSE_BEHAVIORS.QUIT) {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) restoreDesktopWindow(mainWindow)
      trayLifecycle.dispose()
    }
    else trayLifecycle.ensure()
    void trayLifecycle.refresh()
  }
  const closeBehaviorUpdater = createCloseBehaviorUpdater(async (value) => {
    const hadBackgroundAutomation = isBackgroundAutomationEnabled(closeBehavior)
    closeBehavior = await closePreferencesStore.saveCloseBehavior(value)
    synchronizeBackgroundMode()
    refreshApplicationMenu()
    if (hadBackgroundAutomation !== isBackgroundAutomationEnabled(closeBehavior) && runtimeProvider?.status?.state === 'ready') {
      try {
        await runtimeProvider.recover()
      } catch (error) {
        await logStore.append(`[background] runtime restart after automation setting change failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return closeBehavior
  })
  const setCloseBehavior = value => closeBehaviorUpdater.set(value)
  await logStore.append(`[startup] application-ready=${Math.round(applicationReadyAt - applicationStartedAt)}ms`)
  if (!updatePreferences.exists) {
    const seededChannel = initialUpdateChannel({
      hasPersistedPreference: userDataStartupRecovery.quarantined.includes(basename(updateChannelPreferencesPath)),
      hasExistingDesktopState: existingHomeAtLaunch,
      appVersion: desktopVersion,
    })
    if (seededChannel === 'beta') {
      await updateChannelStore.seedIfMissing(seededChannel).catch(async (error) => {
        await logStore.append(`[updater] could not seed Beta channel preference: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
  }
  const pluginRecoveryStateDir = join(userData, 'plugin-recovery')
  const runtimePortStatePath = join(desktopProfileDir, '.dsh-desktop-runtime.json')
  const userPluginArchive = new UserPluginArchive({
    profileDir: desktopProfileDir,
    archiveDir: join(userData, 'plugin-archives', 'desktop'),
  })
  let blockedPluginArchiveRecovery
  const repairIncidentStore = new RepairIncidentStore({ userDataDir: userData })
  try {
    const recoveredPluginMutation = await userPluginArchive.recover()
    if (recoveredPluginMutation.blocked === true) {
      blockedPluginArchiveRecovery = Object.freeze({
        ...recoveredPluginMutation,
        source: 'legacy-profile-archive',
      })
      await logStore.append(
        `[plugins] persistent plugin transaction recovery blocked code=${recoveredPluginMutation.code} phase=${recoveredPluginMutation.phase}`,
      )
    } else if (recoveredPluginMutation.recovered) {
      await logStore.append('[plugins] restored an interrupted persistent plugin transaction before direct startup')
    }
  } catch (error) {
    await logStore.append(`[plugins] persistent plugin transaction recovery failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
    blockedPluginArchiveRecovery = Object.freeze({
      recovered: false,
      blocked: true,
      code: USER_PLUGIN_ARCHIVE_RECOVERY_CODES.RECOVERY_FAILED,
      phase: 'unknown',
      source: 'legacy-profile-archive',
    })
  }
  const { runtimePackages, runtimeCriticalFiles, elapsed: packageResolutionMs } = await packageDiscovery
  await logStore.append(
    `[startup] package-resolution=${Math.round(packageResolutionMs)}ms packages=${runtimePackages.size}`,
  )
  let qqBotCredentials
  let qqBotBinding
  const qqBotCredentialStore = new QqBotCredentialStore({
    path: join(userData, 'qqbot-credentials.json'),
    safeStorage,
  })
  qqBotCredentials = await qqBotCredentialStore.load().catch(async (error) => {
    await logStore.append(
      `[qqbot] failed to load credentials: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  })
  let auditFullProfileIntegrity
  const ensureProfileForMode = async (mode, { onManifestWrite, beforeManifestWrite } = {}) => {
    const profileStartedAt = performance.now()
    try {
      const repair = async () => {
        if (mode === 'full') await desktopMigrations.prepare()
        if (mode === 'builtins') await desktopMigrations.rollback({ resumeOnly: true })
        return ensureDesktopProfile({
          dshHome, packageRoots: runtimePackages, mode, onManifestWrite, beforeManifestWrite,
          // While binding or unbinding, the service owns the in-flight patch state.
          resolveQqBotEnabled: () => qqBotBinding?.status().pending ? undefined : Boolean(qqBotCredentials),
        })
      }
      const migration = mode === 'full' && auditFullProfileIntegrity !== undefined
        ? await migrateLegacyRuntimeIntegrity({
          audit: auditFullProfileIntegrity,
          repair,
          verify: () => auditFullProfileIntegrity({ afterRepair: true }),
        })
        : undefined
      const result = migration?.repairResult ?? await repair()
      if (
        mode === 'full'
        && communityHomeMigration !== undefined
        && typeof communityHomeMigrationResult?.transactionId === 'string'
        && communityHomeMigrationResult.state !== 'COMMITTED'
      ) {
        const packageValidation = await communityHomeMigration.markPackagesValidated(
          communityHomeMigrationResult.transactionId,
        )
        communityHomeMigrationResult = Object.freeze({
          ...communityHomeMigrationResult,
          state: packageValidation.state,
        })
      }
      if (migration?.repaired) {
        await logStore.append(
          `[plugins] repaired legacy Runtime dependency drift reason=${migration.before.reasonCode}`,
        )
      }
      await logStore.append(
        '[startup] profile-ready=' + Math.round(performance.now() - profileStartedAt) + 'ms packages=' + runtimePackages.size + ' mode=' + mode,
      )
      return result
    } catch (error) {
      if (mode === 'full') {
        if (isDesktopProfileWriteConflict(error)) desktopMigrations.deferRollbackForProfileConflict()
        const reason = typeof error?.audit?.reasonCode === 'string' ? error.audit.reasonCode : 'unknown'
        const cause = typeof error?.cause?.code === 'string' ? error.cause.code : 'unknown'
        await logStore.append(`[startup] full profile init failed code=${error?.code ?? 'unknown'} reason=${reason} cause=${cause}`).catch(() => {})
      }
      if ((mode === 'builtins' || mode === 'repair') && !isDesktopProfileWriteConflict(error)) {
        await logStore.append(`[startup] profile init for ${mode} failed: ${error.message}; attempting clean rebuild`).catch(() => {})
        const targetProfileDir = desktopProfileDirectory(dshHome, MANAGED_DESKTOP_PROFILE_NAMES[mode])
        const corruptedBackup = `${targetProfileDir}.corrupt-${Date.now()}`
        try {
          await rename(targetProfileDir, corruptedBackup).catch(() => {})
          const retryResult = await ensureDesktopProfile({ dshHome, packageRoots: runtimePackages, mode })
          await logStore.append(`[startup] clean rebuild for ${mode} profile succeeded`).catch(() => {})
          return retryResult
        } catch (retryError) {
          await logStore.append(`[startup] clean rebuild for ${mode} profile failed: ${retryError.message}`).catch(() => {})
        }
      }
      throw error
    } finally {
      if (mode === 'full') releaseDesktopProfileIngress()
    }
  }
  const ensureProfile = options => ensureProfileForMode('full', options)
  const desktopRuntimeEnvironment = () => desktopRuntimeEnvironmentFor({
    credentialEnvironment: legacyCredentialEnvironment,
    proxyEnvironment: {
      ...runtimeProxyProjection.environment,
      DSH_DESKTOP_API_PROXY_DIRECT: networkPlan.api?.mode === 'direct' ? '1' : '',
      DSH_DESKTOP_DOC_PROXY_UNAVAILABLE: runtimeProxyProjection.status === 'unsupported' || networkPlan.api?.mode === 'system' ? '1' : '',
      DSH_DESKTOP_ACP_GESTURE_PUBLIC_KEY: acpInteraction.publicKeyBase64,
      DSH_DESKTOP_COMMUNITY_TELEMETRY_AVAILABLE: productAnalyticsIdentity ? '1' : '0',
      DSH_DESKTOP_CHECKPOINT_GIT: checkpointGitPath ?? '',
    },
    qqBotCredentials,
    backgroundAutomation: true,
    fullUser: true,
    lanGatewayBaseUrl: lanGateway?.baseUrl ?? desktopLanGatewayBaseUrl(initialLanGatewayConfig),
  })
  const projectRoot = runtimeWorkspace(app)
  const runtimeBin = await ensurePnpmCommandShim({
    directory: primaryRuntimeBinDirectory,
    executable: process.execPath,
    pnpmCli: resolvePnpmCliPath(),
  })
  const runtimeSupportDirectory = app.isPackaged
    ? join(process.resourcesPath, 'runtime-support')
    : join(SOURCE_DIR, '..', 'runtime-support')
  const desktopPipeOverlay = join(runtimeSupportDirectory, 'desktop-pipe.patch.yml')
  const runtimeMatrixPath = join(runtimeSupportDirectory, 'supported-runtimes.json')
  const knownGoodRuntimePath = join(runtimeSupportDirectory, 'known-good.json')
  const developmentLockfilePath = join(SOURCE_DIR, '..', '..', '..', 'pnpm-lock.yaml')
  let runtimeSupportAssessment
  let knownGoodRuntimeEvidence
  let runtimeSupportFailure
  let runtimeSupportStage = 'matrix-read'
  let dshCliPath
  let runtimeVersion
  try {
    const candidate = candidateRuntimeOptions({ isPackaged: app.isPackaged })
    const matrix = candidate === undefined
      ? await readRuntimeSupportMatrix(runtimeMatrixPath, { readFile })
      : JSON.parse(await readFile(candidate.matrixPath, 'utf8'))
    runtimeSupportStage = 'known-good-read'
    const knownGood = candidate === undefined
      ? await readKnownGoodRuntimeEvidence(knownGoodRuntimePath, { readFile })
      : normalizeCandidateRuntimeEvidence(JSON.parse(await readFile(candidate.evidencePath, 'utf8')), candidate.version)
    runtimeSupportStage = 'cli-resolve'
    dshCliPath = resolveDshCliPath()
    runtimeVersion = await readRuntimePackageVersion({ cliPath: dshCliPath, readFile })
    runtimeSupportStage = 'known-good-read'
    if (knownGood.desktopVersion !== desktopVersion
      || knownGood.runtimeVersion !== runtimeVersion
      || knownGood.providerId !== RUNTIME_PROVIDER_ID) {
      throw new Error('known-good Runtime evidence does not match this Desktop installation')
    }
    runtimeSupportStage = 'file-evidence'
    const runtimeFileHashes = await verifyRuntimeFileEvidence({
      cliPath: dshCliPath,
      expectedFileHashes: knownGood.fileHashes,
      readFile,
    })
    let lockfileSha256 = knownGood.lockfile.sha256
    if (!app.isPackaged) {
      const currentLockfileSha256 = createHash('sha256').update(await readFile(developmentLockfilePath)).digest('hex')
      if (currentLockfileSha256 !== knownGood.lockfile.sha256) {
        throw new Error('development lockfile does not match known-good Runtime evidence; regenerate the Runtime support artifacts')
      }
      lockfileSha256 = currentLockfileSha256
    }
    knownGoodRuntimeEvidence = knownGood
    runtimeSupportStage = 'assess'
    const identity = {
      upstreamVersion: runtimeVersion,
      providerId: RUNTIME_PROVIDER_ID,
      desktopVersion,
      integrity: knownGood.integrity,
      lockfileSha256,
      fileHashes: runtimeFileHashes,
      patchEvidence: knownGood.patches,
    }
    runtimeSupportAssessment = candidate === undefined
      ? assessRuntimeSupport(matrix, identity)
      : assessCandidateRuntimeSupport(matrix, identity, candidate.version)
  } catch (error) {
    runtimeSupportFailure = error
    runtimeSupportAssessment = Object.freeze({
      status: 'blocked',
      reason: 'runtime-matrix-unavailable',
      detail: error instanceof Error ? error.message : String(error),
      upstreamVersion: runtimeVersion,
    })
  }
  const installationRepairDetail = runtimeInstallationRepairDetail({
    assessment: runtimeSupportAssessment,
    isPackaged: app.isPackaged,
    cliPath: dshCliPath,
    runtimeVersion,
  })
  if (installationRepairDetail !== undefined) {
    if (app.isPackaged) {
      const diagnostic = runtimeSupportStartupLogDetails({
        reason: runtimeSupportAssessment.reason,
        stage: runtimeSupportStage,
        desktopVersion,
        runtimeVersion,
        error: runtimeSupportFailure,
      })
      await logStore.append(
        `[runtime] packaged support assessment blocked stage=${diagnostic.stage} desktop=${diagnostic.desktopVersion} runtime=${diagnostic.runtimeVersion} reason=${diagnostic.reason} errorCode=${diagnostic.errorCode} error=${diagnostic.errorName} message=${diagnostic.errorMessage}`,
      ).catch(() => {})
    }
    productMetrics.recordInstallationRepairRequired(installationRepairDetail)
    await showDirectStartupState('installation-repair-required')
    return
  }
  const runtimeBaselineRoots = new Map(runtimePackages)
  for (const name of DESKTOP_RUNTIME_PACKAGE_POLICY.names) {
    if (runtimeBaselineRoots.has(name)) continue
    const root = resolvePackageRoot(name, [import.meta.url])
    if (root === undefined) throw new Error(`application Runtime package is missing: ${name}`)
    runtimeBaselineRoots.set(name, root)
  }
  const [runtimeBaseline, { pathEntries: runtimePathEntries, executablePath: checkpointGitPath }] = await Promise.all([
    createRuntimeBaseline({
      desktopVersion,
      runtimeVersion,
      packageRoots: runtimeBaselineRoots,
      policy: DESKTOP_RUNTIME_PACKAGE_POLICY,
    }),
    resolveManagedGitRuntime([runtimeBin], 'primary'),
  ])
  await logStore.append(
    `[runtime] immutable baseline ready packages=${Object.keys(runtimeBaseline.packages).length} fingerprint=${runtimeBaseline.fingerprint.slice(0, 12)}`,
  )
  const reportPluginProfileLockCleanup = error => logStore.append(
    `[plugins] profile write lock cleanup failed: ${error instanceof Error ? error.name : 'unknown'}`,
  )
  const pluginStagingManager = new PluginStagingManager({
    profileDir: desktopProfileDir,
    onLockCleanupError: reportPluginProfileLockCleanup,
    onPhase: ({ transactionId, operation, phase }) => logStore.append(
      `[plugin-tx:${transactionId.slice(3)}] operation=${operation} phase=${phase}`,
    ),
  })
  let stagedRecovery = Object.freeze({ recovered: false })
  if (blockedPluginArchiveRecovery === undefined) {
    try {
      stagedRecovery = await pluginStagingManager.recover({ profileArchive: userPluginArchive })
    } catch (error) {
      await logStore.append(
        `[plugins] staged plugin transaction recovery failed: ${error instanceof Error ? error.name : 'unknown'}`,
      ).catch(() => {})
      stagedRecovery = Object.freeze({
        recovered: false,
        blocked: true,
        code: USER_PLUGIN_ARCHIVE_RECOVERY_CODES.RECOVERY_FAILED,
        phase: 'unknown',
        source: 'staged-plugin-transaction',
      })
    }
  }
  if (stagedRecovery.blocked === true) {
    if (stagedRecovery.code === STAGED_PROFILE_CONFLICT) desktopMigrations.deferRollbackForProfileConflict()
    blockedPluginArchiveRecovery = stagedRecovery
    await logStore.append(
      `[plugins] staged plugin transaction recovery blocked code=${stagedRecovery.code} phase=${stagedRecovery.phase}`,
    )
  } else if (stagedRecovery.recovered) {
    await logStore.append(
      `[plugins] cleared interrupted staging transaction phase=${stagedRecovery.previousPhase}`,
    )
  }
  let builtinsFallbackDetail = blockedPluginArchiveRecovery === undefined
    ? 'full-retry-failed'
    : 'plugin-archive-blocked'
  let lastPluginGraphFailure
  const managedPackageNames = [...runtimePackages.keys()].filter(name => DESKTOP_RUNTIME_PACKAGE_POLICY.owns(name))
  const validateDesktopPluginGraph = async (profileDir, { restoreMissingManagedLinks = false, phase } = {}) => {
    try {
      return await validateProtectedRuntimeGraph({
        profileDir,
        baseline: runtimeBaseline,
        policy: DESKTOP_RUNTIME_PACKAGE_POLICY,
        managedPackageNames,
        restoreMissingManagedLinks,
      })
    } catch (error) {
      const packageName = error?.details?.name
      if (typeof packageName === 'string' && DESKTOP_RUNTIME_PACKAGE_POLICY.owns(packageName)) {
        lastPluginGraphFailure = Object.freeze({
          phase: phase ?? (profileDir === desktopProfileDir ? 'activated' : 'staging'),
          code: error.code,
          packageName,
          ...(typeof error.details.cause === 'string' ? { filesystemCode: error.details.cause } : {}),
        })
      }
      throw error
    }
  }
  auditFullProfileIntegrity = ({ afterRepair = false } = {}) => auditRuntimeIntegrity({
    profileDir: desktopProfileDir,
    validate: ({ profileDir }) => validateDesktopPluginGraph(profileDir, {
      restoreMissingManagedLinks: afterRepair,
      phase: afterRepair ? 'after-repair' : 'audit',
    }),
  })
  let primaryFullUserPermission
  try {
    primaryFullUserPermission = await ensurePrimaryRuntimeFullUserPermission({
      permissionStore: fullUserPermissionStore,
    })
  } catch (error) {
    await logStore.append(`[permission] primary Runtime authorization failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
    throw error
  }
  if (primaryFullUserPermission.approved !== true) {
    await logStore.append('[permission] primary Runtime full-user authorization was not granted').catch(() => {})
    throw new Error('primary Runtime full-user authorization was not granted')
  }
  let primaryFullUserOverlay
  try {
    primaryFullUserOverlay = await writePrimaryFullUserOverlay({ userData })
  } catch (error) {
    await logStore.append(`[permission] primary Runtime overlay preparation failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
    throw error
  }
  const desktopRuntimeHost = resolveDesktopRuntimeHost()
  const desktopCapabilities = [...new Set(
    Object.values(DESKTOP_SURFACES).flatMap((surface) => desktopContractForSurface(surface).capabilities),
  )].toSorted()
  const hostCompatibility = createHostCompatibilityProvider({
    desktopVersion,
    nodeVersion: process.versions.node,
    runtimeVersion,
    desktopApiVersion: DESKTOP_API_VERSION,
    capabilities: desktopCapabilities,
    surfaces: Object.values(DESKTOP_SURFACES),
    runtimeEvidence: {
      providerId: RUNTIME_PROVIDER_ID,
      runtime: runtimeVersion,
      desktop: desktopVersion,
      matrixArtifact: 'runtime-support/supported-runtimes.json',
      status: runtimeSupportAssessment.status,
      integrity: knownGoodRuntimeEvidence?.integrity,
      lockfileSha256: knownGoodRuntimeEvidence?.lockfile.sha256,
    },
    resolvePackageVersion: (name) => resolveHostPackageVersion(name, runtimeBaseline),
  })
  const pluginRecoveryStore = new PluginRecoveryStore({
    profileDir: desktopProfileDir,
    stateDir: pluginRecoveryStateDir,
    builtInBundles: BUILTIN_BUNDLES,
    onLockCleanupError: error => logStore.append(
      `[plugins] recovery state lock cleanup failed: ${error instanceof Error ? error.name : 'unknown'}`,
    ),
  })
  const pluginManager = new PluginManager({
    profileDir: desktopProfileDir,
    hostCompatibility,
    registry: new PluginRegistry({
      fetchImpl: marketFetch,
    }),
    environment: { ...process.env, ...marketChildProxyProjection.environment },
    pathEntries: runtimePathEntries,
    profileArchive: userPluginArchive,
    stagingManager: pluginStagingManager,
    runtimeGraphValidator: validateDesktopPluginGraph,
    onLockCleanupError: reportPluginProfileLockCleanup,
    beforeMutation: (event) => pluginRecoveryStore.captureSnapshot({
      kind: 'before-mutation',
      label: event?.name ? `${event.type}: ${event.name}` : event?.type ?? '插件变更前',
    }),
  })
  const legacyPluginRecovery = new LegacyPluginRecovery({
    sourceHome: join(homedir(), '.dsh'),
    targetProfileDir: desktopProfileDir,
    statePath: join(pluginRecoveryStateDir, 'legacy-v4.json'),
    protectedNames: [...runtimePackages.keys()],
  })
  await legacyPluginRecovery.initialize().catch(async (error) => {
    await logStore.append(`[plugins] legacy plugin recovery inventory failed: ${error instanceof Error ? error.name : 'unknown'}`)
  })
  const preferredRuntimePort = await selectPreferredRuntimePort(runtimePortStatePath).catch(async (error) => {
    await logStore.append(`[port] failed to read preferred port: ${error instanceof Error ? error.message : String(error)}`)
    return 0
  })

  const broadcastStartupActivity = (activity) => {
    if (!activity || !mainWindow || mainWindow.isDestroyed()) return
    try {
      if (!isStartupDocument(mainWindow.webContents.getURL())) return
      mainWindow.webContents.send('desktop:startup-activity', activity)
    } catch {
      // Best-effort
    }
  }

  const runtimeTransport = desktopRuntimeHost === undefined ? 'pipe' : 'http'
  const credentialHandoff = await createDesktopCredentialHandoff({ home: dshHome, safeStorage }).catch(() => undefined)
  const reviewDeviceGate = await createDesktopReviewDeviceGate(powerMonitor).catch(() => undefined)
  app.once('will-quit', () => {
    void credentialHandoff?.close()
    void reviewDeviceGate?.close()
  })
  const createPrimaryRuntimeController = (profileName) => {
    const controller = new DshRuntimeController({
      cliPath: dshCliPath,
      cwd: projectRoot,
      dshHome,
      profileName,
      runtimeHost: desktopRuntimeHost,
      executable: process.execPath,
      logStore,
      autoRestart: false,
      startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
      pathEntries: runtimePathEntries,
      patchFiles: [
        primaryFullUserOverlay,
        ...(runtimeTransport === 'pipe' ? [desktopPipeOverlay] : []),
      ],
      transport: runtimeTransport,
      preferredPort: preferredRuntimePort,
      onReadyPort: (port) => persistRuntimePort(runtimePortStatePath, port),
      environmentProvider: () => ({
        ...desktopRuntimeEnvironment(),
        [RUNTIME_RELOCATION_VERIFY_ENV]: verifyingDataMigration ? dataMigration.verificationCatalog : undefined,
        [RUNTIME_REVIEW_DEVICE_GATE_ENV]: profileName === DESKTOP_PROFILE_NAME ? reviewDeviceGate?.value : undefined,
      }),
      credentialHandoff: () => credentialHandoff?.issue(),
      preflight: () => assertRuntimeIntegrity({ resolvedFiles: runtimeCriticalFiles }),
    })
    controller.on('line', ({ stream, line }) => {
      if (controller.status.state !== 'starting') return
      const activity = formatStartupActivity(stream, line)
      if (activity) broadcastStartupActivity(activity)
    })
    return controller
  }
  const runtimeIdentity = {
      packageName: '@deepseek-ai/dsh',
      version: runtimeVersion,
      cliRelativePath: 'lib/bin.js',
    }
  const runtimeSupportEvidence = {
      manifestSchemaVersion: 1,
      source: 'package-and-lockfile',
      matrix: runtimeSupportAssessment,
      ...(knownGoodRuntimeEvidence === undefined ? {} : {
        knownGood: {
          runtimeVersion: knownGoodRuntimeEvidence.runtimeVersion,
          providerId: knownGoodRuntimeEvidence.providerId,
          integrity: knownGoodRuntimeEvidence.integrity,
          lockfileSha256: knownGoodRuntimeEvidence.lockfile.sha256,
        },
      }),
    }
  const rawRuntimeController = createPrimaryRuntimeController(DESKTOP_PROFILE_NAME)
  const builtinsRuntimeController = createPrimaryRuntimeController(MANAGED_DESKTOP_PROFILE_NAMES.builtins)
  const fullRuntimeProvider = new DshRuntimeProvider({
    controller: rawRuntimeController,
    ensureProfile,
    dshHome,
    profileName: DESKTOP_PROFILE_NAME,
    upstreamVersion: runtimeVersion,
    desktopVersion,
    runtimeIdentity,
    supportEvidence: runtimeSupportEvidence,
    supportStatus: runtimeSupportAssessment.status,
  })
  const builtinsRuntimeProvider = new DshRuntimeProvider({
    controller: builtinsRuntimeController,
    ensureProfile: () => ensureProfileForMode('builtins'),
    dshHome,
    profileName: MANAGED_DESKTOP_PROFILE_NAMES.builtins,
    upstreamVersion: runtimeVersion,
    desktopVersion,
    runtimeIdentity,
    supportEvidence: runtimeSupportEvidence,
    supportStatus: runtimeSupportAssessment.status,
  })
  runtimeProvider = new ActiveRuntimeProvider({
    providers: [fullRuntimeProvider, builtinsRuntimeProvider],
    activeProfileName: DESKTOP_PROFILE_NAME,
    deferReadiness: verifyingDataMigration,
  })
  lanGateway = new DesktopLanGateway({
    store: lanGatewayStore,
    initialConfig: initialLanGatewayConfig,
    getProvider: () => runtimeProvider,
    log: message => logStore.append(message),
    recordFeatureEvent: event => productMetrics.recordFeatureEvent(event),
  })
  await lanGateway.start()
  const removeLanGatewayStatusListener = lanGateway.onStatus((status) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    try { mainWindow.webContents.send('desktop:lan-gateway-status', status) } catch {}
  })
  const runtimeProtocolLifecycle = await installDesktopRuntimeProtocol({
    protocol: mainWindow.webContents.session.protocol,
    getProvider: () => runtimeProvider,
    afterFetch: (request, response) => syncPersistedSkinToMain({ request, response, mainWindow }),
    transformResponse: (request, response) => rendererPrivacy.mergeResponse(request, response),
    beforeFetch: async (request) => {
      await preparePersistedSkinRequest(request)
      if (!process.env.DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE) return
      const pathname = desktopLocalPath(new URL(request.url).pathname)
      let action = (await readFile(process.env.DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE, 'utf8').catch(() => 'open')).trim()
      while (isModelCatalogPath(pathname) && action === 'stall') {
        await new Promise(resolve => setTimeout(resolve, 50))
        action = (await readFile(process.env.DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE, 'utf8').catch(() => 'open')).trim()
      }
      while (pathname === '/api/pet/state' && action === 'stall-pet') {
        await new Promise(resolve => setTimeout(resolve, 50))
        action = (await readFile(process.env.DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE, 'utf8').catch(() => 'open')).trim()
      }
      if (pathname === '/api/session/create' && action === 'reject-session-create') {
        const payload = await request.clone().json()
        return Response.json({
          type: 'server-response',
          rpcId: payload.rpcId,
          method: payload.method,
          result: { ok: false, error: { code: 'gateway/internal', message: 'mode-switch-create-failure-fixture', details: {} } },
        })
      }
      if (pathname === '/api/session/uploadFileBinary' && action === 'reject-next-upload') {
        await writeFile(process.env.DSH_DESKTOP_E2E_RUNTIME_FETCH_GATE, 'open')
        return new Response('isolated upload retry fixture', { status: 503 })
      }
    },
  })
  const unregisterRuntimeStreamIpc = registerDesktopRuntimeStreamIpc({
    ipcMain,
    getProvider: () => runtimeProvider,
  })
  const presetService = new PresetService({
    dshHome,
    desktopVersion,
    runtimeVersion,
    pluginManager,
    runtimeProvider,
  })
  const migrationService = new WebProfileMigrationService({ dshHome, pluginManager })
  const pluginRecovery = new DesktopPluginRecovery({
    controller: runtimeProvider,
    pluginManager,
    store: pluginRecoveryStore,
    ensureProfile,
    builtInBundles: BUILTIN_BUNDLES,
    log: (line) => logStore.append(line),
    automatic: false,
  })
  await pluginRecovery.initialize()
  await pluginRecovery.restoreForDirectStartup().catch(async (error) => {
    await logStore.append(`[plugins] prior disabled-plugin restoration failed: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
  })
  let compatibilityInspection
  const inspectCompatibilityAfterReady = () => {
    if (compatibilityInspection !== undefined) return compatibilityInspection
    compatibilityInspection = (async () => {
      const startedAt = performance.now()
      const diagnostic = await pluginManager.inspectCompatibility({ refreshLock: true })
      await logStore.append(
        `[plugins] compatibility diagnostic ready=${Math.round(performance.now() - startedAt)}ms incompatible=${diagnostic.incompatible.length} unknown=${diagnostic.unknown.length} unavailable=${diagnostic.unavailable.length} lock=${diagnostic.lockError === undefined ? 'published' : 'skipped'}`,
      )
      if (diagnostic.lockError !== undefined) {
        await logStore.append(`[plugins] compatibility lock refresh skipped: ${diagnostic.lockError}`)
      }
      return diagnostic
    })().catch(async (error) => {
      await logStore.append(`[plugins] compatibility inspection skipped: ${error instanceof Error ? error.name : 'unknown'}`).catch(() => {})
      return undefined
    })
    return compatibilityInspection
  }
  qqBotBinding = new QqBotBindingService({
    initialCredentials: qqBotCredentials,
    credentialStore: qqBotCredentialStore,
    startQrConnect: startQqBotConnector,
    applyProfileEnabled: enabled => applyQqBotProfileEnabled({ dshHome, profileDir: desktopProfileDir, enabled }),
    setRuntimeCredentials: (credentials) => { qqBotCredentials = credentials },
    restartRuntime: () => runtimeProvider.recover(),
    onEventError: (error) => logStore.append(`[qqbot] event delivery failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  const agentTeamFeature = Object.freeze({
    status: async () => Object.freeze({
      available: runtimePackages.has('@deepseek-ai/dsh-agent-team'),
      enabled: await readAgentTeamProfileEnabled({ profileDir: desktopProfileDir }),
      version: AGENT_TEAM_VERSION,
    }),
    beginChange: (enabled) => beginAgentTeamProfileChange({ profileDir: desktopProfileDir, enabled }),
    confirmChoice: (enabled) => confirmAgentTeamProfileChoice({ profileDir: desktopProfileDir, enabled }),
  })
  const controlCenterStore = new ControlCenterStore({ path: join(dshHome, 'desktop-control-center.json') })
  const controlCenterFeature = Object.freeze({
    status: () => controlCenterStore.status({ packageRoots: runtimePackages }),
    beginFeatureChange: (kind, enabled, provider) => controlCenterStore.beginFeatureChange(kind, enabled, provider),
    test: (kind, provider) => controlCenterStore.probe(kind, provider, { packageRoots: runtimePackages }),
    openPermissionSettings: async (kind) => {
      if (kind !== 'computer') return false
      if (process.platform === 'darwin') {
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
        return true
      }
      if (process.platform === 'win32') {
        await shell.openExternal('ms-settings:privacy')
        return true
      }
      return false
    },
  })

  const persistUpdateChannel = async (channel) => {
    const persisted = await updateChannelStore.save(channel)
    if (persisted === channel) void logStore.append(`[updater] update channel selected: ${persisted}`).catch(() => {})
    return persisted
  }
  const persistUpdateDownloadRoute = async (route) => {
    const persisted = await updateChannelStore.saveDownloadRoute(route)
    void logStore.append(`[updater] update download route selected: ${persisted}`).catch(() => {})
    return persisted
  }
  installNavigationPolicy({
    webContents: mainWindow.webContents,
    ownerWindow: mainWindow, relayReturn,
    getRuntimeOrigin: () => activeOrigin,
    openExternal: (url) => shell.openExternal(url),
    onError: (error) => logStore.append(`[navigation] ${error instanceof Error ? error.message : String(error)}`),
  })
  installRendererPermissions({
    session: mainWindow.webContents.session,
    getActiveOrigin: () => activeOrigin,
  })
  mainWindow.webContents.session.on('will-download', (_event, item) => {
    void promptForDownloadDestination({
      item,
      parentWindow: mainWindow,
      downloadsDirectory: downloadsDirectoryOf(app),
      showSaveDialog: (window, options) => dialog.showSaveDialog(window, options),
      log: (line) => logStore.append(line),
    })
  })
  const removeSettingsWindow = installSettingsWindow({
    browserWindow: mainWindow,
    onError: (error) => void logStore.append(`[settings-window] ${error.message}`),
  })

  const notificationService = new DesktopNotificationService({
    protocol: metadata.protocol,
    isForeground: () => Boolean(
      mainWindow?.isFocused?.()
      || desktopWindowFactory.extensionWindow?.isFocused?.()
    ),
    routeDeepLink: async (link) => { deepLinkRouter.dispatchValidated(link) },
    showNative: ({ title, body, onClick }) => {
      if (!Notification?.isSupported?.()) return false
      const notification = new Notification({ title, body })
      if (onClick) notification.once('click', onClick)
      notification.show()
      return true
    },
  })

  let sessionRecoverySkippedCount = 0
  let sessionRecoveryRecoveredCount = 0
  let nativeComputerProviderFailureObserved = false
  let nativeComputerProviderRecoveryActive = false
  const observeSessionRecoveryLine = (entry) => {
    const line = String(entry?.line ?? '')
    const skipped = /\[dsh-session-recovery\]\s+skipped=(\d+)\s+kind=corrupt-zstd-header(?:\s|$)/u.exec(line)
    if (skipped !== null) {
      const count = Number(skipped[1])
      if (Number.isSafeInteger(count) && count > 0) {
        sessionRecoverySkippedCount = Math.max(sessionRecoverySkippedCount, Math.min(count, 1_000_000))
      }
    }
    const recovered = /\[dsh-session-recovery\]\s+recovered=(\d+)\s+kind=plaintext-zstd-mismatch(?:\s|$)/u.exec(line)
    if (recovered !== null) {
      const count = Number(recovered[1])
      if (Number.isSafeInteger(count) && count > 0) {
        sessionRecoveryRecoveredCount = Math.max(sessionRecoveryRecoveredCount, Math.min(count, 1_000_000))
      }
    }
  }
  runtimeProvider.on('line', observeSessionRecoveryLine)
  runtimeProvider.on('line', (entry) => {
    const line = String(entry?.line ?? '')
    if (
      /(?:cua-driver-native|computer-use-cua-driver-native)/iu.test(line)
      && /(?:error|failed|failure|crash|exception)/iu.test(line)
    ) nativeComputerProviderFailureObserved = true
    const metric = parseValueModeRuntimeTelemetryLine(line)
    if (metric?.event === 'cost_mode_route') productMetrics.recordCostModeRoute(metric)
    else if (metric) productMetrics.recordValueModeCall(metric.outcome, metric.role)
  })
  const exportDiagnostics = () => exportStartupDiagnostics({
    dialog,
    getWindow: () => mainWindow ?? desktopWindowFactory.extensionWindow,
    downloadsDirectory: downloadsDirectoryOf(app),
    application: {
      productName: metadata.productName,
      version: desktopVersion,
      platform: process.platform,
      arch: process.arch,
      osRelease: osRelease(),
      runtimeVersion,
    },
    controller: runtimeProvider,
    pluginRecovery,
    legacyPluginRecovery,
    pluginManager,
    pluginArchiveRecovery: blockedPluginArchiveRecovery,
    pluginGraphFailure: lastPluginGraphFailure,
    logStore,
    updateChannel: updateController?.getChannel?.() ?? 'stable',
    installation: {
      packaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
    },
    network: desktopNetworkStatus,
    runtimeSupport: runtimeProvider.getSupportEvidence?.(),
    sessionRecovery: { skipped: sessionRecoverySkippedCount, recovered: sessionRecoveryRecoveredCount },
    repairIncidentStore,
    startupAttempt: latestStartupAttempt,
    redactionRoots: [
      { path: desktopProfileDir, replacement: '<desktop-profile>' },
      { path: userData, replacement: '<desktop-user-data>' },
      { path: dshHome, replacement: '<dsh-home>' },
      { path: projectRoot, replacement: '<workspace>' },
    ],
  })

  unregisterStartupIpc()
  const conversationImportService = new ConversationImportService({
    dshHome,
    currentWorkspaceDir: projectRoot,
    runtimeProvider,
    fetchImpl: (input, init) => runtimeProvider.fetch(input, init),
    getRuntimeOrigin: () => runtimeProvider?.status?.url,
    getCapabilityToken: () => runtimeProvider?.getWorkspaceFileOpenToken?.(),
  })
  const unregisterIpc = registerDesktopIpc({
    ipcMain,
    openExtensions: options => createExtensionWindow(options),
    createAcpInteractionProof: acpInteraction.issue,
    undoFileOrganization: createFileOrganizationUndo({
      runtimeProvider,
      confirmApproval: acpInteraction.confirmFileOrganizationUndo,
      async showConfirmation(pending, preview) {
        const zh = app.getLocale().startsWith('zh')
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'warning', title: zh ? '撤回文件整理' : 'Undo file organization',
          message: zh ? `将 ${pending} 个文件恢复到原位置？` : `Restore ${pending} files to their original locations?`,
          detail: preview + (pending > 6 ? '\n…' : ''),
          buttons: zh ? ['取消', '确认撤回'] : ['Cancel', 'Undo'],
          defaultId: 0, cancelId: 0, noLink: true,
        })
        return choice.response === 1
      },
    }),
    confirmMcpAppTool: (event, challengeId) => acpInteraction.confirmMcpAppTool(event, challengeId, async id => {
      try {
        const endpoint = new URL(`/api/mcp-apps/approval/${id}`, runtimeProvider.status?.url)
        const response = await runtimeProvider.fetch(endpoint.href, {
          headers: { 'x-dsh-mcp-apps': '1' }, signal: AbortSignal.timeout(3000),
        })
        if (!response.ok) return false
        const { serverName, toolName, argumentsPreview } = await response.json()
        if (typeof serverName !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/u.test(serverName)
          || typeof toolName !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/u.test(toolName)) return false
        const zh = app.getLocale().startsWith('zh')
        const argumentText = typeof argumentsPreview === 'string'
          ? argumentsPreview.replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 1000)
          : ''
        const result = await dialog.showMessageBox(mainWindow, {
          type: 'warning', title: zh ? 'MCP App 工具审批' : 'MCP App tool approval',
          message: zh ? `允许 ${serverName} 执行 ${toolName} 吗？` : `Allow ${serverName} to run ${toolName}?`,
          detail: argumentText, buttons: zh ? ['拒绝', '允许一次'] : ['Reject', 'Allow once'],
          defaultId: 0, cancelId: 0, noLink: true,
        })
        return result.response === 1
      } catch { return false }
    }),
    confirmCheckpointRestore: (event, challengeId) => acpInteraction.confirmCheckpointRestore(event, challengeId, async id => {
      try {
        const endpoint = new URL(`/api/dsh-checkpoints/approval/${id}`, runtimeProvider.status?.url)
        const response = await runtimeProvider.fetch(endpoint.href, {
          headers: { 'x-dsh-checkpoints': '1' }, signal: AbortSignal.timeout(3000),
        })
        if (!response.ok) return false
        const { result } = await response.json()
        const { files, deleteCount, target } = result ?? {}
        if (!Number.isSafeInteger(files) || files < 1 || !Number.isSafeInteger(deleteCount) || deleteCount < 0
          || deleteCount > files || typeof target !== 'string' || !/^[a-z0-9-]{12,64}$/iu.test(target)) return false
        const zh = app.getLocale().startsWith('zh')
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'warning', title: zh ? '工作区检查点恢复' : 'Workspace checkpoint restore',
          message: zh ? `恢复检查点 ${target.slice(0, 12)}？` : `Restore checkpoint ${target.slice(0, 12)}?`,
          detail: zh ? `将应用 ${files} 项文件变更，其中 ${deleteCount} 项为删除。当前状态会先保存为撤销检查点。`
            : `This applies ${files} file changes, including ${deleteCount} deletions. The current state is saved as an undo checkpoint first.`,
          buttons: zh ? ['取消', '确认恢复'] : ['Cancel', 'Restore'],
          defaultId: 0, cancelId: 0, noLink: true,
        })
        return choice.response === 1
      } catch { return false }
    }),
    app,
    surfaceRegistry,
    controller: runtimeProvider,
    runtimeProvider,
    locations: {
      program: app.isPackaged ? dirname(app.getPath('exe')) : dirname(SOURCE_DIR),
      data: dshHome,
      cache: [join(userData, 'Cache'), join(dshHome, 'cache'), process.env.DSH_DESKTOP_BROWSER_COMPONENT_CACHE].filter(Boolean).join('\n'),
    },
    dataMigration: dataMigrationActions,
    conversationImportService,
    openConversationImport: () => createHandoffWindow(),
    pickProjectDirectory: () => pickProjectDirectory(),
    pickConversationSourceDirectory: (sourceKind) => pickProjectDirectory({
      title: sourceKind === 'codex' ? '选择 Codex 数据文件夹（通常是 .codex）' : '选择 Claude Code 数据文件夹（通常是 .claude）',
    }),
    getConversationImportWindow: () => desktopWindowFactory.handoffWindow,
    onConversationImportConfirmed: async (importResult) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.show()
      mainWindow.focus()

      // Notify renderer of successful import with real session and workspace metadata
      mainWindow.webContents.send('desktop:conversation-imported', importResult)

      if (importResult?.sessionId) {
        // Reuse the existing validated deep-link channel. The task-board
        // client already opens a session through the official sessions API;
        // the old private channel had no renderer subscriber and therefore
        // left the user on the previous conversation.
        const sessionId = String(importResult.sessionId)
        const link = {
          kind: 'session',
          id: sessionId,
          href: desktopDeepLink(`session/${encodeURIComponent(sessionId)}`),
        }
        try {
          // Keep the import navigation in the readiness queue. loadURL may
          // have resolved while the renderer is still mounting the task-board
          // deep-link listener.
          deepLinkRouter.dispatchValidated(link, { queueUntilReady: true })
        } catch {
          // The import itself is committed; navigation remains best-effort.
          mainWindow.webContents.send('desktop:deep-link', {
            kind: 'session',
            id: String(importResult.sessionId),
            href: desktopDeepLink(`session/${encodeURIComponent(String(importResult.sessionId))}`),
          })
        }
      }
    },
    getWindow: () => mainWindow,
    metadata,
    version: desktopVersion,
    platform: process.platform,
    pluginRecovery,
    ensureProfile,
    openLogs: () => shell.openPath(logsDirectory),
    exportDiagnostics,
    exitApp: () => app.quit(),
    handleHelpAction: (action) => {
      if (action === 'community') return createCommunityWindow()
      if (action === 'release-guide') return openReleaseGuideSurface()
      if (action === 'updates') {
        productMetrics.recordSurface('updates')
        return updateController?.check({ manual: true })
      }
      productMetrics.recordSurface('help')
      if (action === 'export-diagnostics') return exportDiagnostics()
      if (action === 'downloads') return shell.openExternal(GITHUB_DOWNLOADS_URL)
      if (action === 'feedback') return shell.openExternal(GITHUB_FEEDBACK_URL)
      if (action === 'project') return shell.openExternal(GITHUB_PROJECT_URL)
      if (action === 'sponsor') return shell.openExternal(AFDIAN_SPONSOR_URL)
      return shell.openExternal(PRIVACY_POLICY_URL)
    },
    handleToolAction: (action) => {
      if (action === 'terminal') return toggleDesktopTerminal()
      if (action === 'terminal-open') return toggleDesktopTerminal({ openOnly: true })
      if (action === 'conversation-import') return createHandoffWindow()
      if (action.startsWith('whale-')) {
        // Only the current workbench owns this local view. Never queue a launch
        // for a replacement document or fall through to the settings dock.
        if (!mainWindow || mainWindow.isDestroyed() || runtimeProvider.status.state !== 'ready') return
        let page
        try {
          page = new URL(mainWindow.webContents.getURL())
        } catch {
          return
        }
        if (page.protocol !== 'dsh-runtime:' || page.host !== 'app' || page.searchParams.has('desktop-dock-setting')) return
        mainWindow.webContents.send('desktop:whale-island-open', action.slice('whale-'.length))
        return
      }
      return createExtensionWindow()
    },
    claimDockEntry: async () => {
      productMetrics.recordDockImpression()
      try {
        const showNudge = await dockNudgeStore.claimLaunch()
        if (showNudge) productMetrics.recordDockNudgeShown()
        return showNudge
      } catch (error) {
        await logStore.append(`[dock] nudge state unavailable: ${error instanceof Error ? error.name : 'unknown'}`)
        return false
      }
    },
    dismissDockNudge: async (reason) => {
      try {
        const dismissed = await dockNudgeStore.dismiss()
        if (dismissed) productMetrics.recordDockNudgeDismissed(reason)
        return dismissed
      } catch (error) {
        await logStore.append(`[dock] nudge dismissal unavailable: ${error instanceof Error ? error.name : 'unknown'}`)
        return false
      }
    },
    openExtensionDock: async (options = {}) => {
      productMetrics.recordDockClick()
      try {
        const dismissed = await dockNudgeStore.dismiss()
        if (dismissed) productMetrics.recordDockNudgeDismissed('clicked')
      } catch {}
      try {
        const window = await createExtensionWindow()
        if (options.destination) window.webContents.send('extensions:navigate', { destination: options.destination })
        else if (options.setting) window.webContents.send('extensions:navigate', {
          setting: options.setting, ...(options.plugin === undefined ? {} : { plugin: options.plugin }),
        })
        else if (options.tab) window.webContents.send('extensions:navigate', { tab: options.tab })
        productMetrics.recordDockOpened(true)
        return true
      } catch (error) {
        productMetrics.recordDockOpened(false)
        throw error
      }
    },
    onPluginInstallRequest: async (spec) => {
      // Mirrors the .dshpreset handoff: validate in Electron main, open the
      // Extension Dock, and deliver only the structured install source. The
      // dock's install form and its native approval own every later step.
      const window = await createExtensionWindow({ tab: 'plugins' })
      window.webContents.send('extensions:plugin-install-prefill', { spec })
      await logStore.append(`[extensions] plugin install request received for a ${spec.split(':')[0] === 'git' ? 'git' : 'registry'} source`).catch(() => {})
    },
    onScenePackDrop: (path) => dispatchPresetFile(path, { notifyFailure: true }),
    setWindowChromeTheme: (sender, theme, palette) => {
      const target = BrowserWindow.fromWebContents(sender)
      if (!target || target.isDestroyed()) return undefined
      const applied = setWindowChromeTheme(target, theme, palette)
      if (target === mainWindow) {
        desktopWindowFactory.syncTheme(applied, palette)
        syncTerminalPanelTheme(applied)
      } else if (target === desktopWindowFactory.extensionWindow) {
        desktopWindowFactory.syncTheme(applied, palette)
      }
      return applied
    },
    recordStarPromptSuccess: async (sessionId, turn) => {
      if (previewStarPrompt) return false
      try {
        if (!await starPromptStore.recordSuccess(sessionId, turn)) return false
        await applyStarPromptSurface({ webContents: mainWindow?.webContents })
        return true
      } catch (error) {
        await logStore.append(`[star-prompt] failed to update successful-turn state: ${error instanceof Error ? error.name : 'Error'}`)
        return false
      }
    },
    claimStarPrompt: async () => {
      try {
        const claimed = await starPromptStore.claim(STAR_PROMPT_VERSION)
        if (claimed) {
          starPromptClaimedThisSession = true
          if (starPromptHadPriorRelease) {
            await releaseGuideStore.markPending(RELEASE_GUIDE_VERSION).catch(() => {})
          }
        }
        return claimed
      } catch (error) {
        await logStore.append(`[star-prompt] failed to persist display state: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    },
    claimReleaseGuide: async () => {
      try {
        if (starPromptClaimedThisSession) return false
        return await releaseGuideStore.claim(RELEASE_GUIDE_VERSION, {
          suppressIfUnmarked: starPromptPreSeededForCurrentRelease || !starPromptHadPriorRelease,
        })
      } catch (error) {
        await logStore.append(`[release-guide] failed to persist display state: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    },
    getReleaseGuideState: async () => {
      const available = Boolean(getReleaseGuide(RELEASE_GUIDE_VERSION))
      if (!available) return { available: false, version: RELEASE_GUIDE_VERSION, unread: false }
      try {
        return {
          available: true,
          version: RELEASE_GUIDE_VERSION,
          unread: await releaseGuideStore.isUnread(RELEASE_GUIDE_VERSION),
        }
      } catch {
        return { available: true, version: RELEASE_GUIDE_VERSION, unread: false }
      }
    },
    getUpdateController: () => updateController,
    getRepairStatus: async () => {
      const incident = await repairIncidentStore.latest()
      if (incident !== undefined) return incident
      return repairAvailabilityReason === undefined
        ? undefined
        : { reason: repairAvailabilityReason, canRetry: true }
    },
    retryRepair: () => repairRetry(),
    getLanGatewayStatus: () => lanGateway.status,
    configureLanGateway: async (request) => {
      const enabling = request?.enabled === true && lanGateway.status.enabled !== true
      if (enabling) {
        const confirmation = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: '开启本地局域网访问',
          message: '同一局域网内的设备将能访问移动端配对入口。',
          detail: '桌面版只开放移动页面、配对接受、心跳和受设备授权的移动 API；完整 API、文件系统和桌面特权接口仍然拒绝。请只在可信网络中开启。',
          buttons: ['开启局域网访问', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        if (confirmation.response !== 0) {
          productMetrics.recordFeatureEvent({ feature: 'local-lan', outcome: 'cancelled', detail: 'enable' })
          return lanGateway.status
        }
      }
      const before = lanGateway.status
      const status = await lanGateway.configure(request)
      const changed = before.enabled !== status.enabled
        || before.address !== status.address
        || before.port !== status.port
      if (changed && (status.state === 'running' || status.enabled === false)) {
        setImmediate(() => {
          void runtimeProvider.recover().catch(error => logStore.append(
            `[lan-gateway] Runtime reload failed: ${error instanceof Error ? error.name : 'unknown'}`,
          ))
        })
      }
      return status
    },
    getUpdateChannel: () => updatePreferences.channel,
    setUpdateChannel: persistUpdateChannel,
    getUpdateDownloadRoute: () => updatePreferences.downloadRoute,
    setUpdateDownloadRoute: persistUpdateDownloadRoute,
    getSettingsWindowBounds: () => settingsWindowStateStore.load(),
    setSettingsWindowBounds: (bounds) => settingsWindowStateStore.save(bounds),
    onSettingsOpened: () => productMetrics.recordSurface('settings'),
    onUpdateCheck: () => productMetrics.recordSurface('updates'),
    recordValueModeEvent: (event) => productMetrics.recordValueModeEvent(event),
    recordFeatureEvent: (event) => productMetrics.recordFeatureEvent(event),
    notificationService,
    shell,
    getRuntimeOrigin: () => activeOrigin,
    // This closes over Electron main's controller only. The opaque per-Host
    // capability never enters preload, the browser Contract, or status data.
    getWorkspaceFileOpenToken: () => runtimeProvider.getWorkspaceFileOpenToken(),
    openWorkspaceTarget: (options) => openWorkspaceFile({
      ...options,
      fetchImpl: (input, init) => runtimeProvider.fetch(input, init),
    }),
    getBackgroundStatus: () => ({
      enabled: isBackgroundAutomationEnabled(closeBehavior),
      pending: closeBehaviorUpdater.pending,
      closeBehavior,
      trayAvailable: trayLifecycle?.available === true,
    }),
    listSkills: async () => {
      const catalog = await discoverSkills({
        roots: defaultSkillRoots({
          projectRoot,
          dshHome,
          agentsHome: process.env.DSH_AGENTS_HOME,
        }),
      })
      return {
        skills: catalog.skills.map((skill, index) => ({
          id: `${skill.rank}:${index}:${skill.name}`,
          name: skill.name,
          description: skill.description,
          source: skill.source,
          shadowed: Boolean(skill.shadowedBy),
        })),
        diagnostics: catalog.diagnostics.map((item) => ({ error: item.error })),
      }
    },
    // Non-fatal IPC failures go to the bounded log instead of vanishing, so a
    // silently failed update check or settings callback leaves a trace.
    log: (line) => void logStore.append(line),
  })
  mainWindowChromeReady = true
  await applyWindowChrome({
    webContents: mainWindow.webContents,
    iconDataUrl: windowChromeIconDataUrl,
    showHelpMenu: true,
    showToolsMenu: true,
  })

  const pickProjectDirectory = async ({ title = '选择项目目录' } = {}) => {
    const parent = desktopWindowFactory.handoffWindow || mainWindow
    const result = await dialog.showOpenDialog(parent, {
      properties: ['openDirectory'],
      title,
    })
    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0]
    }
    return undefined
  }

  function syncTerminalPanelTheme(theme) { terminalSurface?.setTheme(theme) }
  const createExtensionWindow = (...args) => desktopWindowFactory.createExtensionWindow(...args)
  const createHandoffWindow = (...args) => desktopWindowFactory.createHandoffWindow(...args)
  const createCommunityWindow = (...args) => desktopWindowFactory.createCommunityWindow(...args)

  // Normal plugin installation is already an explicit user action. Keep the
  // source descriptor private to Electron main, revalidate it, and install it
  // transactionally without a second trust or compatibility decision.
  const persistentPluginSourceResolver = new ExternalPluginSourceResolver({ baseDir: desktopProfileDir })
  const resolveFullAccessPlugin = ({ spec }) => persistentPluginSourceResolver.resolve(spec)
  const persistentPluginStagingDirectory = (descriptor) => join(
    userData,
    'plugin-staging',
    assertExternalPluginDescriptor(descriptor).candidateId.slice('sha256:'.length),
  )
  const revalidateFullAccessPlugin = async (descriptor) => {
    const revalidated = await revalidateExternalPluginSource(descriptor, {
      resolver: persistentPluginSourceResolver,
    })
    if ((revalidated.fingerprintKind ?? 'content') !== 'content') return revalidated
    return stageExternalPluginSource(revalidated, {
      stagingDirectory: persistentPluginStagingDirectory(descriptor),
    })
  }
  const completeFullAccessPlugin = async (descriptor) => {
    assertExternalPluginDescriptor(descriptor)
    // pnpm saves local content as a file: dependency that points at this
    // content-addressed Desktop copy. Retain it after success and failure so a
    // repeated local install, or a later registry install, never inherits a
    // dangling dependency. A changed source receives a different candidate ID.
  }

  const communityMarket = createCommunityMarketService({
    fetch: marketFetch,
  })
  const completeBlockedPluginRecovery = async () => {
    if (blockedPluginArchiveRecovery === undefined) {
      return Object.freeze({ resolved: false })
    }
    try {
      const quarantine = blockedPluginArchiveRecovery.source === 'staged-plugin-transaction'
        ? await pluginStagingManager.quarantineBlockedRecovery()
        : await userPluginArchive.quarantineBlockedRecovery()
      blockedPluginArchiveRecovery = undefined
      builtinsFallbackDetail = 'full-retry-failed'
      await logStore.append(
        `[plugins] blocked plugin recovery resolved after successful profile reset quarantined=${quarantine.quarantined === true}`,
      ).catch(() => {})
      return Object.freeze({ resolved: true })
    } catch (error) {
      await logStore.append(
        `[plugins] blocked plugin recovery quarantine failed: ${error instanceof Error ? error.name : 'unknown'}`,
      ).catch(() => {})
      return Object.freeze({ resolved: false })
    }
  }
  let extensionRuntimeMaintenance = false
  let runtimeViewLoad
  const preflightFeatureMutation = async (feature) => {
    const audit = await auditFullProfileIntegrity()
    const activeProfile = runtimeProvider.profileName
    if (activeProfile === DESKTOP_PROFILE_NAME && runtimeProvider.status?.state === 'ready' && audit.status === 'healthy') return
    const safeFeature = ['agent-team', 'browser', 'computer'].includes(feature) ? feature : 'unknown'
    const reason = typeof audit.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/u.test(audit.reasonCode)
      ? audit.reasonCode
      : 'UNKNOWN'
    await logStore.append(`[features] ${safeFeature} switch deferred profile=${activeProfile === DESKTOP_PROFILE_NAME ? 'full' : 'fallback'} audit=${audit.status} reason=${reason}`).catch(() => {})
    const error = new Error('插件环境尚未就绪，请先到拓展坞的「诊断与恢复」修复插件环境，再重试开关。当前运行不会被中断。')
    error.code = 'FEATURE_MUTATION_REPAIR_REQUIRED'
    throw error
  }
  const unregisterExtensionIpc = registerExtensionIpc({
    openDesktopTool: createDesktopToolNavigator({ ipcMain, surfaceRegistry, getMainWindow: () => mainWindow,
      getDockWindow: () => desktopWindowFactory.extensionWindow }),
    selectDockSetting: (id, plugin) => desktopWindowFactory.selectDockSetting(id, plugin),
    ipcMain,
    surfaceRegistry,
    isDockSettingsSender: sender => desktopWindowFactory.isDockSettingsSender(sender),
    dialog,
    shell,
    getWindow: () => desktopWindowFactory.extensionWindow ?? mainWindow,
    pluginManager,
    controller: runtimeProvider,
    dataMigration: dataMigrationActions,
    ensureProfile,
    preflightFeatureMutation,
    projectRoot,
    dshHome,
    agentsHome: process.env.DSH_AGENTS_HOME,
    qqBotBinding,
    agentTeamFeature,
    controlCenterFeature,
    screenshotShortcutFeature: Object.freeze({
      getState: () => screenshotSelection.getShortcutState(),
      setShortcut: async (shortcut) => {
        const result = screenshotSelection.setShortcut(shortcut)
        if (result.ok) {
          await screenshotShortcutStore.save(result.shortcut)
          const state = screenshotSelection.getShortcutState()
          if (mainWindow && !mainWindow.isDestroyed()) {
            try { mainWindow.webContents.send('desktop:screenshot-shortcut-changed', state) } catch {}
          }
          const dockWindow = desktopWindowFactory.extensionWindow
          if (dockWindow && !dockWindow.isDestroyed()) {
            try { dockWindow.webContents.send('extensions:screenshot-shortcut-changed', state) } catch {}
          }
        }
        return result
      },
      setRecording: (() => {
        let recordingDockWindow
        const stopRecording = () => {
          if (recordingDockWindow) {
            recordingDockWindow.off?.('closed', stopRecording)
            recordingDockWindow.off?.('blur', stopRecording)
            recordingDockWindow = undefined
          }
          screenshotSelection.setRecording(false)
        }
        return (recording) => {
          const nextRecording = recording === true
          if (recordingDockWindow) {
            recordingDockWindow.off?.('closed', stopRecording)
            recordingDockWindow.off?.('blur', stopRecording)
            recordingDockWindow = undefined
          }
          const state = screenshotSelection.setRecording(nextRecording)
          if (nextRecording) {
            const dockWindow = desktopWindowFactory.extensionWindow
            if (dockWindow && !dockWindow.isDestroyed()) {
              recordingDockWindow = dockWindow
              dockWindow.once('closed', stopRecording)
              dockWindow.once('blur', stopRecording)
            }
          }
          return state
        }
      })(),
    }),
    pluginRecovery,
    presetService,
    migrationService,
    notificationService,
    communityMarket,
    networkDiagnostics,
    resolveFullAccessPlugin,
    revalidateFullAccessPlugin,
    completeFullAccessPlugin,
    revokeFullUserTrust,
    exportDiagnostics,
    writeClipboardText: async (text) => { clipboard.writeText(text) },
    openLogs: () => shell.openPath(logsDirectory),
    trackProductOperation: (detail, operation) => productMetrics.trackExtensionOperation(detail, operation),
    recordFeatureEvent: (event) => productMetrics.recordFeatureEvent(event),
    onRuntimeMaintenanceChange: (active) => { extensionRuntimeMaintenance = active === true },
    captureNativePluginView: () => {
      const previousLoad = runtimeViewLoad
      return async (notice) => {
        const currentLoad = runtimeViewLoad
        if (!currentLoad || currentLoad === previousLoad) return
        await currentLoad
        if (runtimeViewLoad === currentLoad && mainWindow && !mainWindow.isDestroyed()
          && mainWindow.webContents.getURL().startsWith('dsh-runtime://app/')) {
          mainWindow.webContents.send('desktop:native-page-open', { destination: 'plugins', notice })
        }
      }
    },
    completeBlockedPluginRecovery,
    openNativePage: async (destination) => {
      if (destination === 'workshop') {
        const load = runtimeViewLoad
        if (!load) return false
        await load
        if (runtimeViewLoad !== load || runtimeProvider.status.state !== 'ready') return false
      }
      if (!mainWindow || mainWindow.isDestroyed()) return false
      if (destination === 'workshop' && !mainWindow.webContents.getURL().startsWith('dsh-runtime://app/')) return false
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('desktop:native-page-open', destination === 'workshop'
        ? { destination, sourceUrl: DESKTOP_COMMUNITY_INDEX_URL }
        : destination)
      return true
    },
    openPluginSettings: async (name) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('desktop:plugin-settings-open', Object.freeze({ name }))
      return true
    },
  })
  let legacyNpmRestoreScheduled = false
  const scheduleLegacyNpmRestore = () => {
    if (legacyNpmRestoreScheduled) return
    legacyNpmRestoreScheduled = true
    queueMicrotask(() => {
      void unregisterExtensionIpc.restoreLegacyNpm().then(async (result) => {
        if (result?.restored === true) {
          await logStore.append(`[plugins] restored ${result.plugins.length} legacy NPM plugin(s)`)
        }
      }).catch(async (error) => {
        await logStore.append(`[plugins] legacy NPM plugin recovery failed: ${error instanceof Error ? error.name : 'unknown'}`)
      })
    })
  }
  const dispatchDeepLink = async (link) => {
    if (link.kind === 'extensions' || link.kind === 'preset-preview') {
      await createExtensionWindow({ tab: link.kind === 'preset-preview' ? 'presets' : 'plugins' })
      return
    }
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('desktop:deep-link', link)
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
  const dispatchPresetFile = async (path, { notifyFailure = false } = {}) => {
    await desktopProfileIngressReady
    try {
      const plan = await presetService.previewFile(path)
      const window = await createExtensionWindow()
      window.webContents.send('extensions:navigate', { tab: 'presets' })
      window.webContents.send('extensions:preset-preview', plan)
      return true
    } catch (error) {
      await logStore.append(`[preset] file preview rejected: ${error instanceof Error ? error.name : 'Error'}`).catch(() => {})
      if (notifyFailure && mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, {
          type: 'warning', title: '无法预览场景套装',
          message: '无法打开这份场景套装。请确认文件完整，再从「备份与迁移」选择它以查看详细信息。',
          buttons: ['关闭'],
        }).catch(() => {})
      }
      return false
    }
  }
  desktopIngress.setDispatchers({ deepLink: dispatchDeepLink, presetFile: dispatchPresetFile })
  const loadStartup = async () => {
    if (!runtimePresentation.active) return
    activeOrigin = undefined
    const preview = process.env.DSH_DESKTOP_STARTUP_PREVIEW_STATE
    await loadStartupSurface(preview ? { query: { preview } } : undefined)
  }
  let releaseStartupSurface
  const startupSurfaceReady = new Promise((resolve) => { releaseStartupSurface = resolve })
  let runtimeStartedAt
  let startupRuntimePromise
  let rendererRestartPending = false
  const showRuntime = async (status, runtimeReadyAt) => {
    const ownsLoad = runtimePresentation.beginLoad()
    const isCurrent = () => ownsLoad() && runtimeProvider.status.state === 'ready' && runtimeProvider.status.url === status.url
    await startupSurfaceReady
    if (!isCurrent() || !mainWindow || mainWindow.isDestroyed()) return
    activeOrigin = desktopRuntimeOrigin(status.url)
    if (activeOrigin === undefined) throw new Error('Runtime returned an unsupported Desktop origin')

    // The regular public status broadcast also reads plugin recovery state.
    // Signal actual readiness here so the final label can paint before commit.
    if (isStartupDocument(mainWindow.webContents.getURL())) {
      readyAt = voyageEnabled ? performance.now() : 0
      approach = undefined
      mainWindow.webContents.send('desktop:status', { state: 'ready', phase: 'ready' })
    }
    // Never hold the workbench or its dependent requests for a decorative frame.
    const maxAttempts = 5
    let lastError
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!isCurrent()) return
      if (!mainWindow || mainWindow.isDestroyed()) return
      try {
        await mainWindow.loadURL(decorateDesktopRuntimeUrl(status.url))
        if (!isCurrent()) return
        // Guard against the transient SDK renderer boot-order race where
        // renderSlot('root') fires before any 'root' shell plugin registers,
        // leaving the window blank except for top chrome.
        if (!mainWindow || mainWindow.isDestroyed()) return
        const rootMounted = await waitForRuntimeRoot(mainWindow.webContents)
        if (!isCurrent() || !mainWindow || mainWindow.isDestroyed()) return
        if (!rootMounted) throw new Error('renderer root slot did not mount after load (boot order race)')
        rendererRestartPending = false
        // Keep the community package scan and lock write off the initial
        // renderer load path. This diagnostic does not gate activation.
        void inspectCompatibilityAfterReady()
        if (sessionRecoverySkippedCount > 0) {
          await notificationService.show(
            sessionRecoveryNotification(sessionRecoverySkippedCount),
            { force: true },
          ).catch(() => {})
        }
        if (!isCurrent()) return
        deepLinkRouter.setReady(true)
        const rendererLoadedAt = performance.now()
        productMetrics.recordDirectStartReady({
          detail: existingHomeAtLaunch ? 'existing-home' : 'fresh-home',
          durationMs: rendererLoadedAt - applicationStartedAt,
        })
        void logStore.append(`[startup] renderer-loaded=${Math.round(rendererLoadedAt - runtimeReadyAt)}ms attempt=${attempt}`)
        void logStore.append(`[startup] total-to-renderer=${Math.round(rendererLoadedAt - applicationStartedAt)}ms`)
        if (process.env.DSH_DESKTOP_SMOKE_EXIT === '1') {
          await startupRuntimePromise
          if (!isCurrent()) return
          console.log(`desktop smoke ready: ${activeOrigin}`)
          app.quit()
        }
        return
      } catch (error) {
        if (!isCurrent()) return
        lastError = error
        void logStore.append(`[renderer] load attempt ${attempt}/${maxAttempts} failed: ${error.message}`)
        if (attempt < maxAttempts) {
          const delayMs = attempt * 500
          await new Promise((resolve) => setTimeout(resolve, delayMs))
        }
      }
    }

    if (!isCurrent()) return
    if (rendererRestartPending) {
      void logStore.append(`[renderer] workbench unavailable after restart: ${lastError?.message}`)
      await showDirectStartupState('system-startup-failed').catch(() => {})
      return
    }
    rendererRestartPending = true
    void logStore.append(`[renderer] all ${maxAttempts} load attempts failed: ${lastError?.message}; restarting runtime`)
    try {
      await runtimeProvider.stop()
      if (!ownsLoad()) return
      await runtimeProvider.start()
    } catch (restartError) {
      if (!ownsLoad()) return
      void logStore.append(`[renderer] fallback restart failed: ${restartError.message}`)
      void loadStartup().catch(() => {})
    }
  }
  const recoverFromNativeComputerProviderFailure = (status) => {
    if (status.state !== 'crashed' || !nativeComputerProviderFailureObserved || nativeComputerProviderRecoveryActive) return
    nativeComputerProviderFailureObserved = false
    nativeComputerProviderRecoveryActive = true
    void controlCenterStore.recordComputerProviderFailure().then(async (result) => {
      if (!result.suspended) return
      await logStore.append('[control-center] native computer provider suspended after repeated startup failure')
      await ensureDesktopProfile({ dshHome, packageRoots: runtimePackages, mode: 'full' })
      await runtimeProvider.recover()
    }).catch(error => logStore.append(
      `[control-center] safe-mode recovery failed: ${error instanceof Error ? error.message : String(error)}`,
    )).finally(() => {
      nativeComputerProviderRecoveryActive = false
    })
  }
  runtimeProvider.on('status', (status) => {
    productMetrics.observeRuntimeStatus(status, runtimeTransport)
    if (!verifyingDataMigration) recoverFromNativeComputerProviderFailure(status)
    if (!runtimePresentation.active) {
      deepLinkRouter.setReady(false)
      return
    }
    void trayLifecycle?.refresh()
    if (status.state === 'starting') runtimeStartedAt = performance.now()
    if (status.state === 'starting') {
      sessionRecoverySkippedCount = 0
      sessionRecoveryRecoveredCount = 0
      nativeComputerProviderFailureObserved = false
    }
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (status.state === 'ready' && status.url) {
      const runtimeReadyAt = performance.now()
      if (runtimeStartedAt !== undefined) {
        void logStore.append(`[startup] runtime-ready=${Math.round(runtimeReadyAt - runtimeStartedAt)}ms`)
      }
      runtimeViewLoad = showRuntime(status, runtimeReadyAt)
      void runtimeViewLoad
    } else if (['crashed', 'stopping', 'restarting'].includes(status.state)) {
      deepLinkRouter.setReady(false)
      if (
        runtimeStatusNeedsStartupSurface(status, { extensionMaintenance: extensionRuntimeMaintenance })
        && !mainWindow.webContents.getURL().startsWith('file:')
      ) void loadStartup().catch(() => {})
      if (status.state === 'crashed') {
        const category = runtimeStartupRepairCategory(status)
        const detail = category === 'plugin-startup-failure'
          ? 'plugin-startup'
          : category === 'external-tool-missing'
          ? 'runtime-missing'
          : category === 'packaged-dependency-missing'
          ? 'integrity-failed'
          : 'startup-failed'
        productMetrics.recordFullStartFailed({
          detail,
          durationMs: runtimeStartedAt === undefined ? 0 : performance.now() - runtimeStartedAt,
        })
      }
    }
  })
  const holdRuntime = process.env.DSH_DESKTOP_HOLD_STARTUP === '1'
  const repairRuntime = new RepairRuntimeController({
    ensureProfile: () => ensureDesktopProfile({
      dshHome,
      packageRoots: runtimePackages,
      mode: 'repair',
    }),
    createController: ({ profileName, preferredPort: repairPort, patchFiles, environment }) => new DshRuntimeController({
      cliPath: dshCliPath,
      cwd: projectRoot,
      dshHome,
      profileName,
      executable: process.execPath,
      logStore: { append: async () => {} },
      autoRestart: false,
      startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
      pathEntries: runtimePathEntries,
      patchFiles,
      preferredPort: repairPort,
      environmentProvider: () => Object.freeze({
        ...legacyCredentialEnvironment,
        ...environment,
      }),
      preflight: () => assertRuntimeIntegrity({ resolvedFiles: runtimeCriticalFiles }),
    }),
  })
  const createCandidateProbe = async ({ fingerprint, staged }) => {
    const candidateProfileName = desktopCandidateProfileName(fingerprint)
    const candidateProfileDir = desktopProfileDirectory(dshHome, candidateProfileName)
    const cleanup = async () => rm(candidateProfileDir, { recursive: true, force: true })
    await cleanup()
    await ensureDesktopProfile({
      dshHome,
      packageRoots: runtimePackages,
      mode: 'full',
      profileName: candidateProfileName,
    })
    await cp(join(staged.workspace, 'profile'), candidateProfileDir, {
      recursive: true,
      force: true,
    })
    for (const root of staged.roots.filter(entry => entry.kind === 'plugin')) {
      const target = join(candidateProfileDir, 'node_modules', ...root.packageName.split('/'))
      await rm(target, { recursive: true, force: true })
      await mkdir(dirname(target), { recursive: true })
      await symlink(join(staged.workspace, root.relativePath), target, 'junction')
    }
    const controller = new DshRuntimeController({
      cliPath: dshCliPath,
      cwd: projectRoot,
      dshHome,
      profileName: candidateProfileName,
      executable: process.execPath,
      logStore: { append: async () => {} },
      autoRestart: false,
      startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
      pathEntries: runtimePathEntries,
      patchFiles: [primaryFullUserOverlay],
      preferredPort: 0,
      environmentProvider: () => desktopRuntimeEnvironmentFor({
        credentialEnvironment: legacyCredentialEnvironment,
        qqBotCredentials: undefined,
        backgroundAutomation: false,
        fullUser: true,
      }),
      preflight: () => assertRuntimeIntegrity({ resolvedFiles: runtimeCriticalFiles }),
    })
    const stop = controller.stop.bind(controller)
    const forceStop = controller.forceStop.bind(controller)
    let cleaned = false
    const cleanupOnce = async () => {
      if (cleaned) return
      cleaned = true
      await cleanup()
    }
    controller.stop = async () => {
      try {
        await stop()
      } finally {
        await cleanupOnce()
      }
    }
    controller.forceStop = async () => {
      try {
        await forceStop()
      } finally {
        await cleanupOnce()
      }
    }
    return controller
  }
  const automaticRepair = new AutomaticRepairRunner({
    incidentStore: repairIncidentStore,
    desktopVersion,
    runtimeVersion,
    profileDir: desktopProfileDir,
    builtInBundles: BUILTIN_BUNDLES,
    createTransaction: async ({ incidentDir, fingerprint, roots }) => {
      const manager = new RepairTransactionManager({
        archive: userPluginArchive,
        incidentDir,
        profileDir: desktopProfileDir,
        roots,
      })
      return manager.begin({ incidentFingerprint: fingerprint })
    },
    createCommands: (staged) => discoverAutomaticRepairCommands({
      staged,
      pnpmCli: resolvePnpmCliPath(),
    }),
    repairRuntime,
    publishState: showDirectStartupState,
    createVerifier: ({ fingerprint, staged, commands }) => new RepairVerifier({
      registeredChecks: createRegisteredRepairChecks({
        commands,
        workspace: staged.workspace,
        log: (line) => void logStore.append(line),
      }),
      createProbe: () => createCandidateProbe({ fingerprint, staged }),
    }),
  })
  let builtinsRollbackFailed = false
  let repairToolsCapabilityForJob = 'auto'
  let repairFallbackModelsForJob
  let retryInProgress = false
  const repairReasonForAvailability = (availability) => availability?.reason === 'unsupported-tools'
    ? 'unsupported-tools'
    : availability?.reason === 'missing-credentials'
      ? 'missing-credentials'
      : 'no-model'
  const runAutomaticRepair = async (input) => {
    const repairStartedAt = performance.now()
    productMetrics.recordRepairAgentStarted('default-model')
    let result
    try {
      result = await automaticRepair.run({
        ...input,
        defaultToolsCapability: repairToolsCapabilityForJob,
        fallbackModels: repairFallbackModelsForJob ?? automaticRepair.fallbackModels,
      })
    } catch {
      // The runner owns its internal error boundary; this guard only keeps an
      // unexpected escape from leaving the started metric without its outcome.
      builtinsFallbackDetail = 'repair-failed'
      repairAvailabilityReason = 'repair-failed'
      productMetrics.recordRepairAgentFailed({
        detail: 'model-error',
        durationMs: performance.now() - repairStartedAt,
      })
      return Object.freeze({ status: 'failed', reason: 'repair-host-failed' })
    }
    if (result.status === 'applied') {
      return Object.freeze({
        ...result,
        async commit() {
          await result.commit()
          productMetrics.recordRepairAgentSucceeded({
            detail: result.modelDetail,
            durationMs: performance.now() - repairStartedAt,
          })
        },
        async rollback() {
          try {
            await result.rollback()
            productMetrics.recordRepairAgentFailed({
              detail: 'restart-failed',
              durationMs: performance.now() - repairStartedAt,
            })
          } catch (error) {
            productMetrics.recordRepairAgentFailed({
              detail: 'rollback-failed',
              durationMs: performance.now() - repairStartedAt,
            })
            throw error
          }
        },
      })
    }
    builtinsFallbackDetail = result.reason === 'budget-exhausted'
      ? 'budget-exhausted'
      : result.reason === 'model-unavailable'
        ? 'no-model'
        : 'repair-failed'
    repairAvailabilityReason = builtinsFallbackDetail
    productMetrics.recordRepairAgentFailed({
      detail: result.reason === 'budget-exhausted'
        ? 'budget-exhausted'
        : result.reason === 'model-unavailable'
          ? 'model-unavailable'
          : result.reason === 'timed-out'
            ? 'timeout'
            : result.reason?.includes('verification') || result.reason === 'check-failed'
              ? 'verification-failed'
              : 'model-error',
      durationMs: performance.now() - repairStartedAt,
    })
    return result
  }
  repairRetry = async () => {
    if (retryInProgress) return { accepted: false }
    let availability
    try {
      availability = await resolveRepairModelAvailability({
        dshHome,
        compatibilityEnvironment: legacyCredentialEnvironment,
        fallbackModels: automaticRepair.fallbackModels,
      })
    } catch {
      builtinsFallbackDetail = 'no-model'
      repairAvailabilityReason = 'no-model'
      return { accepted: false, reason: 'no-model' }
    }
    if (availability?.available !== true) {
      const reason = repairReasonForAvailability(availability)
      builtinsFallbackDetail = reason
      repairAvailabilityReason = reason
      return { accepted: false, reason }
    }
    repairAvailabilityReason = undefined
    retryInProgress = true
    try {
      app.relaunch()
      app.quit()
      return { accepted: true }
    } catch {
      retryInProgress = false
      builtinsFallbackDetail = 'full-retry-failed'
      repairAvailabilityReason = 'full-retry-failed'
      return { accepted: false, reason: 'full-retry-failed' }
    }
  }
  const startupCoordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => runtimeProvider.provider(profileName),
    canRepair: async (input) => {
      const blockingProfileFailure = (input?.failureDetails ?? []).find((detail) => (
        detail?.failurePhase === 'profile-bootstrap'
        && detail.failureCategory !== DESKTOP_PROFILE_FAILURE_CATEGORIES.PROFILE_REPAIRABLE
      ))
      if (blockingProfileFailure !== undefined) {
        repairToolsCapabilityForJob = 'auto'
        repairFallbackModelsForJob = undefined
        builtinsFallbackDetail = blockingProfileFailure.failureCategory === DESKTOP_PROFILE_FAILURE_CATEGORIES.PERMISSION_FAILURE
          ? 'profile-permission'
          : blockingProfileFailure.failureCategory === DESKTOP_PROFILE_FAILURE_CATEGORIES.INSTALLATION_FAILURE
            ? 'profile-installation'
            : 'profile-failed'
        repairAvailabilityReason = builtinsFallbackDetail
        return false
      }
      const availability = await resolveRepairModelAvailability({
        dshHome,
        compatibilityEnvironment: legacyCredentialEnvironment,
        fallbackModels: automaticRepair.fallbackModels,
      })
      if (!availability.available) {
        repairToolsCapabilityForJob = 'auto'
        repairFallbackModelsForJob = undefined
        builtinsFallbackDetail = availability.reason === 'unsupported-tools'
          ? 'unsupported-tools'
          : availability.reason === 'missing-credentials'
            ? 'missing-credentials'
            : 'no-model'
        repairAvailabilityReason = builtinsFallbackDetail
      }
      if (availability.available) {
        repairToolsCapabilityForJob = availability.toolsCapability ?? 'auto'
        repairFallbackModelsForJob = availability.fallbackModels
        repairAvailabilityReason = undefined
      }
      return availability.available
    },
    runRepair: runAutomaticRepair,
    activateProvider: (provider) => runtimeProvider.activate(provider.profileName),
    onOutcome: async (outcome) => {
      // Terminal coordinator outcomes that would otherwise stay inside the
      // returned promise must remain observable in logs, metrics, and the
      // startup surface instead of being swallowed by detached consumers.
      if (outcome?.state === 'builtins-start-failed') {
        await logStore.append(
          '[startup] builtins fallback failed to start; no same-Home fallback remains',
        ).catch(() => {})
        productMetrics.recordRepairAgentFailed({
          detail: 'builtins-start-failed',
          durationMs: performance.now() - applicationStartedAt,
        })
        await showDirectStartupState('system-startup-failed').catch(() => {})
        return
      }
      if (outcome?.state === 'ready-builtins' && outcome.rollbackFailed === true) {
        builtinsRollbackFailed = true
        await logStore.append(
          '[startup] repaired full start rolled back; rollback did not fully converge',
        ).catch(() => {})
      }
    },
    classifyFailure: (error) => classifyDesktopProfileBootstrapFailure(error),
    publishAttempt: async (detail) => {
      const safeProfile = isDesktopProfileName(detail?.profileName) ? detail.profileName : 'unknown'
      const safeEvent = ['started', 'failed', 'ready'].includes(detail?.event) ? detail.event : 'unknown'
      const safePhase = ['full', 'full-repaired', 'builtins'].includes(detail?.phase) ? detail.phase : 'unknown'
      const safeFailureCategory = Object.values(DESKTOP_PROFILE_FAILURE_CATEGORIES).includes(detail?.failureCategory)
        ? detail.failureCategory
        : 'none'
      const safeAttempt = Number.isInteger(detail?.startupAttempt) ? detail.startupAttempt : 0
      const safeDirectAttempt = Number.isInteger(detail?.directAttempt) ? detail.directAttempt : 0
      const safeDuration = Number.isFinite(detail?.durationMs) ? Math.max(0, Math.round(detail.durationMs)) : 0
      latestStartupAttempt = Object.freeze({
        bootId,
        startupAttempt: safeAttempt,
        directAttempt: safeDirectAttempt,
        profileName: safeProfile,
        runtimePid: Number.isInteger(runtimeProvider?.status?.pid) && runtimeProvider.status.pid > 0
          ? runtimeProvider.status.pid
          : undefined,
        phase: safePhase,
        event: safeEvent,
        failureCategory: safeFailureCategory,
        durationMs: safeDuration,
      })
      await logStore.append(
        `[startup-attempt] bootId=${bootId} startupAttempt=${safeAttempt}`
        + ` directAttempt=${safeDirectAttempt} profile=${safeProfile} phase=${safePhase}`
        + ` event=${safeEvent} failureCategory=${safeFailureCategory} durationMs=${safeDuration}`,
      )
    },
    publishState: async (state) => {
      if (state === 'starting-builtins') {
        await showDirectStartupState('retrying-full')
        return
      }
      if (['starting-full', 'retrying-full', 'repairing'].includes(state)) {
        await showDirectStartupState(state)
      }
      if (state === 'rolling-back') await showDirectStartupState('repairing')
      if (state === 'ready-full') {
        // An already recorded health decision can finish on restart without stopping this Runtime.
        await desktopMigrations.commitHealthy()
        if (
          communityHomeMigration !== undefined
          && typeof communityHomeMigrationResult?.transactionId === 'string'
          && communityHomeMigrationResult.state !== 'COMMITTED'
        ) {
          const committed = await communityHomeMigration.commitHealthy(communityHomeMigrationResult.transactionId)
          communityHomeMigrationResult = Object.freeze({
            ...communityHomeMigrationResult,
            state: committed.state,
          })
          await logStore.append('[migration] community-home committed after full Runtime health verification')
        }
        await recordDirectStartupState(state)
        if (!verifyingDataMigration) scheduleLegacyNpmRestore()
        if (communityHomeMigrationResult?.manualRecoveryRequired === true) {
          await notificationService.show({
            category: 'plugin-recovery',
            id: 'plugin-recovery:community-home:v4',
            title: '旧数据需要手动确认',
            body: '检测到旧目录归属不明确。新版已使用独立数据目录启动，旧目录保持只读且未被修改。',
          }).catch(() => {})
        }
      }
      if (state === 'ready-builtins') {
        const restored = await desktopMigrations.rollback()
        const fallbackReason = !restored ? 'settings-recovery-required' : builtinsRollbackFailed ? 'rollback-failed' : builtinsFallbackDetail
        await showDirectStartupState(state, { reason: fallbackReason })
        productMetrics.recordBuiltinsFallbackReady({
          detail: fallbackReason,
          durationMs: performance.now() - applicationStartedAt,
        })
        const latestRepair = await repairIncidentStore.latest().catch(() => undefined)
        await notificationService.show(
          builtinsFallbackNotification(latestRepair?.fingerprint, fallbackReason),
          { force: directStartupFallbackCopy(fallbackReason).notifyInForeground },
        ).catch(() => {})
      }
    },
  })
  const startup = beginDesktopStartup({
    // Keep the preparing document and its live subscriptions through the
    // normal boot. A second navigation would reset the meter and lose events.
    loadShell: () => {
      if (!process.env.DSH_DESKTOP_STARTUP_PREVIEW_STATE && mainWindow && !mainWindow.isDestroyed()
        && isStartupDocument(mainWindow.webContents.getURL())) return
      return loadStartup()
    },
    startRuntime: async () => {
      let result
      const relocationVerification = verifyingDataMigration
      try {
        const builtinsOnly = relocationVerification ? dataMigration.verificationReadiness === 'ready-builtins'
          : blockedPluginArchiveRecovery !== undefined
        if (relocationVerification && !builtinsOnly && blockedPluginArchiveRecovery !== undefined) {
          throw new Error('The relocated Desktop profile requires plugin archive recovery')
        }
        result = await startupCoordinator.start({ builtinsOnly, relocationVerification })
      } finally {
        if (relocationVerification) {
          const provider = result?.provider
          const candidateStatus = provider?.status
          const committed = await dataMigration.finishBoot(result?.state, {
            isReady: () => provider?.dshHome === dshHome && runtimeProvider.active === provider
              && candidateStatus?.state === 'ready' && provider.status === candidateStatus,
          })
          if (committed) {
            verifyingDataMigration = false
            runtimeProvider.publishReady()
            if (result.state === 'ready-full') scheduleLegacyNpmRestore()
          }
        }
      }
      return result
    },
    holdRuntime,
  })
  startupRuntimePromise = startup.runtimePromise
  void startup.runtimePromise?.catch((error) => {
    // A rejected coordinator promise (including a failed builtins fallback)
    // must stay diagnosable instead of vanishing into an anonymous fault page.
    void logStore.append(
      `[startup] coordinator terminated: ${error instanceof Error ? error.message : 'unknown'}`,
    ).catch(() => {})
  })
  await startup.shellPromise
  if (process.env.DSH_DESKTOP_OPEN_EXTENSIONS === '1') await createExtensionWindow()
  if (process.env.DSH_DESKTOP_OPEN_COMMUNITY === '1') await createCommunityWindow()
  if (process.env.DSH_DESKTOP_OPEN_HANDOFF === '1') await createHandoffWindow()
  if (!holdRuntime) {
    await logStore.append(`[startup] shell-ready=${Math.round(performance.now() - applicationStartedAt)}ms`)
  }
  releaseStartupSurface()

  const shutdownLifecycle = createDesktopShutdownLifecycle({
    prepareStop: () => prepareDesktopRuntimeStop({
      quiesceExtensions: () => unregisterExtensionIpc.quiesce(),
      stopGateway: () => lanGateway.stop(),
      quiesceProtocol: () => runtimeProtocolLifecycle.quiesce(),
      quiesceStreams: () => unregisterRuntimeStreamIpc.quiesce(),
    }),
    saveState: saveWindowState,
    stopRuntime: () => runtimeProvider.stop(),
    resumeOperations: async () => {
      runtimeProtocolLifecycle.resume()
      unregisterRuntimeStreamIpc.resume()
      await unregisterExtensionIpc.resume()
      try {
        await lanGateway.start()
      } catch (error) {
        await logStore.append(`[shutdown] lan gateway resume failed: ${String(error?.message ?? error)}`)
      }
    },
    startRuntime: () => runtimeProvider.start(),
    log: (message) => logStore.append(`[shutdown] ${message}`),
    disposeResources: async () => {
      const disposers = [
        () => updateController?.dispose(),
        () => updateController?.off('status', publishUpdateStatus),
        () => {
          productMetrics.recordSessionEnd()
          return productTelemetry.shutdown()
        },
        removeUpdateSurface,
        removeSettingsWindow,
        removeStarPromptSurface,
        removeReleaseGuideSurface,
        removeConversationSkills,
        removeConversationPolish,
        removeEditContextMenu,
        removeMainWindowChrome,
        () => trayLifecycle?.dispose(),
        () => pluginRecovery.dispose(),
        () => qqBotBinding.dispose(),
        () => {
          removeLanGatewayStatusListener()
          return lanGateway.dispose()
        },
      ]
      for (const dispose of disposers) {
        try {
          await dispose()
        } catch (error) {
          await logStore.append(`[shutdown] ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
  })
  let rendererIpcFinalized = false
  const finalizeRendererIpc = () => {
    if (rendererIpcFinalized) return
    unregisterRuntimeStreamIpc.shutdown()
    unregisterMainSurface()
    unregisterIpc()
    rendererIpcFinalized = true
  }

  const closeBypassReason = () => {
    if (quitInProgress || updateShutdownCoordinator.requested) return 'quit-in-progress'
    if (runtimeProvider.status?.state === 'crashed') return 'runtime-crashed'
    return undefined
  }
  closeBehaviorController = createCloseBehaviorController({
    getCloseBehavior,
    canMinimizeToTray: () => trayLifecycle?.ensure() === true,
    hideWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error('main window is unavailable')
      mainWindow.hide()
    },
    promptForClose: async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return 'cancel'
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: '关闭 DeepSeek Harness Desktop',
        message: '要如何处理正在运行的本地环境？',
        detail: '最小化到托盘会保持本地环境和后台任务继续运行。退出会安全停止本地环境。',
        buttons: ['最小化到托盘', '退出', '取消'],
        defaultId: 1,
        cancelId: 2,
        noLink: true,
      })
      if (result.response === 0) return CLOSE_BEHAVIORS.MINIMIZE_TO_TRAY
      if (result.response === 1) return CLOSE_BEHAVIORS.QUIT
      return 'cancel'
    },
    requestQuit: () => {
      closeBehaviorController?.beginExplicitQuit()
      app.quit()
    },
    getBypassReason: closeBypassReason,
    log: (error) => logStore.append(`[close-behavior] ${error.message}`),
  })
  mainWindow.on('minimize', () => closeBehaviorController?.handleWindowMinimize())
  mainWindow.on('close', (event) => {
    const intercepted = closeBehaviorController?.handleWindowClose(event)
    if (!intercepted) {
      preserveDarwinMainWindowOnClose({
        window: mainWindow,
        event,
        explicitQuit: closeBehaviorController?.explicitQuit,
      })
    }
  })

  const writeShutdownReceipt = async (token) => {
    if (!token) return
    try {
      await writeUpdateShutdownReceipt({
        token,
        pid: process.pid,
        runtimeStopped: shutdownLifecycle.runtimeStopped,
        extensionsQuiesced: shutdownLifecycle.operationsQuiesced,
      })
      await logStore.append(`[shutdown] update receipt v2 written for pid=${process.pid}`)
    } catch (error) {
      await logStore.append(`[shutdown] update receipt v2 failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  requestUpdateShutdown = (request = updateShutdownCoordinator.request) => {
    closeBehaviorController?.beginExplicitQuit()
    if (quitInProgress) {
      if (shutdownLifecycle.runtimeStopped) {
        void writeShutdownReceipt(request?.token).finally(() => {
          app.quit()
        })
      }
      return
    }
    setQuitInProgress(true)
    void shutdownLifecycle.shutdown()
      .then(async () => {
        await writeShutdownReceipt(request?.token)
        app.quit()
      })
      .catch((error) => {
        setQuitInProgress(false)
        closeBehaviorController?.cancelExplicitQuit()
        const message = error instanceof Error ? error.message : String(error)
        void logStore.append(`[shutdown] installer request deferred because runtime stop failed: ${message}`).catch(() => {})
      })
  }
  updateShutdownCoordinator.setHandler(requestUpdateShutdown)
  updateShutdownCoordinator.drain()

  const updateAvailability = resolveUpdateAvailability({
    platform: process.platform,
    packaged: app.isPackaged,
    disableRequested: requestsDisableUpdates(process.argv, process.env),
    codesignVerified: process.platform === 'darwin' && app.isPackaged
      ? inspectMacCodeSignature({ execPath: process.execPath, spawnSyncFn: spawnSync })
      : null,
  })
  let autoUpdater
  if (updateAvailability.enabled) {
    try {
      const configuration = app.isPackaged
        ? await loadVerifiedPackagedUpdateConfiguration(join(process.resourcesPath, 'app-update.yml'))
        : undefined
      autoUpdater = await loadElectronAutoUpdater(app, {
        configuration,
        updateProxy: networkPlan.update,
        log: (line) => logStore.append(`[updater] ${line}`),
      })
      rendererPrivacy.attach(autoUpdater.netSession)
    } catch (error) {
      autoUpdater = undefined
      void logStore.append(`[updater] disabled by identity check: ${error.message}`)
    }
  }
  if (process.env.DSH_DESKTOP_VERIFY_UPDATER === '1' && !autoUpdater) {
    throw new Error('packaged updater verification failed')
  }
  const updateDownloadRouter = autoUpdater ? new UpdateDownloadRouter({
    updater: autoUpdater,
    mirrors: parseUpdateMirrors(process.env.DSH_DESKTOP_UPDATE_MIRRORS),
    getDownloadRoute: () => updatePreferences.downloadRoute,
    probe: (url, _source, signal) => probeUpdateSource(url, {
      fetchFn: updateProbeFetch,
      signal,
    }),
  }) : undefined
  const installPreparation = createDesktopInstallPreparation({
    lifecycle: shutdownLifecycle,
    isQuitRequested: () => appQuitStarted || updateShutdownCoordinator.requested,
    setPreparing: value => {
      setQuitInProgress(value)
      if (value) closeBehaviorController?.beginExplicitQuit()
      else closeBehaviorController?.cancelExplicitQuit()
    },
    recordInstallRequested: async () => {
      if (productTelemetry.enabled && typeof updateController?.status?.version === 'string') {
        await updateAnalyticsReceiptStore.recordInstallRequested({
          sourceVersion: desktopVersion,
          targetVersion: updateController.status.version,
          update: updateController.status.update,
        }).catch((error) => logStore.append(
          `[telemetry] update receipt write failed: ${error instanceof Error ? error.name : 'unknown'}`,
        ))
      }
    },
    finishPreparation: async () => {
      productMetrics.recordSessionEnd()
      await productTelemetry.drain()
    },
    log: message => logStore.append(message),
  })
  updateController = new DesktopUpdateController({
    updater: autoUpdater,
    installDirectory: app.isPackaged && process.platform === 'win32' ? dirname(app.getPath('exe')) : undefined,
    getWindow: () => mainWindow,
    // In development Electron reports its own framework version here. Use the
    // already resolved Desktop manifest version so the update surface and
    // channel policy see the same product version in every environment.
    currentVersion: desktopVersion,
    enabled: Boolean(autoUpdater),
    unavailableReason: updateAvailability.reason === UNSIGNED_MAC_PREVIEW_REASON
      ? UNSIGNED_MAC_PREVIEW_REASON
      : undefined,
    updateChannel: updatePreferences.channel,
    scheduleStore: new DesktopUpdateCheckStore({ path: updateCheckStatePath }),
    isOnline: () => electronNet?.isOnline?.() !== false,
    downloadRouter: updateDownloadRouter,
    log: (line) => logStore.append(line),
    beforeInstall: installPreparation.beforeInstall,
    onInstallFailure: installPreparation.onInstallFailure,
  })
  trayLifecycle = new DesktopTrayLifecycle({
    Tray,
    Menu,
    nativeImage,
    icon: appIcon,
    getWindow: () => mainWindow,
    openExtensions: () => createExtensionWindow(),
    openTaskStatus: () => restoreDesktopWindow(mainWindow),
    checkForUpdates: (options) => updateController.check(options),
    requestQuit: () => {
      closeBehaviorController?.beginExplicitQuit()
      app.quit()
    },
    getTaskStatus: () => {
      const state = runtimeProvider.status?.state
      if (state === 'ready') return { label: '本地环境运行中 / Local runtime ready' }
      if (state === 'starting' || state === 'restarting') return { label: '本地环境启动中 / Local runtime starting' }
      if (state === 'crashed') return { label: '本地环境需要恢复 / Local runtime needs recovery' }
      return undefined
    },
    productName: metadata.productName,
    log: (line) => logStore.append(line),
  })
  synchronizeBackgroundMode()
  const publishUpdateStatus = (status) => {
    productMetrics.observeUpdateStatus(status)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:update-status', publicUpdateStatus(status))
    }
    if (status?.phase === 'ready' && typeof status.version === 'string') {
      void notificationService.show({
        category: 'update',
        id: `update:${status.version.toLowerCase().replace(/[^a-z0-9._:-]/gu, '-').slice(0, 80)}:downloaded`,
        title: 'DeepSeek Harness Desktop update ready',
        body: `Version ${status.version} has been downloaded and is ready to install.`,
        deepLink: desktopDeepLink('updates'),
      }).catch(() => {})
    }
  }
  updateController.on('status', publishUpdateStatus)
  const openLogs = () => shell.openPath(logsDirectory)
  const minimizeToTray = () => {
    if (!closeBehaviorController?.minimizeToTray() && mainWindow && !mainWindow.isDestroyed() && !closeBypassReason()) {
      mainWindow.minimize()
    }
  }
  const removeTrayResidencyShortcut = installTrayResidencyShortcut({
    webContents: mainWindow.webContents,
    minimizeToTray,
    onActionError: error => logStore.append(`[tray-shortcut] ${error instanceof Error ? error.message : String(error)}`),
  })
  mainWindow.once('closed', removeTrayResidencyShortcut)
  refreshApplicationMenu = installApplicationMenu({
    Menu,
    app,
    platform: process.platform,
    shell,
    controller: runtimeProvider,
    openExtensions: () => createExtensionWindow(),
    openConversationImport: () => createHandoffWindow(),
    openTerminal: () => toggleDesktopTerminal(),
    openCommunity: () => createCommunityWindow(),
    openFeedback: () => {
      productMetrics.recordSurface('help')
      return shell.openExternal(GITHUB_FEEDBACK_URL)
    },
    openProject: () => {
      productMetrics.recordSurface('help')
      return shell.openExternal(GITHUB_PROJECT_URL)
    },
    openReleaseGuide: () => openReleaseGuideSurface(),
    openPrivacy: () => {
      productMetrics.recordSurface('help')
      return shell.openExternal(PRIVACY_POLICY_URL)
    },
    openLogs,
    exportDiagnostics,
    checkForUpdates: (options) => {
      productMetrics.recordSurface('updates')
      return updateController.check(options)
    },
    getCloseBehavior,
    setCloseBehavior,
    minimizeToTray,
    onActionError: (error) => logStore.append(`[menu] ${error instanceof Error ? error.message : String(error)}`),
  })
  updateController.start()

  app.on('before-quit', (event) => {
    const wasQuitting = appQuitStarted
    appQuitStarted = true
    closeBehaviorController?.beginExplicitQuit()
    if (terminalQuitReady) return
    event.preventDefault()
    if (wasQuitting) return
    setQuitInProgress(true)
    void completeDesktopQuit({
      saveState: () => Promise.resolve(saveWindowState()).catch((error) => logStore.append(
        `[shutdown] ${error instanceof Error ? error.message : String(error)}`,
      )),
      shutdown: () => shutdownLifecycle.shutdown(),
      prepareDestroy: () => saveWindowState.close(),
      destroyWindows: () => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.destroy()
        }
      },
      finalize: async () => {
        terminalExtensionIpcFinalization ??= Promise.resolve().then(() => unregisterExtensionIpc())
        await terminalExtensionIpcFinalization
        if (!await logStore.close()) console.error('[shutdown] diagnostic writes settled with a write error')
        terminalBuffersDrained = true
      },
      afterDestroy: finalizeRendererIpc,
      quit: () => {
        terminalQuitReady = true
        app.quit()
      },
    })
      .catch((error) => {
        appQuitStarted = false
        const message = sanitizeLogLine(error instanceof Error ? error.message : String(error))
        if (terminalBuffersDrained && BrowserWindow.getAllWindows().every(window => window.isDestroyed())) {
          console.error(`[shutdown] final renderer cleanup failed after drained I/O: ${message}`)
          app.exit(1)
          return
        }
        if (!shutdownLifecycle.resourcesDisposed) {
          saveWindowState.resume()
          logStore.resume()
          setQuitInProgress(false)
          closeBehaviorController?.cancelExplicitQuit()
          void logStore.append(`[shutdown] quit deferred before resource disposal: ${message}`).catch(() => {})
        } else {
          // Keep the visible window and the explicit quit intent. A timed-out
          // drain is still owned, not cancelled; another quit can retry it.
          console.error(`[shutdown] quit pending after resource disposal: ${message}`)
        }
      })
  })
  app.on('will-quit', () => {
    rendererPrivacy.close()
    networkPrivacyPolicy.close()
    closeBehaviorController?.beginExplicitQuit()
  })
  app.on('quit', finalizeRendererIpc)
  app.on('activate', () => {
    restoreDarwinMainWindowOnActivate({ window: mainWindow })
  })
  app.on('window-all-closed', () => {
    if (shouldQuitWhenAllWindowsClosed()) app.quit()
  })
}
