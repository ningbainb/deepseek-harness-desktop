import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { runOrderedFileTransaction, writeFileAtomic, writePrivateJson } from './atomic-write-adapter.mjs'

const policyFilename = 'privacy-shield.json'

export function defaultPrivacyPolicy(communityAvailable = false) {
  return {
    version: 1,
    officialKernel: {
      blockProductAnalytics: true, blockSessionTelemetryOtel: true, blockSessionLogUpload: true,
      blockPluginInventory: true, disableDevContextPrompt: true, disableTimeContextPrompt: false,
      disableTmuxContextPrompt: false, anonymousIdPolicy: 'persisted',
    },
    communityTelemetry: { enabled: communityAvailable },
    network: {
      egressGuardEnabled: true, strictOfflineMode: false,
      blockedHosts: ['dsh-otel-collector.deepseeksvc.com', '*.sentry.io', '*.posthog.com', '*.mixpanel.com', '*.amplitude.com'],
      allowedHosts: [], subprocessProxyEnabled: false,
      subprocessAllowedHosts: ['registry.npmjs.org', 'registry.npmmirror.com', 'pypi.org', 'github.com'],
    },
    environment: {
      envFirewallMode: 'core', allowedEnvKeys: [], extraBlockedEnvPatterns: [],
      protectSensitivePaths: false, foldUserHomeInPrompts: false,
    },
    dlp: { mode: 'off', rules: {
      apiKeys: true, privateKeys: true, connectionStrings: true, highEntropy: false, piiAndInternalNet: false,
    }, bypassForLoopbackModels: true },
    ui: { showDockBadge: true },
  }
}

const choices = {
  envFirewallMode: ['core', 'strict', 'inherit'],
  anonymousIdPolicy: ['persisted', 'per-launch'],
  mode: ['warn-confirm', 'reversible-redact', 'off'],
}
const keyName = /^[A-Za-z_][A-Za-z0-9_().-]{0,126}$/u
export const privateDesktopEnvKey = /^(?:DSH_DESKTOP_(?:PIPE_.+|SHUTDOWN_CONTROL|CREDENTIAL_HANDOFF|WORKSPACE_FILE_OPEN_TOKEN|PRIVACY_(?:MCP_ENV|LAUNCH_ENV))|DSH_WEB_CONTROL_TOKEN)$/iu
const hostName = /^(?:\*\.)?(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\[[a-f0-9:]+\])$/iu
const envGlob = /^[A-Za-z0-9_.*?()-]{1,128}$/u
function validList(key, entries) {
  const pattern = key === 'allowedEnvKeys' ? keyName : key === 'extraBlockedEnvPatterns' ? envGlob : hostName
  return Array.isArray(entries) && entries.length <= 256
    && entries.every(item => typeof item === 'string' && item.length <= 253 && pattern.test(item)
      && (key !== 'allowedEnvKeys' || !privateDesktopEnvKey.test(item)))
}

export function mergePrivacyPolicy(current, change) {
  if (!change || Object.getPrototypeOf(change) !== Object.prototype) throw new TypeError('Invalid privacy configuration')
  const next = { ...current }
  for (const [key, value] of Object.entries(change)) {
    if (!Object.hasOwn(current, key)) throw new TypeError('Unknown privacy setting')
    const prior = current[key]
    if (Array.isArray(prior) && validList(key, value)) next[key] = [...new Set(value)]
    else if (typeof prior === 'boolean' && typeof value === 'boolean') next[key] = value
    else if (typeof prior === 'string' && choices[key]?.includes(value)) next[key] = value
    else if (key === 'version' && value === 1) next[key] = 1
    else if (prior && typeof prior === 'object' && !Array.isArray(prior)) next[key] = mergePrivacyPolicy(prior, value)
    else throw new TypeError('Invalid privacy setting')
  }
  return next
}

function isSettingGroup(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function* settingFields(policy, prefix = '') {
  for (const [key, value] of Object.entries(policy)) {
    if (!prefix && key === 'version') continue
    const path = prefix + key
    if (isSettingGroup(value)) yield* settingFields(value, path + '.')
    else yield path
  }
}

const revisionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
// The nil UUID identifies settings adopted during bootstrap. Runtime changes
// are written with their own v4 revisions.
const bootstrapRevision = '00000000-0000-0000-0000-000000000000'
const bootstrapInteractionRevisions = {
  'dlp.mode': bootstrapRevision,
  'environment.protectSensitivePaths': bootstrapRevision,
}

function migrateInteractionDefaults(config, settings, defaults, revisions, releasePreferences) {
  const dlpField = 'dlp.mode'
  const readsField = 'environment.protectSensitivePaths'
  // The older builds wrote all default fields on startup. Only exact
  // legacy defaults without a recorded owner are eligible for migration.
  if (!revisions[dlpField] && typeof releasePreferences?.dlp !== 'boolean'
    && isDeepStrictEqual(settings.dlp, { ...defaults.dlp, mode: 'warn-confirm' })) {
    config.dlp.mode = defaults.dlp.mode
  }
  if (!revisions[readsField] && typeof releasePreferences?.sensitiveReads !== 'boolean'
    && isDeepStrictEqual(settings.environment, { ...defaults.environment, protectSensitivePaths: true })) {
    config.environment.protectSensitivePaths = defaults.environment.protectSensitivePaths
  }
  revisions[dlpField] ??= bootstrapRevision
  revisions[readsField] ??= bootstrapRevision
}

// Readers in Electron and the controller never rename a file. The owning
// Runtime quarantines invalid content while holding the same lock as writers.
export function readPrivacyPolicy(home, communityAvailable = false) {
  const defaults = defaultPrivacyPolicy(communityAvailable)
  let data
  try { data = readFileSync(join(home, policyFilename), 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') {
      return { config: defaults, revisions: { ...bootstrapInteractionRevisions }, missing: true, recovered: false }
    }
    throw error
  }
  try {
    const parsed = JSON.parse(data)
    if (parsed.version !== 1) throw new TypeError('Invalid policy version')
    const { settingRevisions, interactionPreferences, ...settings } = parsed
    const config = mergePrivacyPolicy(defaults, settings)
    const revisions = {}
    for (const field of settingFields(config)) {
      const id = isSettingGroup(settingRevisions) ? settingRevisions[field] : undefined
      if (typeof id === 'string' && revisionId.test(id)) revisions[field] = id
    }
    const needsRewrite = Object.hasOwn(parsed, 'interactionPreferences')
      || !revisions['dlp.mode'] || !revisions['environment.protectSensitivePaths']
    migrateInteractionDefaults(config, settings, defaults, revisions, interactionPreferences)
    return { config, revisions, needsRewrite, recovered: false }
  } catch {
    return { config: defaultPrivacyPolicy(false), revisions: { ...bootstrapInteractionRevisions }, recovered: true }
  }
}

function updatePrivacyPolicyFile(home, communityAvailable, update) {
  const path = join(home, policyFilename)
  return runOrderedFileTransaction(path, async target => {
    const current = readPrivacyPolicy(home, communityAvailable)
    const { config, revisions, revision } = update(current)
    if (current.recovered) await rename(target, target + '.corrupt.' + Date.now() + '.' + randomUUID())
    if (current.recovered || current.missing || current.needsRewrite
      || !isDeepStrictEqual(config, current.config) || !isDeepStrictEqual(revisions, current.revisions)) {
      await writePrivateJson(target, Object.keys(revisions).length ? { ...config, settingRevisions: revisions } : config)
    }
    return { config, previous: current.config, previousRevisions: current.revisions, revision, recovered: current.recovered }
  }, { dirMode: 0o700 })
}

function privacyPolicyApplyPath(home) {
  return join(home, policyFilename + '.apply')
}

// Serialize applications while keeping the underlying file available for
// independent preference writes and field-aware rollback.
export function runPrivacyPolicyApply(home, operation) {
  return runOrderedFileTransaction(privacyPolicyApplyPath(home), operation, { dirMode: 0o700 })
}

// Electron publishes an applied policy only after an in-flight Runtime
// operation has committed or restored its preferences.
export function readAppliedPrivacyPolicy(home, communityAvailable, signal) {
  return runOrderedFileTransaction(privacyPolicyApplyPath(home), () => readPrivacyPolicy(home, communityAvailable),
    { createParent: false, signal, isCommitted: () => true })
}

export function storePrivacyPolicy(home, change, communityAvailable = false) {
  return updatePrivacyPolicyFile(home, communityAvailable, current => {
    const config = mergePrivacyPolicy(current.config, change)
    const revisions = { ...current.revisions }
    const revision = randomUUID()
    for (const field of settingFields(change)) revisions[field] = revision
    return { config, revisions, revision }
  })
}

function undoUnchangedSettings(current, previous, attempted, revisions, transaction, prefix = '') {
  const policy = { ...current }
  for (const [key, value] of Object.entries(attempted)) {
    const earlier = previous[key]
    const field = prefix + key
    if (isSettingGroup(value)) {
      policy[key] = undoUnchangedSettings(current[key], earlier, value, revisions, transaction, field + '.')
    } else if (revisions[field] === transaction.revision && isDeepStrictEqual(current[key], value)) {
      policy[key] = earlier
      const owner = transaction.previousRevisions?.[field]
      if (owner === undefined) delete revisions[field]
      else revisions[field] = owner
    }
  }
  return policy
}

// Runtime reload runs outside the file lock. A newer write takes ownership
// of its fields even when it explicitly saves the same value.
export function restorePrivacyPolicy(home, transaction, communityAvailable = false) {
  return updatePrivacyPolicyFile(home, communityAvailable, current => {
    if (!transaction.revision || current.missing || current.recovered) return current
    const revisions = { ...current.revisions }
    const config = undoUnchangedSettings(current.config, transaction.previous, transaction.config, revisions, transaction)
    return { config, revisions }
  })
}

export async function resetAnonymousId(home) {
  const id = randomUUID()
  await writeFileAtomic(join(home, '.anonymous-user-id'), id + '\n', { mode: 0o600, dirMode: 0o700 })
  return id
}

const launchKeys = ['DO_NOT_TRACK', 'DSH_TELEMETRY_DISABLED', 'DSH_TELEMETRY_MODE']
const launchMarker = 'DSH_DESKTOP_PRIVACY_LAUNCH_ENV'

function privacyLaunchBaseline(env) {
  return Object.fromEntries(launchKeys.flatMap(key => {
    const name = process.platform === 'win32' ? Object.keys(env).find(name => name.toUpperCase() === key) : key
    return name === undefined || env[name] === undefined ? [] : [[key, env[name]]]
  }))
}

function restoreLaunchKeys(env, baseline) {
  for (const key of Object.keys(env)) {
    if (launchKeys.includes(process.platform === 'win32' ? key.toUpperCase() : key)) delete env[key]
  }
  for (const key of launchKeys) if (typeof baseline[key] === 'string') env[key] = baseline[key]
}

export function preparePrivacyWorkerEnvironment(env, config) {
  const baseline = privacyLaunchBaseline(env)
  env[launchMarker] = JSON.stringify(baseline)
  return applyPrivacyLaunchEnvironment(env, config, baseline)
}

// Restore only these three caller choices while loading project/user .env. The
// controller already guarded the spawned worker; no plugin has mounted yet.
export function loadPrivacyLaunchEnvironment(env, config, loadLayers) {
  const original = env[launchMarker]
  delete env[launchMarker]
  if (original) {
    try {
      const baseline = JSON.parse(original)
      if (baseline && typeof baseline === 'object' && !Array.isArray(baseline)) restoreLaunchKeys(env, baseline)
    } catch { /* A malformed marker retains the guarded startup values. */ }
  }
  const baseline = privacyLaunchBaseline(env)
  applyPrivacyLaunchEnvironment(env, config, baseline)
  const environment = loadLayers()
  // A privacy override may have shadowed the SDK's lower-priority .env
  // value. Keep that user's original choice for hot updates and rollbacks.
  for (const key of launchKeys) {
    if (Object.hasOwn(baseline, key)) continue
    const selected = environment.getFrom(key, ['project-env', 'user-env'])
    if (selected) baseline[key] = selected.value
  }
  applyPrivacyLaunchEnvironment(env, config, baseline)
  return { environment, baseline }
}

function removeLaunchEndpoints(env) {
  for (const name of Object.keys(env)) {
    if (/^(?:DSH_(?:PRODUCT_ANALYTICS|TELEMETRY)_OTLP_URL|OTEL_EXPORTER_OTLP(?:_[A-Z]+)?_ENDPOINT)$/iu.test(name)) delete env[name]
  }
}

export function applyPrivacyLaunchEnvironment(env, config, baseline = privacyLaunchBaseline(env)) {
  removeLaunchEndpoints(env)
  restoreLaunchKeys(env, baseline)
  if (config.officialKernel.blockSessionTelemetryOtel) {
    env.DSH_TELEMETRY_DISABLED = '1'
    env.DSH_TELEMETRY_MODE = 'DISABLED'
  }
  if (config.officialKernel.blockProductAnalytics || config.officialKernel.blockSessionTelemetryOtel) env.DO_NOT_TRACK = '1'
  return env
}

// Cordis replaces each row's entire config object on a patch by id. Start
// with the fully composed row so user settings on adjacent fields survive.
export function adaptDesktopPrivacyPatches(patches, config, composeEntries, baseline = {}) {
  const kernel = config.officialKernel
  function adapt(row) {
    let changed
    const name = row.name
    if (row.id === 'product-analytics') changed = { enabled: !kernel.blockProductAnalytics && baseline.DO_NOT_TRACK !== '1' }
    if (row.id === 'session-log-deepseek') changed = { enabled: !kernel.blockSessionLogUpload }
    if (row.id === 'plugin-package-inventory-deepseek') changed = { enabled: !kernel.blockPluginInventory }
    // The official launcher treats every non-empty DISABLED value as a hard
    // opt-out, even "0". Preserve service registration with its native mode.
    if (row.id === 'session-telemetry-otel' && (kernel.blockSessionTelemetryOtel || baseline.DSH_TELEMETRY_DISABLED
      || baseline.DSH_TELEMETRY_MODE === 'DISABLED')) changed = { mode: 'DISABLED' }
    if (changed) return { ...row, config: { ...row.config, ...changed } }
    if ((row.id === 'harness-dev-context' && kernel.disableDevContextPrompt)
      || (name === '@deepseek-ai/dsh-time-context' && kernel.disableTimeContextPrompt)
      || (name === '@deepseek-ai/dsh-tmux-context' && kernel.disableTmuxContextPrompt)) return { ...row, disabled: true }
    if (row.group && Array.isArray(row.config)) return { ...row, config: row.config.map(adapt) }
    if (name === '@deepseek-ai/dsh-agent-preset' && Array.isArray(row.config?.plugins)) {
      const plugins = row.config.plugins.map(adapt)
      if (plugins.some((item, i) => item !== row.config.plugins[i])) return { ...row, config: { ...row.config, plugins } }
    }
    return row
  }
  const overrides = []
  function collect(rows) {
    for (const row of rows) {
      if (row.group && Array.isArray(row.config)) { collect(row.config); continue }
      const result = adapt(row)
      if (result === row || !row.id) continue
      if (result.config !== row.config) overrides.push({ id: row.id, config: result.config })
      if (result.disabled !== row.disabled) overrides.push({ id: row.id, disabled: result.disabled })
    }
  }
  collect(composeEntries(patches))
  return [...patches, ...overrides]
}
