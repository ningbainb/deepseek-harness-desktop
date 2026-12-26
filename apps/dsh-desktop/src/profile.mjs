import { createFileChangeReceipt, runOrderedFileTransaction, writeFileAtomic } from './atomic-write-adapter.mjs'
import { readFileIfPresent, readJsonIfPresent } from './read-file-if-present.mjs'
import { lstatIfPresent, pathExists, RestoreProfileConflict, runProfileManifestPublication } from './profile-files.mjs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMap, parse } from 'yaml'

import { ControlCenterStore, createDefaultControlCenterConfiguration } from './control-center.mjs'
import { createProfileDirectoryPreparer } from './profile-directory-preparation.mjs'
import { MANAGED_DESKTOP_PROFILE_NAMES, desktopProfileDirectory, isDesktopProfileName } from './desktop-profile-identity.mjs'
import { SKIN_CENTER_ACTIVE_FILENAME } from './desktop-profile-patch-contract.mjs'
import { updateDesktopPatchFiles } from './profile-patch-commit.mjs'
import {
  LEGACY_MINIMAL_DEFAULTS,
  MINIMAL_PET_OVERRIDES,
  nextDesktopDefaults,
  retireLegacyMinimalStatsDefault,
  usesMinimalDesktopDefaults,
} from './profile-defaults.mjs'
import { LEGACY_NBFAST_PACKAGES, migrateDesktopPackagePatches, NBFAST_PACKAGE } from './profile-nbfast-migration.mjs'
import { canonicalDesktopPackage, canonicalPackageEntries, desktopPackageAliases } from './desktop-package-identity.mjs'
import { mergeQqBotPatch, readQqBotPatchEnabled } from './extensions/qqbot-profile-patch.mjs'
import { joinPatchFragments, managedPatchBounds, parseManagedPatch, reconcileManagedPatch, renderManagedPatch, somePatchAliasBinding } from './managed-profile-patch.mjs'
import { collectLegacyMarketSkinRows, isRetiredLegacySkinPackage, legacySkinSelection, patchMayTouchIds, stripLegacySkinLoaderRows } from './profile-legacy-skin-loaders.mjs'
import { MARKET_SKIN_STATE_START, overlapsMarketSkinSection, readMarketSkinState, reconcileMarketSkinState } from './desktop-market-skin-state.mjs'

export { MARKET_SKIN_STATE_START as DESKTOP_SKIN_STATE_START, MARKET_SKIN_STATE_END as DESKTOP_SKIN_STATE_END } from './desktop-market-skin-state.mjs'

import {
  AGENT_TEAM_RUNTIME_PACKAGES,
  AGGREGATED_BUNDLES,
  BUILTIN_BUNDLES,
  BUILTIN_SKIN_IDS,
  DEPENDENCY_ONLY_BUNDLES,
} from './profile-bundle-catalog.mjs'

export { AGENT_TEAM_RUNTIME_PACKAGES, AGGREGATED_BUNDLES, BUILTIN_BUNDLES, BUILTIN_SKIN_IDS, DEPENDENCY_ONLY_BUNDLES }

const DESKTOP_DEPENDENCIES = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies
// DSH 0.4 retired these plugins. Preserve existing preset references and
// historical workflow cards without pulling a second kernel into Desktop.
const WORKFLOW_ALIASES = new Map(Object.entries(DESKTOP_DEPENDENCIES)
  .filter(([key, value]) => key.startsWith('dsh-legacy-') && value.startsWith('npm:@deepseek-ai/dsh-'))
  .map(([key, value]) => [value.slice(4, value.lastIndexOf('@')), key]))
const IN_PROCESS_SUBAGENT_PACKAGE = Object.hasOwn(DESKTOP_DEPENDENCIES, '@deepseek-ai/dsh-subagent-spawn-in-process')
  ? '@deepseek-ai/dsh-subagent-spawn-in-process'
  : '@deepseek-ai/dsh-subagent-in-process-driver'

export const AGENT_TEAM_PROFILE_BUNDLE = '@deepseek-ai/dsh-experimental-agent-team-profile'
export const AGENT_TEAM_VERSION = DESKTOP_DEPENDENCIES['@deepseek-ai/dsh']

export const DESKTOP_REPAIR_BUNDLE = '@ningbainb/dsh-desktop-repair'

export const CONTROL_CENTER_RUNTIME_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-browser-use',
  '@deepseek-ai/dsh-computer-use',
  '@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp',
  '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp',
  '@deepseek-ai/dsh-experimental-browser-use-runtime',
  '@deepseek-ai/dsh-experimental-browser-use-stagehand-native',
  '@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp',
  '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
].toSorted())

// Skin Center v1 exposed every shipped theme as a separate Cordis package.
// Version 2 ships all of them as static directories in the one Skin Center
// package, so these names exist only to retire/migrate old Desktop profiles.
export const LEGACY_SKIN_PACKAGES = Object.freeze([
  '@linxin666/dsh-client-ui-skin-blue-fantasy',
  '@linxin666/dsh-client-ui-skin-dragon-heir',
  '@linxin666/dsh-client-ui-skin-harbor',
  '@linxin666/dsh-client-ui-skin-miku',
  '@linxin666/dsh-client-ui-skin-minecraft',
  '@linxin666/dsh-client-ui-skin-qq98',
  '@linxin666/dsh-client-ui-skin-ths',
  '@linxin666/dsh-client-ui-skin-trading',
  '@linxin666/dsh-client-ui-skin-whale-song',
  '@linxin666/dsh-client-ui-skin-xp',
].toSorted())

// These packages were linked directly by older desktop releases. They are
// either supplied by the aggregate now or replaced by Desktop-native features.
// Leaving them in dependencies lets DSH's bundle reconciler load them a second
// time or retain an obsolete runtime-owned surface.
export const RETIRED_MANAGED_PACKAGES = Object.freeze([
  ...LEGACY_NBFAST_PACKAGES,
  '@linxin666/dsh-client-ui-skin-qq2006',
  '@linxin666/dsh-web-ui-compat',
  '@vectorize-io/hindsight-coding-agents',
  ...LEGACY_SKIN_PACKAGES,
  'dsh-plugin-hub',
  'dshmarket',
].toSorted())

// DSH 0.1.5's @deepseek-ai/dsh-base owns the native llm-pi-ai adapter, including
// openai-codex. These older add-ons declared the same provider and now make the
// Cordis tree fail before readiness. Retire only their profile rows/managed
// links; user package bytes outside Desktop's link ledger remain untouched.
export const CODEX_PROVIDER_CONFLICTS = Object.freeze([
  'dsh-codex',
  'dsh-codex-auth',
  'dsh-codex-connect',
].toSorted())

export const WEB_UI_SETTINGS_NAMESPACES = Object.freeze([
  'llm-pi-ai',
  'live-stats',
  'memory',
  'ui-model-preferences',
  'pet',
  'personal-prompt',
  'remote-web-ui',
  'ui-skin-center',
  'ui-task-board',
  'ui-value-mode',
].toSorted())

export const BUILTIN_RUNTIME_PACKAGES = Object.freeze([
  'dsh-context',
  'dsh-context-memory',
  'dsh-prompt-customizer',
  '@local/dsh-prompt-pilot',
  'dsh-dafeiyu-pet',
  'dsh-builtin-browser',
  '@ningbainb/dsh-release-plugin-adapter',
  'dsh-agent-plugins-market',
  '@ningbainb/dsh-desktop-client-hmr',
  ...AGENT_TEAM_RUNTIME_PACKAGES,
  ...AGGREGATED_BUNDLES,
  ...DEPENDENCY_ONLY_BUNDLES,
  ...CONTROL_CENTER_RUNTIME_PACKAGES,
  '@ningbainb/dsh-desktop-pipe-webserver',
  '@linxin666/dsh-client-ui-model-capabilities',
  '@linxin666/dsh-usage',
  '@linxin666/dsh-session-archive',
  '@ningbainb/dsh-desktop-compat',
  '@ningbainb/dsh-desktop-client',
  '@linxin666/dsh-client-ui-skill-explorer',
  '@ningbainb/dsh-value-mode',
  '@linxin666/dsh-web-all',
  '@tencent-connect/dsh-qqbot',
  'dsh-better-sidebar',
  'reasoning-slider',
].toSorted())

export const DESKTOP_SUPPORT_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-deepseek-account',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-agent-default-model',
  '@deepseek-ai/dsh-client-ui-directory-picker-browse',
  '@deepseek-ai/dsh-host-directory-picker-browse',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-workspace',
].toSorted())

function isRetiredManagedPackage(packageName) {
  return RETIRED_MANAGED_PACKAGES.includes(packageName)
    || CODEX_PROVIDER_CONFLICTS.includes(packageName)
    || isRetiredLegacySkinPackage(packageName)
}

// Compatibility dependencies for supported community plugins whose published
// manifests omit a package that they import at runtime. Link these directly
// into the isolated desktop profile so pnpm's strict resolution can find them.
export const DESKTOP_PLUGIN_COMPAT_PACKAGES = Object.freeze([
  'schemastery',
].toSorted())

// Desktop carries a newer compatibility bridge than the released aggregate.
// It also restores Live Stats, which the published aggregate does not declare.
// Resolve these direct application dependencies before consulting the pinned
// aggregate's dependency tree so fresh and packaged profiles use them.
export const DESKTOP_RUNTIME_OVERRIDE_PACKAGES = Object.freeze([
  '@ningbainb/dsh-client-ui-web-ui-settings',
  '@linxin666/dsh-liangshen',
  '@ningbainb/dsh-live-stats',
  '@ningbainb/dsh-remote-web-ui',
  '@linxin666/dsh-skins',
  '@ningbainb/dsh-web-ui-all',
].toSorted())

// Reviewed public releases override the older aggregate carrier. Keep these
// direct so development and packaged profiles resolve the same patched builds.
export const DESKTOP_PUBLISHED_OVERRIDE_PACKAGES = Object.freeze([
  '@linxin666/dsh-chat-recovery',
  '@linxin666/dsh-pet',
  '@linxin666/dsh-client-ui-skin-center',
  '@linxin666/dsh-client-ui-model-capabilities',
  '@linxin666/dsh-client-ui-plugin-manager',
  '@linxin666/dsh-client-ui-skill-explorer',
  '@linxin666/dsh-desktop-launcher',
].toSorted())

// These bundles deliberately resolve through the workspace overrides in
// pnpm-workspace.yaml. They carry Desktop-owned workspace-open, Worktree,
// and Evidence fixes, so their package version is not used as evidence of the
// aggregate release.
export const DESKTOP_AGGREGATE_WORKSPACE_OVERRIDE_PACKAGES = Object.freeze([
  '@ningbainb/dsh-client-ui-aionui-panel',
  '@ningbainb/dsh-client-ui-git-graph',
  '@ningbainb/dsh-client-ui-model-preferences',
  '@ningbainb/dsh-client-ui-task-board',
  '@ningbainb/dsh-tool-describe-image',
  '@ningbainb/dsh-chat-artifacts',
  '@ningbainb/dsh-council',
  '@ningbainb/dsh-utility-kit',
  '@ningbainb/dsh-checkpoints',
  '@ningbainb/dsh-memory',
  '@ningbainb/dsh-local-search',
  '@ningbainb/dsh-data-location',
  '@ningbainb/dsh-agent-inbox',
  '@ningbainb/dsh-llm-antigravity',
  '@ningbainb/dsh-personal-prompt',
  '@ningbainb/dsh-ssh',
  '@ningbainb/dsh-user-scope',
  '@ningbainb/dsh-win-control',
  '@ningbainb/dsh-privacy-shield',
  NBFAST_PACKAGE,
  '@ningbainb/dsh-doc-ingest',
  '@ningbainb/dsh-im-hub',
].toSorted())

// Desktop 2.1 first claimed this package as a managed compatibility link, but
// a 2.0 profile can already contain pnpm's ordinary materialized copy. Adopt
// only the exact release known to have been left by that upgrade path.
export const MANAGED_RUNTIME_PACKAGES = Object.freeze([
  ...WORKFLOW_ALIASES.keys(),
  ...BUILTIN_RUNTIME_PACKAGES,
  ...DESKTOP_SUPPORT_PACKAGES,
  ...DESKTOP_PLUGIN_COMPAT_PACKAGES,
  '@deepseek-ai/dsh-mcp-client',
  DESKTOP_REPAIR_BUNDLE,
].toSorted())

// DSH 0.1.6 exposes these runtime modules as peers. Keep them explicit so the
// packaged host is hermetic instead of resolving through a developer machine.
export const DSH_BOOT_RUNTIME_PACKAGES = Object.freeze([
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-error',
  '@deepseek-ai/cordis-plugin-group',
  '@deepseek-ai/cordis-plugin-hmr',
  '@deepseek-ai/cordis-plugin-include',
  '@deepseek-ai/cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-timer',
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-anonymous-user-id',
  '@deepseek-ai/dsh-api-gateway',
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-settings-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-attachment',
  '@deepseek-ai/dsh-atomic-write',
  '@deepseek-ai/dsh-authorization',
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-bash-local',
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-modules',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-cmdline',
  '@deepseek-ai/dsh-compaction',
  '@deepseek-ai/dsh-fs',
  '@deepseek-ai/dsh-hook-protocol',
  '@deepseek-ai/dsh-http-proxy',
  '@deepseek-ai/dsh-jobs',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-output-retention',
  '@deepseek-ai/dsh-ptc-runtime',
  '@deepseek-ai/dsh-ptc-runtime-node',
  '@deepseek-ai/dsh-sandbox',
  '@deepseek-ai/dsh-sandbox-policy',
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-sdk-protocol',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/dsh-session-query',
  '@deepseek-ai/dsh-session-telemetry',
  '@deepseek-ai/dsh-session-title-llm',
  '@deepseek-ai/dsh-shell',
  '@deepseek-ai/dsh-spill',
  '@deepseek-ai/dsh-settings',
  IN_PROCESS_SUBAGENT_PACKAGE,
  '@deepseek-ai/dsh-subprocess',
  '@deepseek-ai/dsh-timeout',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/dsh-typert-registry',
  '@deepseek-ai/dsh-user-approval',
  '@deepseek-ai/dsh-util-time',
  '@deepseek-ai/dsh-util-workspace-path',
  '@deepseek-ai/dsh-tool-registry-native',
  '@deepseek-ai/dsh-tool-registry-ptc',
  ...WORKFLOW_ALIASES.keys(),
  '@deepseek-ai/dsh-web',
  '@deepseek-ai/dsh-web-app',
].toSorted())

const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const ROOT_CONFIG = '[]\n'
export const DESKTOP_PROFILE_BOOTSTRAP_ERROR = 'desktop-profile-bootstrap-invalid'
export const DESKTOP_PROFILE_FAILURE_CATEGORIES = Object.freeze({
  PROFILE_REPAIRABLE: 'PROFILE_REPAIRABLE',
  INSTALLATION_FAILURE: 'INSTALLATION_FAILURE',
  PERMISSION_FAILURE: 'PERMISSION_FAILURE',
  UNKNOWN_FATAL: 'UNKNOWN_FATAL',
})
const INSTALLATION_FAILURE_CODES = new Set([
  'DSH_DESKTOP_INSTALLATION_INCOMPLETE',
  'MANAGED_GIT_INSTALL_INVALID',
  'MANAGED_GIT_INSTALL_UNAVAILABLE',
  'runtime-file-integrity-not-in-matrix',
  'runtime-lockfile-not-in-matrix',
  'runtime-matrix-unavailable',
  'runtime-patch-evidence-not-in-matrix',
])
export const DESKTOP_PATCH_START = '# --- dsh-desktop managed (auto-generated; do not edit) ---'
export const DESKTOP_PATCH_END = '# --- end dsh-desktop managed ---'
export const SKIN_PATCH_START = '# --- dsh-skin managed (auto-generated; do not edit) ---'
export const SKIN_PATCH_END = '# --- end dsh-skin managed ---'
const LEGACY_DESKTOP_PATCH_CONFIG = `- id: directory-picker
  name: '@deepseek-ai/dsh-host-directory-picker-auto'
  disabled: true
- insert:
    - id: directory-picker-desktop-host
      name: '@deepseek-ai/dsh-host-directory-picker-browse'
    - id: directory-picker-desktop-client
      name: '@deepseek-ai/dsh-client-ui-directory-picker-browse'
`
function yamlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

export function renderControlCenterPatch(configuration = createDefaultControlCenterConfiguration()) {
  const browser = configuration.browser ?? {}
  const computer = configuration.computer ?? {}
  const browserPackage = {
    playwright: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp',
    'chrome-devtools': '@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp',
    stagehand: '@deepseek-ai/dsh-experimental-browser-use-stagehand-native',
  }[browser.provider] ?? '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'
  const computerPackage = computer.provider === 'cua-mcp'
    ? '@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp'
    : '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'
  const browserConfig = browserPackage.endsWith('stagehand-native')
    ? `\n      config:\n        mode: launch\n        headless: false${browser.executablePath ? `\n        executablePath: ${yamlString(browser.executablePath)}` : ''}\n        model:\n          modelName: ${yamlString(configuration.stagehand?.modelName ?? '')}\n          apiKey: !!js process.env.DSH_STAGEHAND_MODEL_API_KEY`
    : `\n      config:\n        mode: launch\n        headless: false${browser.executablePath ? `\n        executablePath: ${yamlString(browser.executablePath)}` : ''}`
  const computerConfig = computerPackage.endsWith('cua-driver-mcp')
    ? `\n      config:\n        command: ${yamlString(computer.command ?? '')}\n        args: [mcp]`
    : ''
  return `- insert:\n    - id: desktop-browser-use\n      name: '@deepseek-ai/dsh-browser-use'\n    - id: desktop-browser-provider\n      name: '${browserPackage}'\n      disabled: ${browser.enabled === true ? 'false' : 'true'}${browserConfig}\n    - id: desktop-computer-use\n      name: '@deepseek-ai/dsh-computer-use'\n    - id: desktop-computer-provider\n      name: '${computerPackage}'\n      disabled: ${computer.enabled === true ? 'false' : 'true'}${computerConfig}\n`
}

// Apply the suite at the historical Desktop layer so existing user overrides keep their precedence.
const COMMUNITY_SUITE_PATCH = readFileSync(createRequire(import.meta.url).resolve('@ningbainb/ningbainbdsh/desktop.patch.yml'), 'utf8').trimEnd()

function desktopPatchConfig(controlCenterConfiguration = createDefaultControlCenterConfiguration(), { marketDefaultEnabled = false, agentTeamEnabled = false, optionalPlugins = {}, minimalDefaults = false, contextDefaults = false } = {}) {
  return `${DESKTOP_PATCH_START}
${LEGACY_DESKTOP_PATCH_CONFIG.trimEnd()}
- id: dsh-agent-plugins-market
  name: dsh-agent-plugins-market
  disabled: ${!marketDefaultEnabled}
  config:
    feedbackEnabled: false
    translationEnabled: false
    autoUpdateSources: false
    scanProjectLayouts: false
- id: web-ui-settings
  disabled: true
- id: web-ui-task-board
  disabled: true
- id: web-ui-git-graph
  disabled: true
- id: web-ui-pet
  disabled: true
- id: web-ui-ssh
  disabled: true
- id: web-ui-remote-web-ui
  config:
    plugin: '@ningbainb/dsh-remote-web-ui'
    embeddedUpdateRoutes: false
${COMMUNITY_SUITE_PATCH}
- id: web-ui-model-capabilities
  disabled: true
- id: web-ui-usage
  disabled: true
- id: web-ui-session-archive
  disabled: true
# Preserve 4.1's SSH Host and six-tab client through its direct bundle. The
# upstream five-tab SSH client has a different interaction and storage shape.
# Image-tool and Liangshen use their alpha-compatible upstream clients.
- id: web-ui-describe-image
  disabled: false
- id: web-ui-liangshen
  disabled: false
- id: web-startup
  name: '@ningbainb/dsh-remote-web-ui/startup'
- id: ui-plugin-manager
  name: '@deepseek-ai/dsh-client-ui-plugin-manager'
- insert:
    - id: authorization
      name: '@deepseek-ai/dsh-authorization'
- id: llm-pi-ai
  config:
    providers:
      openai-codex: {}
- id: llm-deepseek
  config:
    retryPolicy:
      mode: normal
      maxRetries: 4
      retryableCodes:
        - EMPTY_RESPONSE
        - RATE_LIMIT
        - SERVER
        - TIMEOUT
        - TRANSPORT
        - STREAM_CLOSED
      backoff:
        initialDelayMs: 750
        maxDelayMs: 15000
        jitterRatio: 0.15
- id: agent-team
  config:
    maxTasks: 256
    defaultEnabled: ${agentTeamEnabled}
- id: dsh-context-memory
  disabled: ${optionalPlugins['dsh-context-memory'] !== true}
- id: prompt-customizer
  disabled: ${optionalPlugins['dsh-prompt-customizer'] !== true}
${contextDefaults ? '- id: dsh-context\n  config:\n    defaultPlacement: sidebar\n' : ''}
${renderControlCenterPatch(controlCenterConfiguration).trimEnd()}
${DESKTOP_PATCH_END}
`
}

export const DESKTOP_PATCH_CONFIG = desktopPatchConfig()
// Keep the Desktop profile aligned with the official DSH profile template.
// The isolated linker creates a deep Windows reparse-point graph which can
// become undeletable after an interrupted upgrade; one bad link then blocks
// DSH's whole profile repair. Compatibility and protected-package admission
// still run in Desktop staging before this profile is activated.
const WORKSPACE_CONFIG = `packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n`

/** Identify patch files that carry no loader entries, including legacy `{}` placeholders. */
export function isSemanticallyEmptyPatch(source) {
  return readPatchEmptiness(source)
}

function readPatchEmptiness(source, strictLabel) {
  if (typeof source !== 'string') return false
  let parsed
  try {
    parsed = parse(source)
  } catch (error) {
    if (strictLabel) throw profileBootstrapError(`desktop profile ${strictLabel} is invalid`, error)
    return false
  }
  if (parsed === null || parsed === undefined) return true
  if (Array.isArray(parsed)) return parsed.length === 0
  return typeof parsed === 'object'
    && Object.getPrototypeOf(parsed) === Object.prototype
    && Object.keys(parsed).length === 0
}

export function packagePathSegments(packageName) {
  if (typeof packageName !== 'string' || !PACKAGE_NAME_PATTERN.test(packageName)) {
    throw new TypeError(`invalid package name: ${JSON.stringify(packageName)}`)
  }
  return packageName.split('/')
}

export function materializeFilesystemPath(path) {
  return path.replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
}

export function isAgentTeamProfileEnabled(manifest) {
  if (typeof manifest?.dsh?.profile?.desktopAgentTeamEnabled === 'boolean') {
    return manifest.dsh.profile.desktopAgentTeamEnabled
  }
  return Array.isArray(manifest?.dsh?.profile?.bundles)
    && manifest.dsh.profile.bundles.includes(AGENT_TEAM_PROFILE_BUNDLE)
}

/** Map the settings persisted in dsh.profile to managed patch options. */
export function desktopProfilePatchOptions(profile, previousProfile = profile) {
  return {
    minimalDefaults: usesMinimalDesktopDefaults(profile.desktopDefaults),
    migrateMinimalV1: previousProfile?.desktopDefaults === LEGACY_MINIMAL_DEFAULTS,
    contextDefaults: profile.desktopContextDefaults === 'sidebar',
    agentTeamEnabled: profile.desktopAgentTeamEnabled,
    optionalPlugins: profile.desktopOptionalPlugins,
  }
}

export function createDesktopProfileManifest(existing = {}, { isNewInstallation = Object.keys(existing).length === 0 } = {}) {
  const existingDsh = existing.dsh !== null && typeof existing.dsh === 'object' && !Array.isArray(existing.dsh)
    ? existing.dsh
    : {}
  const existingProfile = existingDsh.profile !== null
    && typeof existingDsh.profile === 'object'
    && !Array.isArray(existingDsh.profile)
    ? existingDsh.profile
    : {}
  const existingBundles = Array.isArray(existingProfile.bundles) ? existingProfile.bundles.map(canonicalDesktopPackage) : []
  const agentTeamEnabled = isAgentTeamProfileEnabled(existing)
  const retainedOptionalPlugins = existingProfile.desktopOptionalPlugins !== null && typeof existingProfile.desktopOptionalPlugins === 'object'
    && !Array.isArray(existingProfile.desktopOptionalPlugins) ? existingProfile.desktopOptionalPlugins : {}
  const optionalPlugins = { ...Object.fromEntries(canonicalPackageEntries(retainedOptionalPlugins)), ...Object.fromEntries(['dsh-context-memory', 'dsh-prompt-customizer'].map(name => [
    name, typeof existingProfile.desktopOptionalPlugins?.[name] === 'boolean'
      ? existingProfile.desktopOptionalPlugins[name]
      : Array.isArray(existingBundles) && existingBundles.includes(name),
  ])) }
  const existingDependencies = existing.dependencies ?? {}
  const managedBundles = new Set([
    ...BUILTIN_BUNDLES,
    ...DEPENDENCY_ONLY_BUNDLES,
    ...AGGREGATED_BUNDLES,
    DESKTOP_REPAIR_BUNDLE,
    AGENT_TEAM_PROFILE_BUNDLE,
  ])
  const seenBundles = new Set(BUILTIN_BUNDLES)
  const communityBundles = []
  for (const name of Array.isArray(existingBundles) ? existingBundles : []) {
    if (managedBundles.has(name) || isRetiredManagedPackage(name) || seenBundles.has(name)) continue
    seenBundles.add(name)
    communityBundles.push(name)
  }
  const dependencies = Object.fromEntries(
    canonicalPackageEntries(existingDependencies)
      .filter(([name]) =>
        !isRetiredManagedPackage(name)),
  )

  return {
    ...existing,
    name: 'dsh-profile-desktop',
    private: true,
    dependencies,
    dsh: {
      ...existingDsh,
      profile: {
        ...existingProfile,
        desktopAgentTeamEnabled: agentTeamEnabled,
        desktopOptionalPlugins: optionalPlugins,
        desktopDefaults: nextDesktopDefaults(existingProfile.desktopDefaults, isNewInstallation),
        desktopContextDefaults: existingProfile.desktopContextDefaults
          ?? (Object.hasOwn(existingDependencies, 'dsh-context') || (Array.isArray(existingBundles) && existingBundles.includes('dsh-context')) ? 'preserve' : 'sidebar'),
        bundles: [
          ...BUILTIN_BUNDLES,
          ...communityBundles,
        ],
      },
    },
  }
}

async function retireMissingPackagedLinks(existing, profileDir, activePackageRoots) {
  const dependencies = existing?.dependencies ?? {}
  const retired = []
  for (const [name, spec] of Object.entries(dependencies)) {
    if (activePackageRoots.has(canonicalDesktopPackage(name)) || typeof spec !== 'string' || !spec.startsWith('link:')) continue
    const source = spec.slice(5).replaceAll('\\', '/')
    if (!source.toLowerCase().endsWith(`/resources/app.asar.unpacked/node_modules/${name.toLowerCase()}`)) continue
    try {
      await readFile(join(source, 'package.json'), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      retired.push(name)
    }
  }
  if (retired.length === 0) return existing

  // Keep the exact previous manifest so a package can be restored later.
  await writeFile(
    join(profileDir, `package.json.dsh-desktop-retired-${randomUUID()}.bak`),
    `${JSON.stringify(existing, null, 2)}\n`,
    { flag: 'wx' },
  )
  const retiredSet = new Set(retired)
  const nextDependencies = Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => !retiredSet.has(name)),
  )
  const currentBundles = existing?.dsh?.profile?.bundles
  return {
    ...existing,
    dependencies: nextDependencies,
    dsh: {
      ...existing.dsh,
      profile: {
        ...existing.dsh?.profile,
        ...(Array.isArray(currentBundles)
          // RC2 app-boot migrates an explicitly selected RC1 CUA bundle to
          // ui-cua.enabled. Retire its broken link, not the selection that
          // the SDK needs. A dependency alone must never enable the feature.
          ? { bundles: currentBundles.filter(name => name === '@deepseek-ai/dsh-cua-bundle' || !retiredSet.has(name)) }
          : {}),
      },
    },
  }
}

export async function readAgentTeamProfileEnabled({ profileDir } = {}) {
  if (typeof profileDir !== 'string' || profileDir.length === 0) {
    throw new TypeError('profileDir must be a non-empty path')
  }
  const manifest = await readJsonIfPresent(join(profileDir, 'package.json'))
  return isAgentTeamProfileEnabled(manifest)
}

function withAgentTeamChoice(profile, enabled, revision) {
  const next = { ...profile, desktopAgentTeamEnabled: enabled }
  if (typeof revision === 'string') next.desktopAgentTeamRevision = revision
  else delete next.desktopAgentTeamRevision
  return next
}

const reportAgentTeamLockCleanup = () => process.emitWarning(
  'Agent Team profile lock cleanup failed.', { code: 'DSH_PROFILE_LOCK_CLEANUP' },
)

function publishAgentTeamChoice({ profileDir, enabled, revision, confirmCurrent = false }) {
  if (typeof profileDir !== 'string' || profileDir.length === 0) {
    throw new TypeError('profileDir must be a non-empty path')
  }
  if (typeof enabled !== 'boolean') throw new TypeError('Agent Team enabled state must be a boolean')
  return runProfileManifestPublication(profileDir, async manifestPath => {
    const existing = await readJsonIfPresent(manifestPath) ?? createDesktopProfileManifest()
    if (typeof existing !== 'object' || Array.isArray(existing)) {
      throw new TypeError('desktop profile manifest must be an object')
    }
    const dsh = existing.dsh !== null && typeof existing.dsh === 'object' && !Array.isArray(existing.dsh)
      ? existing.dsh
      : {}
    const profile = dsh.profile !== null && typeof dsh.profile === 'object' && !Array.isArray(dsh.profile)
      ? dsh.profile
      : {}
    const previousEnabled = isAgentTeamProfileEnabled(existing)
    const previousRevision = profile.desktopAgentTeamRevision
    if (confirmCurrent && previousEnabled !== enabled) return undefined
    if (confirmCurrent && typeof previousRevision !== 'string') return { changed: false, previousEnabled, previousRevision }
    const currentBundles = Array.isArray(profile.bundles) ? profile.bundles : []
    const bundles = currentBundles.filter(name => name !== AGENT_TEAM_PROFILE_BUNDLE)
    const next = {
      ...existing,
      dsh: { ...dsh, profile: withAgentTeamChoice({ ...profile, bundles }, enabled, revision) },
    }
    const changed = await writeIfChanged(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
    return { changed, previousEnabled, previousRevision }
  }, reportAgentTeamLockCleanup)
}

export async function setAgentTeamProfileEnabled({ profileDir, enabled } = {}) {
  // A direct selection supersedes any pending restart receipt, even for the same value.
  const { changed } = await publishAgentTeamChoice({ profileDir, enabled })
  return Object.freeze({ enabled, changed })
}

export async function confirmAgentTeamProfileChoice({ profileDir, enabled } = {}) {
  return Boolean(await publishAgentTeamChoice({ profileDir, enabled, confirmCurrent: true }))
}

export async function beginAgentTeamProfileChange({ profileDir, enabled } = {}) {
  const revision = randomUUID()
  const { previousEnabled, previousRevision } = await publishAgentTeamChoice({ profileDir, enabled, revision })
  return createFileChangeReceipt(() => runProfileManifestPublication(profileDir, async manifestPath => {
    const existing = await readJsonIfPresent(manifestPath)
    const profile = existing?.dsh?.profile
    if (profile?.desktopAgentTeamRevision !== revision || profile.desktopAgentTeamEnabled !== enabled) return false
    const next = {
      ...existing,
      dsh: { ...existing.dsh, profile: withAgentTeamChoice(profile, previousEnabled, previousRevision) },
    }
    return writeIfChanged(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
  }, reportAgentTeamLockCleanup))
}

function errorChain(error) {
  const chain = []
  const seen = new Set()
  let current = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    chain.push(current)
    current = current.cause
  }
  return chain
}

export function isDesktopProfileWriteConflict(error) {
  return errorChain(error).some(entry => entry instanceof RestoreProfileConflict || entry?.code === 'FILE_LOCK_TIMEOUT')
}

/** Classify only bounded startup facts; no error messages or paths are returned. */
export function classifyDesktopProfileBootstrapFailure(error) {
  const chain = errorChain(error)
  if (chain.some((entry) => ['EACCES', 'EPERM', 'EBUSY'].includes(entry?.code))) {
    return DESKTOP_PROFILE_FAILURE_CATEGORIES.PERMISSION_FAILURE
  }
  if (chain.some((entry) => INSTALLATION_FAILURE_CODES.has(entry?.code))) {
    return DESKTOP_PROFILE_FAILURE_CATEGORIES.INSTALLATION_FAILURE
  }
  if (chain.some((entry) => entry?.code === DESKTOP_PROFILE_BOOTSTRAP_ERROR)) {
    return DESKTOP_PROFILE_FAILURE_CATEGORIES.PROFILE_REPAIRABLE
  }
  return DESKTOP_PROFILE_FAILURE_CATEGORIES.UNKNOWN_FATAL
}

export function createDesktopRepairProfileManifest() {
  return {
    name: 'dsh-profile-desktop-repair',
    private: true,
    dependencies: {},
    dsh: {
      profile: {
        bundles: [DESKTOP_REPAIR_BUNDLE],
      },
    },
  }
}

function legacySkinSectionBounds(existing = '') {
  return managedPatchBounds(existing, SKIN_PATCH_START, SKIN_PATCH_END, { recoverLegacy: true })
}

export function extractManagedSkinSection(existing = '') {
  const source = String(existing)
  const bounds = legacySkinSectionBounds(source)
  return bounds === undefined ? undefined : source.slice(bounds.start, bounds.end)
}

export function stripManagedSkinSection(existing = '') {
  const source = String(existing)
  const bounds = legacySkinSectionBounds(source)
  if (bounds === undefined) return source
  if (bounds.complete) return source.slice(0, bounds.start) + source.slice(bounds.after)

  // The marker is a Desktop-owned comment, not YAML syntax. If a previous
  // version left it unterminated, retain the rest of the file and let the
  // loader-row cleanup remove only unsafe legacy skin entries.
  const markerLineEnd = source.indexOf('\n', bounds.start)
  return source.slice(0, bounds.start) + source.slice(markerLineEnd === -1 ? source.length : markerLineEnd + 1)
}

const LEGACY_SKIN_SELECTION_ARCHIVE = '.dsh-desktop-retired-skin.json'
function lineIndentation(line) {
  return /^\s*/u.exec(line)?.[0].length ?? 0
}

function mergeDesktopMarketRows(...rowSets) {
  const merged = new Map()
  for (const rows of rowSets) {
    for (const [id, disabled] of rows) {
      if (!merged.has(id)) merged.set(id, disabled)
    }
  }
  return merged
}

function settleLegacySkinSection(source, bounds, { fromHome = false, protectedRows }) {
  const rows = new Map()
  if (source === undefined) return { retained: source, movable: '', rows }
  if (!bounds?.complete) {
    const markerEnd = bounds && source.indexOf('\n', bounds.start)
    const retained = bounds ? source.slice(0, bounds.start) + '#' + (markerEnd === -1 ? '' : source.slice(markerEnd)) : source
    return { retained: stripLegacySkinLoaderRows(retained), movable: '', rows }
  }
  const openingLineEnd = source.indexOf('\n', bounds.start)
  const bodyStart = openingLineEnd + 1
  const bodyEnd = bounds.end - SKIN_PATCH_END.length
  const payload = source.slice(bodyStart, bodyEnd)
  const inside = offset => bodyStart <= offset && offset < bodyEnd
  // Runtime applies all Profile rows before Home. Preserve the position of a
  // legacy Home section when it follows any existing Home operations.
  const move = fromHome && readPatchEmptiness(source.slice(0, bounds.start))
    && !overlapsMarketSkinSection(source, bodyStart, bodyEnd)
    && !somePatchAliasBinding(source, (alias, anchor) => inside(alias) !== inside(anchor))
    && !patchMayTouchIds(payload, protectedRows)
  const section = fromHome && !move ? { rows, payload } : collectLegacyMarketSkinRows(source, bodyStart, bodyEnd, protectedRows)
  // Retain comment boundaries that ended adjacent YAML block scalars. The old
  // markers no longer imply that Desktop owns the remaining user rows.
  const newline = source[openingLineEnd - 1] === '\r' ? '\r\n' : '\n'
  const before = source.slice(0, bounds.start) + '#' + newline
  const after = source.slice(bounds.after)
  const retained = move ? before + after : before + section.payload + '#' + newline + after
  return {
    retained: stripLegacySkinLoaderRows(retained),
    movable: move ? stripLegacySkinLoaderRows(section.payload) : '',
    rows: section.rows,
  }
}

function appendPreservedPatchRows(source, payload) {
  if (payload.trim() === '') return source
  const outside = source.trim()
  if (outside === '' || outside === '[]') return payload
  return joinPatchFragments(source, payload)
}

async function migrateLegacySkinState({ profilePatch, homePatch, dshHome, profileDir }) {
  const profileBounds = legacySkinSectionBounds(profilePatch)
  const homeBounds = homePatch === undefined ? undefined : legacySkinSectionBounds(homePatch)
  const profileSection = profileBounds === undefined
    ? undefined
    : String(profilePatch).slice(profileBounds.start, profileBounds.end)
  const homeSection = homeBounds === undefined
    ? undefined
    : String(homePatch).slice(homeBounds.start, homeBounds.end)
  const profileSelection = legacySkinSelection(profileSection) ?? legacySkinSelection(profilePatch)
  const homeSelection = legacySkinSelection(homeSection) ?? legacySkinSelection(homePatch)
  const selection = profileBounds === undefined
    ? profileSelection ?? homeSelection
    : profileSelection
  const currentMarketRows = readMarketSkinState(profilePatch, { recoverIncomplete: true })
  const profile = settleLegacySkinSection(profilePatch, profileBounds, { protectedRows: currentMarketRows })
  const home = settleLegacySkinSection(homePatch, homeBounds, {
    fromHome: true, protectedRows: mergeDesktopMarketRows(currentMarketRows, profile.rows),
  })
  const migratedRows = mergeDesktopMarketRows(profile.rows, home.rows)
  const nextProfilePatch = reconcileMarketSkinState(appendPreservedPatchRows(profile.retained, home.movable), migratedRows)
  // Check both layers before publishing any selection or releasing a source row.
  if (nextProfilePatch !== profilePatch) readPatchEmptiness(nextProfilePatch, 'migrated profile patch')
  if (home.retained !== homePatch) readPatchEmptiness(home.retained, 'migrated home patch')

  let changed = false
  const activeStatePath = join(dshHome, SKIN_CENTER_ACTIVE_FILENAME)

  if (selection !== undefined) {
    if (BUILTIN_SKIN_IDS.includes(selection.skinId)) {
      if (!await pathExists(activeStatePath)) {
        changed = (await writeIfChanged(
          activeStatePath,
          JSON.stringify({ active: selection.skinId }, null, 2) + '\n',
        )) || changed
      }
    } else {
      if (!await pathExists(activeStatePath)) {
        changed = (await writeIfChanged(activeStatePath,
          JSON.stringify({ active: 'blue-fantasy' }, null, 2) + '\n')) || changed
      }
      changed = (await writeIfChanged(
        join(profileDir, LEGACY_SKIN_SELECTION_ARCHIVE),
        JSON.stringify({
          schemaVersion: 1,
          packageName: selection.packageName,
          skinId: selection.skinId,
          reason: 'not-bundled-by-skin-center-v2',
        }, null, 2) + '\n',
      )) || changed
    }
  }

  return {
    profilePatch: nextProfilePatch,
    homePatch: home.retained,
    stateChanged: changed,
  }
}

function migrateNativePluginManagerRows(source) {
  if (!source.includes('ui-plugin-manager-native-desktop')) return source
  const lines = source.split(/\r?\n/u)
  const overrides = []
  for (let index = 0; index < lines.length; index++) {
    const match = /^([ \t]*)-[ \t]+id:[ \t]*['"]?ui-plugin-manager-native-desktop['"]?[ \t]*$/u.exec(lines[index])
    if (!match) continue
    const indentation = match[1].length
    let end = index + 1
    while (end < lines.length && (lines[end].trim() === '' || lineIndentation(lines[end]) > indentation)) end++
    const block = lines.slice(index, end)
    if (!block.some(line => /^[ \t]+name:[ \t]*['"]?@deepseek-ai\/dsh-client-ui-plugin-manager['"]?[ \t]*$/u.test(line))) continue
    const override = ['- id: ui-plugin-manager', ...block.slice(1).map(line => line.slice(Math.min(indentation, lineIndentation(line))))].join('\n')
    overrides.push(override.trimEnd())
    lines.splice(index, end - index)
    index--
  }
  for (let index = 0; index < lines.length; index++) {
    if (!/^-[ \t]+insert:[ \t]*$/u.test(lines[index])) continue
    const next = lines.slice(index + 1).find(line => line.trim() && !line.trimStart().startsWith('#'))
    if (!next || !/^[ \t]+-[ \t]+\S/u.test(next)) lines[index] = '- insert: []'
  }
  return [...lines, ...overrides].join('\n')
}

export function mergeDesktopPatch(existing = '', controlCenterConfiguration = createDefaultControlCenterConfiguration(), options = {}) {
  const bounds = managedPatchBounds(existing, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
  return mergeCurrentDesktopPatch(migrateDesktopPackagePatches(String(existing), undefined, bounds).profile, controlCenterConfiguration, options)
}

function mergeCurrentDesktopPatch(existing, controlCenterConfiguration, options) {
  if (options.migrateMinimalV1) {
    const bounds = managedPatchBounds(existing, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
    if (bounds) {
      const section = retireLegacyMinimalStatsDefault(existing.slice(bounds.start, bounds.bodyEnd))
      existing = existing.slice(0, bounds.start) + section + existing.slice(bounds.bodyEnd)
    }
  }
  let userPatch = migrateNativePluginManagerRows(existing)
  if (userPatch.startsWith(LEGACY_DESKTOP_PATCH_CONFIG) && !managedPatchBounds(userPatch, DESKTOP_PATCH_START, DESKTOP_PATCH_END)) {
    userPatch = userPatch.slice(LEGACY_DESKTOP_PATCH_CONFIG.length)
  }
  const aliases = {
    'ui-web-ui-settings': 'desktop-web-ui-settings',
    'ui-dsh-aionui-panel': 'web-ui-dsh-aionui-panel',
    'ui-mode-switcher': 'web-ui-mode-switcher',
    'ui-chat-recovery': 'web-ui-chat-recovery',
    'desktop-launcher': 'web-ui-desktop-launcher',
    'describe-image': 'web-ui-describe-image',
    liangshen: 'web-ui-liangshen',
    'remote-web-ui': 'web-ui-remote-web-ui',
    'ui-plugin-manager': 'web-ui-plugin-manager',
    'ui-community-plugins': 'web-ui-community-plugins',
    'ui-skin-center': 'web-ui-skin-center',
  }
  userPatch = userPatch.replace(
    /^([ \t]*-[ \t]*id:[ \t]*)(['"]?)([a-z0-9-]+)\2([ \t]*(?:#.*)?)$/gmu,
    (row, prefix, quote, id, suffix, offset) => {
      if (id === 'ui-plugin-manager') {
        const tail = userPatch.slice(offset + row.length)
        const rowEnd = tail.search(/^[ \t]*- (?:id:|insert:)|^# ---/mu)
        const body = rowEnd === -1 ? tail : tail.slice(0, rowEnd)
        if (/^[ \t]+name:[ \t]*['"]@deepseek-ai\/dsh-client-ui-plugin-manager['"]/mu.test(body)) return row
      }
      return aliases[id] ? `${prefix}${quote}${aliases[id]}${quote}${suffix}` : row
    },
  )
  const managedBounds = managedPatchBounds(userPatch, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
  userPatch = userPatch.replace(
    /^(-[ \t]*id:[ \t]*)(['"]?)web-ui-ssh\2([ \t]*(?:#.*)?)$/gmu,
    (row, prefix, quote, suffix, offset) => {
      if (managedBounds && offset > managedBounds.start && offset < managedBounds.bodyEnd) {
        const tail = userPatch.slice(offset + row.length)
        const rowEnd = tail.search(/^(?:- |# --- end dsh-desktop managed)/mu)
        const value = parse(row + (rowEnd === -1 ? tail : tail.slice(0, rowEnd)))?.[0]
        if (value?.disabled === true && Object.keys(value).every(key => key === 'id' || key === 'disabled')) return row
      }
      return `${prefix}${quote}ssh${quote}${suffix}`
    },
  )
  const hadManagedSection = managedBounds !== undefined
  let { managed, remainder } = reconcileManagedPatch(userPatch, desktopPatchConfig(controlCenterConfiguration, options), DESKTOP_PATCH_START, DESKTOP_PATCH_END)
  if (options.minimalDefaults && !hadManagedSection) {
    remainder = joinPatchFragments(MINIMAL_PET_OVERRIDES, remainder)
  }
  if (typeof options.agentTeamEnabled === 'boolean') {
    const { bodyStart, bodyEnd } = managedPatchBounds(managed, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
    const document = parseManagedPatch(managed.slice(bodyStart, bodyEnd))
    const row = document.contents.items.find(item => item.get('id') === 'agent-team')
    const configuration = row.get('config', true)
    if (!isMap(configuration)) throw new Error('Agent Team managed configuration must be a mapping')
    configuration.set('defaultEnabled', options.agentTeamEnabled)
    managed = renderManagedPatch(document, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
  }
  return joinPatchFragments(managed, remainder)
}

async function readDesktopProfileJson(path, label) {
  try {
    const text = await readFileIfPresent(path, 'utf8')
    return { text, value: text === undefined ? undefined : JSON.parse(text) }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    const wrapped = new Error(`desktop profile ${label} is invalid`, { cause: error })
    wrapped.code = DESKTOP_PROFILE_BOOTSTRAP_ERROR
    throw wrapped
  }
}

function profileBootstrapError(message, cause) {
  const error = new Error(message, { cause })
  error.code = DESKTOP_PROFILE_BOOTSTRAP_ERROR
  return error
}

function desktopProfileRecord(value, label) {
  if (value === undefined) return value
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype) {
    return value
  }
  throw profileBootstrapError(`desktop profile ${label} must be a JSON object`)
}

function throwProfileNodeModulesBootstrapError(message, error) {
  // A filesystem permission failure cannot be repaired by moving a profile
  // dependency tree, so retain its normal host/permission error path.
  if (['EACCES', 'EPERM'].includes(error?.code)) throw error
  throw profileBootstrapError(message, error)
}

async function readDesktopManagedPackageJson(path) {
  try {
    return await readJsonIfPresent(path)
  } catch (error) {
    throwProfileNodeModulesBootstrapError('desktop profile managed package metadata is invalid', error)
  }
}

async function writeIfChanged(path, content, { mode = 0o666 } = {}) {
  try {
    if ((await readFile(path, 'utf8')) === content) return false
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await writeFileAtomic(path, content, { mode })
  return true
}

async function linkTargetsSource(target, source, metadata) {
  if (typeof source !== 'string' || source.length === 0) return false
  if (metadata.isSymbolicLink()) {
    try {
      // Desktop normally writes an absolute junction or symlink directly to the package.
      if (isAbsolute(source) && await readlink(target) === source) return true
    } catch {
      // Other links may still be verifiable by resolving both paths.
    }
  }
  try {
    return (await realpath(target)) === (await realpath(source))
  } catch {
    try {
      return resolve(dirname(target), await readlink(target)) === resolve(source)
    } catch {
      return false
    }
  }
}

async function linkManagedPackage({
  packageName,
  profileDir,
  sourceDir,
  previous,
  legacyDependencySpec,
  prepareDirectory,
}) {
  const canonicalName = canonicalDesktopPackage(packageName)
  const target = join(profileDir, 'node_modules', ...packagePathSegments(packageName))
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  const record = { mode: 'link', source: sourceDir }
  if (previous?.mode === 'link' && previous.source === sourceDir && isAbsolute(sourceDir)) {
    // A successful readlink proves the target is still a link. Recheck the
    // actual destination on every reconciliation, including a warm restart.
    try {
      if (await readlink(target) === sourceDir) return { changed: false, record }
    } catch { /* Missing or replaced targets need full ownership checks. */ }
  }
  let entry
  try {
    const created = await prepareDirectory(dirname(target))
    if (created !== undefined) {
      // Recursive mkdir created this parent. Exclusive link creation avoids
      // a missing-file probe. A racing writer still takes the normal path.
      try {
        await symlink(sourceDir, target, linkType)
        return { changed: true, record }
      } catch { /* Reinspect before migration, copy fallback or an error. */ }
    }
    entry = await lstatIfPresent(target)
  } catch (error) {
    throwProfileNodeModulesBootstrapError('desktop profile managed package path is invalid', error)
  }
  if (entry) {
    if (await linkTargetsSource(target, sourceDir, entry)) {
      return { changed: false, record }
    }
    let metadata
    try {
      metadata = await lstat(target)
    } catch (error) {
      throwProfileNodeModulesBootstrapError('desktop profile managed package path is invalid', error)
    }
    // This lives in the profile's mutable node_modules tree.  A malformed
    // package manifest is therefore a recoverable Desktop bootstrap failure,
    // unlike a malformed bundled runtime package at sourceDir.
    const installed = await readDesktopManagedPackageJson(join(target, 'package.json'))
    if (previous?.mode === 'copy' && previous.source === sourceDir && installed?.name === canonicalName) {
      return { changed: false, record: previous }
    }
    const ownedLink = previous?.mode === 'link'
      && metadata.isSymbolicLink()
      && await linkTargetsSource(target, previous.source, metadata)
    const ownedCopy = previous?.mode === 'copy'
      && metadata.isDirectory()
      && typeof previous.source === 'string'
      && (installed?.name === packageName || installed?.name === canonicalName)
    const packaged = await readJsonIfPresent(join(sourceDir, 'package.json'))
    const matchingLegacyVersion = typeof installed?.version === 'string'
      && installed.version.length > 0
      && installed.version === packaged?.version
    const declaredByLegacyProfile = typeof legacyDependencySpec === 'string'
      && legacyDependencySpec.length > 0
    const migratableLegacyInstall = (metadata.isDirectory() || metadata.isSymbolicLink())
      && packaged?.name === canonicalName
      && (installed === undefined || installed.name === packageName || installed.name === canonicalName)
      && (matchingLegacyVersion || declaredByLegacyProfile)
    if (!ownedLink && !ownedCopy && !migratableLegacyInstall) {
      // An unrecorded managed-package path is part of the Desktop profile
      // bootstrap surface. Adopt only an exact package identity or a dangling
      // link already declared by the older Desktop manifest. Unrelated local
      // packages remain untouched.
      throw profileBootstrapError(`refusing to replace unmanaged package at ${target}`)
    }
    await rm(target, { recursive: true, force: true })
  }

  try {
    await symlink(sourceDir, target, linkType)
    return { changed: true, record }
  } catch (error) {
    if (!['EACCES', 'EPERM', 'UNKNOWN'].includes(error?.code)) throw error
    await cp(sourceDir, target, { recursive: true, errorOnExist: true, force: false })
    return { changed: true, record: { mode: 'copy', source: sourceDir } }
  }
}

async function retireManagedPackage({ packageName, profileDir, previous }) {
  if (previous === undefined) return false
  const target = join(profileDir, 'node_modules', ...packagePathSegments(packageName))
  let metadata
  try {
    metadata = await lstatIfPresent(target)
  } catch (error) {
    throwProfileNodeModulesBootstrapError('desktop profile managed package path is invalid', error)
  }
  if (metadata === undefined) return false

  if (previous.mode === 'link' && metadata.isSymbolicLink()) {
    const owned = await linkTargetsSource(target, previous.source, metadata)
    if (!owned) return false
    await rm(target, { recursive: true, force: true })
    return true
  }

  if (previous.mode === 'copy' && metadata.isDirectory()) {
    const installed = await readDesktopManagedPackageJson(join(target, 'package.json'))
    if ((installed?.name !== packageName && installed?.name !== canonicalDesktopPackage(packageName)) || previous.source === undefined) return false
    await rm(target, { recursive: true, force: true })
    return true
  }
  return false
}

export async function ensureDesktopProfile({
  dshHome,
  packageRoots,
  profileName,
  mode = 'full',
  onManifestWrite,
  beforeManifestWrite,
  resolveQqBotEnabled,
} = {}) {
  if (typeof dshHome !== 'string' || dshHome.length === 0) {
    throw new TypeError('dshHome must be a non-empty absolute path')
  }
  if (typeof mode !== 'string' || !Object.hasOwn(MANAGED_DESKTOP_PROFILE_NAMES, mode)) {
    throw new TypeError('desktop profile mode must be full, builtins, or repair')
  }
  const managedProfileName = MANAGED_DESKTOP_PROFILE_NAMES[mode]
  const selectedProfileName = profileName ?? managedProfileName
  if (!isDesktopProfileName(selectedProfileName)) {
    throw new TypeError('desktop profile name is invalid')
  }
  if (mode !== 'full' && profileName !== undefined && profileName !== managedProfileName) {
    throw new TypeError('managed fallback profile name cannot be overridden')
  }
  const profileDir = desktopProfileDirectory(dshHome, selectedProfileName)
  return runOrderedFileTransaction(join(profileDir, 'package.json'), manifestPath =>
    prepareDesktopProfile({ dshHome, packageRoots, profileDir, manifestPath, mode, onManifestWrite, beforeManifestWrite, resolveQqBotEnabled }))
}

async function settleProfileWrites(operations) {
  // Keep the profile lock until every started task has stopped touching disk.
  return (await Promise.allSettled(operations)).map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}

async function planDesktopProfilePatch({ dshHome, profileDir, current, manifest, existing, previousRecords, mode, resolveQqBotEnabled }) {
  const preserveUserProfile = mode === 'full'
  let changed = false
  let existingPatch = current.profile ?? ''
  if (!preserveUserProfile) existingPatch = ''
  if (readPatchEmptiness(existingPatch, 'profile patch')) {
    // Comments can accompany the generated YAML sequence. Empty collection
    // literals such as [] and {} must still be removed before appending it.
    const marketComments = existingPatch.includes(MARKET_SKIN_STATE_START)
      && existingPatch.split('\n').every(line => line.trim() === '' || line.trimStart().startsWith('#'))
    if (!marketComments) existingPatch = ''
  }
  let homePatch = current.home
  const originalHomePatchEmpty = readPatchEmptiness(homePatch, 'home patch')
  const originalHomePatch = homePatch
  if (preserveUserProfile) {
    const legacySkinMigration = await migrateLegacySkinState({
      profilePatch: existingPatch,
      homePatch,
      dshHome,
      profileDir,
    })
    const bounds = managedPatchBounds(legacySkinMigration.profilePatch, DESKTOP_PATCH_START, DESKTOP_PATCH_END)
    const migrated = migrateDesktopPackagePatches(legacySkinMigration.profilePatch, legacySkinMigration.homePatch, bounds)
    existingPatch = migrated.profile
    homePatch = migrated.home
    changed = legacySkinMigration.stateChanged || changed
    try {
      await writeFile(join(dshHome, SKIN_CENTER_ACTIVE_FILENAME),
        JSON.stringify({ active: null, initialized: true }, null, 2) + '\n', { flag: 'wx' })
      changed = true
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  // DSH requires a top-level patch array. Repair only documents with no
  // semantic entries: blank/comment-only files, empty arrays, and legacy empty
  // mappings. Non-empty or malformed user configuration remains untouched.
  if (homePatch !== undefined && homePatch !== ROOT_CONFIG
    && (homePatch === originalHomePatch ? originalHomePatchEmpty : isSemanticallyEmptyPatch(homePatch))) {
    homePatch = ROOT_CONFIG
  }
  let managedPatch = ROOT_CONFIG
  if (mode !== 'repair') {
    try {
      const previousQqBotEnabled = readQqBotPatchEnabled(existingPatch)
      const controlCenterConfiguration = mode === 'full'
        ? await new ControlCenterStore({ path: join(dshHome, 'desktop-control-center.json') }).profileConfiguration()
        : createDefaultControlCenterConfiguration()
      const marketDefaultEnabled = !Object.hasOwn(previousRecords, 'dsh-agent-plugins-market')
        && Array.isArray(existing?.dsh?.profile?.bundles)
        && existing.dsh.profile.bundles.includes('dsh-agent-plugins-market')
      const qqBotEnabled = preserveUserProfile
        ? (resolveQqBotEnabled?.() ?? previousQqBotEnabled ?? false)
        : false
      managedPatch = mergeQqBotPatch(mergeCurrentDesktopPatch(existingPatch, controlCenterConfiguration, {
        ...desktopProfilePatchOptions(manifest.dsh.profile, existing?.dsh?.profile),
        marketDefaultEnabled,
        agentTeamEnabled: isAgentTeamProfileEnabled(manifest),
      }), qqBotEnabled)
    } catch (error) {
      throw profileBootstrapError('desktop profile patch is invalid', error)
    }
  }
  return { profile: managedPatch, home: homePatch, changed }
}

async function prepareDesktopProfile({ dshHome, packageRoots, profileDir, manifestPath, mode, onManifestWrite, beforeManifestWrite, resolveQqBotEnabled }) {
  const preserveUserProfile = mode === 'full'
  const recordPath = join(profileDir, '.dsh-desktop-links.json')
  const { value: storedRecords } = await readDesktopProfileJson(recordPath, 'link record')
  const previousRecords = storedRecords === undefined
    ? {}
    : desktopProfileRecord(storedRecords, 'link record')
  const { value: storedManifest, text: previousManifest } = await readDesktopProfileJson(manifestPath, 'manifest')
  const existing = desktopProfileRecord(storedManifest, 'manifest')
  const activePackageRoots = packageRoots ? new Map(canonicalPackageEntries(Object.fromEntries(packageRoots))) : resolveRuntimePackages()
  const repairedExisting = preserveUserProfile
    ? await retireMissingPackagedLinks(existing, profileDir, activePackageRoots)
    : existing
  const manifest = mode === 'repair'
    ? createDesktopRepairProfileManifest()
    : createDesktopProfileManifest(preserveUserProfile ? repairedExisting : {}, {
      isNewInstallation: !await pathExists(manifestPath)
        && !(await Promise.all(['settings.yaml', 'sessions', 'workspaces'].map(name => pathExists(join(dshHome, name))))).some(Boolean),
    })
  for (const packageName of CODEX_PROVIDER_CONFLICTS) activePackageRoots.delete(packageName)
  for (const packageName of LEGACY_NBFAST_PACKAGES) activePackageRoots.delete(packageName)
  for (const packageName of activePackageRoots.keys()) {
    if (isRetiredLegacySkinPackage(packageName)) activePackageRoots.delete(packageName)
  }

  for (const [packageName, sourceDir] of activePackageRoots) {
    manifest.dependencies[packageName] = `link:${sourceDir.replaceAll('\\', '/')}`
  }
  const sortedDependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).toSorted(([left], [right]) => left.localeCompare(right)),
  )
  manifest.dependencies = sortedDependencies

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  if (beforeManifestWrite) await beforeManifestWrite({ before: previousManifest, after: manifestText })
  let changed = await updateDesktopPatchFiles({ dshHome, profileDir, includeHome: preserveUserProfile }, async current => {
    const rootChanged = await writeIfChanged(join(profileDir, 'cordis.yml'), ROOT_CONFIG)
    const plan = await planDesktopProfilePatch({ dshHome, profileDir, current, manifest, existing, previousRecords, mode, resolveQqBotEnabled })
    return { ...plan, changed: rootChanged || plan.changed }
  })
  changed = (await writeIfChanged(join(profileDir, 'pnpm-workspace.yaml'), WORKSPACE_CONFIG)) || changed
  const before = await readFileIfPresent(manifestPath, 'utf8')
  if (before !== previousManifest) {
    throw new RestoreProfileConflict(onManifestWrite === undefined
      ? 'plugin profile changed during profile preparation'
      : 'plugin profile changed during restore')
  }
  const manifestChanged = before !== manifestText
  if (manifestChanged) await writeFileAtomic(manifestPath, manifestText, { mode: 0o666 })
  onManifestWrite?.({ before, after: manifestText })
  changed = manifestChanged || changed

  const legacyProfilePackages = [
    ...Object.keys(existing?.dependencies ?? {}),
    ...(Array.isArray(existing?.dsh?.profile?.bundles) ? existing.dsh.profile.bundles : []),
    ...Object.keys(previousRecords),
  ].filter(isRetiredLegacySkinPackage)
  // Third-party plugins resolve Node imports relative to this isolated profile.
  // Keep old module paths pointing at the same build without declaring another
  // dependency or bundle (the SDK discovers inventory from those declarations).
  const linkedRoots = new Map(activePackageRoots)
  for (const [legacy, canonical] of Object.entries(desktopPackageAliases)) {
    if (activePackageRoots.has(canonical)) linkedRoots.set(legacy, activePackageRoots.get(canonical))
  }
  const packagesToRetire = new Set([
    ...Object.keys(desktopPackageAliases).filter(name => !linkedRoots.has(name)),
    ...RETIRED_MANAGED_PACKAGES,
    ...CODEX_PROVIDER_CONFLICTS,
    ...legacyProfilePackages,
  ])
  const retired = await settleProfileWrites([...packagesToRetire]
    .toSorted()
    .map((packageName) =>
    retireManagedPackage({
      packageName,
      profileDir,
      previous: previousRecords[packageName],
    }),
  ))
  changed = retired.some(Boolean) || changed
  const prepareDirectory = createProfileDirectoryPreparer()
  const linked = await settleProfileWrites(
    [...linkedRoots]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(async ([packageName, sourceDir]) => ({
        packageName,
        result: await linkManagedPackage({
          packageName,
          profileDir,
          sourceDir,
          previous: previousRecords[packageName],
          legacyDependencySpec: existing?.dependencies?.[packageName],
          prepareDirectory,
        }),
      })),
  )
  const nextRecords = {}
  for (const { packageName, result } of linked) {
    nextRecords[packageName] = result.record
    changed = result.changed || changed
  }
  changed = (await writeIfChanged(recordPath, `${JSON.stringify(nextRecords, null, 2)}\n`)) || changed

  return { changed, manifest, profileDir }
}

export function resolvePackageRoot(packageName, anchors) {
  for (const anchor of anchors) {
    const anchorPath = String(anchor).startsWith('file:') ? fileURLToPath(anchor) : String(anchor)
    const filesystemAnchor = materializeFilesystemPath(anchorPath)
    const require = createRequire(filesystemAnchor)
    const legacy = WORKFLOW_ALIASES.get(packageName)
    if (legacy) {
      try {
        const manifest = require.resolve(`${legacy}/package.json`)
        if (readJsonSync(manifest)?.name === packageName) return materializeFilesystemPath(dirname(manifest))
      } catch { /* A flattened package may already use the canonical name. */ }
    }
    try {
      return materializeFilesystemPath(dirname(require.resolve(`${packageName}/package.json`)))
    } catch {
      // Package exports may hide package.json; resolve the entry and walk upward.
    }
    try {
      let cursor = dirname(require.resolve(packageName))
      for (;;) {
        const manifest = readJsonSync(join(cursor, 'package.json'))
        if (manifest?.name === packageName) return materializeFilesystemPath(cursor)
        const parent = dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
    } catch {
      // Try the next anchor.
    }
    let cursor
    try {
      cursor = dirname(filesystemAnchor)
    } catch {
      cursor = undefined
    }
    while (cursor) {
      const candidate = join(cursor, 'node_modules', ...packagePathSegments(packageName))
      if (readJsonSync(join(candidate, 'package.json'))?.name === packageName) {
        return materializeFilesystemPath(candidate)
      }
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
  }
  return undefined
}

function readJsonSync(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function resolveManagedPackages(packageNames, initialAnchor) {
  const pending = new Set([...packageNames].toSorted())
  const anchors = [initialAnchor]
  const resolved = new Map()

  // Resolve the pinned alpha source aggregate first and prefer its dependency tree for
  // every package that it owns. In a workspace checkout, resolving all names
  // from this source file first would silently select older local packages
  // instead of the release pinned by the desktop application.
  const aggregateName = '@linxin666/dsh-web-all'
  if (pending.has(aggregateName)) {
    const aggregateRoot = resolvePackageRoot(aggregateName, anchors)
    if (aggregateRoot !== undefined) {
      resolved.set(aggregateName, aggregateRoot)
      pending.delete(aggregateName)
      anchors.unshift(join(aggregateRoot, 'package.json'))
    }
  }

  for (const packageName of [...DESKTOP_RUNTIME_OVERRIDE_PACKAGES, ...DESKTOP_PUBLISHED_OVERRIDE_PACKAGES]) {
    if (!pending.has(packageName)) continue
    const overrideRoot = resolvePackageRoot(packageName, [initialAnchor])
    if (overrideRoot === undefined) continue
    resolved.set(packageName, overrideRoot)
    pending.delete(packageName)
    anchors.push(join(overrideRoot, 'package.json'))
  }

  while (pending.size > 0) {
    let madeProgress = false
    for (const packageName of [...pending]) {
      const root = resolvePackageRoot(packageName, anchors)
      if (root === undefined) continue
      resolved.set(packageName, root)
      anchors.push(join(root, 'package.json'))
      pending.delete(packageName)
      madeProgress = true
    }
    if (!madeProgress) {
      throw new Error(`desktop runtime packages are missing: ${[...pending].join(', ')}`)
    }
  }

  return resolved
}

function mergeRuntimePackages(resolved, official = []) {
  for (const [name, root] of official) {
    if (!resolved.has(name)) resolved.set(name, root)
  }
  return new Map([...resolved].toSorted(([left], [right]) => left.localeCompare(right)))
}

export function resolveRuntimePackages(packageNames = MANAGED_RUNTIME_PACKAGES, initialAnchor = import.meta.url) {
  return mergeRuntimePackages(resolveManagedPackages(packageNames, initialAnchor),
    packageNames === MANAGED_RUNTIME_PACKAGES ? resolveOfficialRuntimeClosure(initialAnchor) : undefined)
}

// Start independent manifest reads before resolving the desktop overrides.
// Both paths finish before the profile or any plugin can be published.
export async function resolveStartupPackages(initialAnchor = import.meta.url) {
  const [official, managed] = await Promise.all([
    resolveStartupClosure(initialAnchor),
    Promise.resolve().then(() => resolveManagedPackages(MANAGED_RUNTIME_PACKAGES, initialAnchor)),
  ])
  return mergeRuntimePackages(managed, official)
}

// The CLI graph has hundreds of scoped, linked packages. Ask Node for its
// lookup order once per parent. Never skip a nearer scope to take a shortcut.
function firstOfficialScope(anchor, scopes) {
  if (process.execArgv.some(arg => /^--preserve[-_]symlinks$/u.test(arg))
    || /--preserve[-_]symlinks\b/u.test(process.env.NODE_OPTIONS ?? '')) return
  try {
    for (const modules of createRequire(anchor).resolve.paths('@deepseek-ai/dsh') ?? []) {
      const scope = join(modules, '@deepseek-ai')
      if (!scopes.has(scope)) scopes.set(scope, Boolean(lstatSync(scope, { throwIfNoEntry: false })))
      if (scopes.get(scope)) return scope
    }
  } catch { /* Leave inaccessible or unusual trees to the normal resolver. */ }
}

function directOfficialPackage(path, manifest, name) {
  if (materializeFilesystemPath(path) === path && manifest?.name === name
    && manifest.exports?.['./package.json'] === './package.json') {
    return { root: dirname(path), manifest }
  }
}

// Share the exact breadth-first lookup order between the synchronous tools
// and the asynchronous desktop boot. The first declaring parent wins, even
// when another branch has a faster disk or its own nested package version.
function* officialBatches(initialAnchor) {
  const root = resolvePackageRoot('@deepseek-ai/dsh', [initialAnchor])
  if (!root) throw new Error('the official @deepseek-ai/dsh runtime is missing')
  const result = new Map([['@deepseek-ai/dsh', root]])
  let pending = [{ root }]
  while (pending.length) {
    const batch = new Map()
    // Siblings share the same outer npm scopes. Drop this snapshot before
    // the next batch so a later pass always sees a newly installed override.
    const scopes = new Map()
    for (const parent of pending) {
      const anchor = join(parent.root, 'package.json')
      const manifest = parent.manifest ?? readJsonSync(anchor)
      let scope
      for (const name of Object.keys(manifest?.dependencies ?? {})) {
        if (!name.startsWith('@deepseek-ai/') || result.has(name) || batch.has(name)) continue
        scope ??= firstOfficialScope(anchor, scopes) ?? false
        const path = scope && name !== manifest.name && PACKAGE_NAME_PATTERN.test(name)
          ? join(scope, name.slice('@deepseek-ai/'.length), 'package.json') : undefined
        batch.set(name, { name, anchor, path })
      }
    }
    if (!batch.size) break
    const jobs = [...batch.values()]
    const packages = yield jobs
    pending = []
    for (const [index, { name, anchor }] of jobs.entries()) {
      const direct = packages[index]
      const dependencyRoot = direct?.root ?? resolvePackageRoot(name, [anchor, initialAnchor])
      if (!dependencyRoot) throw new Error(`official runtime dependency is missing: ${name}`)
      result.set(name, dependencyRoot)
      pending.push(direct ?? { root: dependencyRoot })
    }
  }
  return result
}

export function resolveOfficialRuntimeClosure(initialAnchor = import.meta.url) {
  const batches = officialBatches(initialAnchor)
  let step = batches.next()
  while (!step.done) {
    step = batches.next(step.value.map(({ name, path }) => {
      if (!path) return
      try {
        const physical = realpathSync.native(path)
        return directOfficialPackage(physical, readJsonSync(physical), name)
      } catch { /* Fall back to the regular resolver. */ }
    }))
  }
  return step.value
}

export async function resolveStartupClosure(initialAnchor = import.meta.url) {
  const batches = officialBatches(initialAnchor)
  let step = batches.next()
  while (!step.done) {
    const jobs = step.value
    const packages = new Array(jobs.length)
    let cursor = 0
    async function readNext() {
      while (cursor < jobs.length) {
        const index = cursor++
        const { name, path } = jobs[index]
        if (!path) continue
        try {
          const physical = await realpath(path)
          packages[index] = directOfficialPackage(physical, JSON.parse(await readFile(physical, 'utf8')), name)
        } catch { /* Conditional exports and unusual trees use the regular resolver. */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, readNext))
    step = batches.next(packages)
  }
  return step.value
}

export function resolveDshCliPath(initialAnchor = import.meta.url) {
  const root = resolvePackageRoot('@deepseek-ai/dsh', [initialAnchor])
  if (root === undefined) throw new Error('the official @deepseek-ai/dsh runtime is missing')
  return join(root, 'lib', 'bin.js')
}

export function isPathInside(parent, child) {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith('..') && !path.includes(':'))
}
