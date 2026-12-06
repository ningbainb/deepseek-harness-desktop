import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { strToU8, zipSync } from 'fflate'

import { writeOrderedFileAtomic } from './atomic-write-adapter.mjs'
import { runBestEffort } from './best-effort-events.mjs'
import { isDesktopProfileName } from './desktop-profile-identity.mjs'
import { sanitizeLogLine } from './log-redaction.mjs'
import { publicRepairStatus } from './ipc.mjs'
import { STAGED_PROFILE_CONFLICT } from './profile-files.mjs'
import { isStartupPhase } from './startup-phase.mjs'
import { USER_PLUGIN_ARCHIVE_RECOVERY_CODES } from './user-plugin-archive.mjs'

export const STARTUP_DIAGNOSTICS_SCHEMA_VERSION = 1
export const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 1

const MAX_DIAGNOSTIC_STRING_LENGTH = 16_000
const MAX_LOG_LENGTH = 160_000
const MAX_ARRAY_ITEMS = 240
const MAX_OBJECT_ENTRIES = 240
const DEFAULT_COLLECTION_TIMEOUT_MS = 3_000
const COLLECTION_FAILED_SUMMARY = 'collection failed; inspect the local log for details'

const WINDOWS_USER_PATH = /[a-z]:[\\/]+users[\\/]+[^\\/\s"'`]+/giu
const POSIX_USER_PATH = /(?:\/users|\/home)\/[^/\s"'`]+/giu
const USER_CONTENT_FIELD = /(?:^|[-_.])(prompt|prompts|conversation|conversations|session|sessions|sessionhistory|session_history|toolresult|tool_result|tooloutput|tool_output|assistantresponse|assistant_response|completion|answer|answers)(?:$|[-_.])/iu
const USER_CONTENT_LOG_LINE = /(?:\b(?:prompt|session(?:\s+history)?|tool\s*(?:result|output)|conversation|assistant\s*(?:response|message)|messages?)\b\s*[:=]|"(?:prompt|messages|session(?:History)?|toolResult)"\s*:)/iu
const PRIVATE_DIAGNOSTIC_FIELD = /(?:^|[-_.])(technicaldetails|stack|stacktrace|raw|stderr|stdout|error|message|detail|cause)(?:$|[-_.])/iu
const SAFE_PLUGIN_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/iu
const SAFE_VERSION = /^v?[0-9]+(?:\.[0-9]+){0,3}(?:[-+][0-9a-z.-]+)?$/iu
const SAFE_BOOT_ID = /^[a-f0-9]{16}$/u
const SAFE_DIAGNOSTIC_CODE = /^[a-z0-9][a-z0-9._-]{0,127}$/iu
const MAX_SAFE_PID = 0x7fffffff
const PLUGIN_GRAPH_FAILURE_PHASES = new Set(['audit', 'staging', 'activated', 'after-repair'])
const STARTUP_FAILURE_CATEGORIES = new Set([
  'PROFILE_REPAIRABLE',
  'INSTALLATION_FAILURE',
  'PERMISSION_FAILURE',
  'UNKNOWN_FATAL',
])
const PLUGIN_ARCHIVE_RECOVERY_CODES = new Set([
  ...Object.values(USER_PLUGIN_ARCHIVE_RECOVERY_CODES),
  STAGED_PROFILE_CONFLICT,
])
const PLUGIN_ARCHIVE_RECOVERY_PHASES = new Set(['intent', 'archived', 'applied'])
const PLUGIN_ARCHIVE_RECOVERY_SOURCES = new Set(['legacy-profile-archive', 'staged-plugin-transaction'])
const DIAGNOSTIC_EXCLUSIONS = Object.freeze([
  'API keys, tokens, cookies, passwords, private keys, and authorization values',
  'project files, complete prompts, complete sessions, answers, and tool results',
  'usernames, real home paths, and URL credentials or sensitive query values',
])

function asErrorMessage(error) {
  return error instanceof Error ? error.message : String(error ?? 'unknown error')
}

function appendExportDiagnostic(logStore, line) {
  runBestEffort(() => logStore?.append?.(line))
}

function boundedText(value, limit = MAX_DIAGNOSTIC_STRING_LENGTH) {
  const text = String(value ?? '').replaceAll('\u0000', '')
  return text.length > limit ? `${text.slice(0, limit)}\n[truncated]` : text
}

function escapePathForExpression(value) {
  return [...String(value)].map((character) => {
    if (character === '\\' || character === '/') return '[\\\\/]'
    return character.replace(/[|\\{}()[\]^$+*?.]/gu, '\\$&')
  }).join('')
}

function normalizeRedactionRoots(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return { path: item, replacement: '<private-path>' }
      if (!item || typeof item !== 'object') return undefined
      if (typeof item.path !== 'string' || item.path.length === 0) return undefined
      return {
        path: item.path,
        replacement: typeof item.replacement === 'string' && item.replacement.length > 0
          ? item.replacement
          : '<private-path>',
      }
    })
    .filter(Boolean)
    .toSorted((left, right) => right.path.length - left.path.length)
}

function sensitiveFieldName(key) {
  const normalized = String(key).toLowerCase().replace(/[-_.]/gu, '')
  return [
    'token',
    'secret',
    'password',
    'passwd',
    'passphrase',
    'credential',
    'authorization',
    'apikey',
    'accesskey',
    'privatekey',
    'cookie',
  ].some((part) => normalized.includes(part))
}

function excludedUserContentFieldName(key) {
  return USER_CONTENT_FIELD.test(String(key))
}

function privateDiagnosticFieldName(key) {
  return PRIVATE_DIAGNOSTIC_FIELD.test(String(key))
}

function safeIdentifier(value, pattern, limit = 128) {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return pattern.test(normalized) ? normalized.slice(0, limit) : undefined
}

function stableErrorFingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16)
}

/**
 * Raw DSH output and recovery messages are intentionally never exported. Even
 * an ordinary-looking error can contain prompt, session, or tool content.
 * Preserve only the category/count so support can correlate it with the
 * user's local log without receiving that log's content.
 */
export function summarizeDiagnosticLog(value, { limit = MAX_LOG_LENGTH } = {}) {
  const categories = new Map()
  for (const line of String(value ?? '').replaceAll('\u0000', '').split(/\r?\n/u)) {
    if (!line.trim()) continue
    const category = /^\[([a-z0-9-]{1,64})\]/iu.exec(line)?.[1]?.toLowerCase()
    const key = category ?? 'unclassified'
    categories.set(key, (categories.get(key) ?? 0) + 1)
  }
  const rows = [...categories.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .slice(0, 48)
    .map(([category, count]) => `[${category}] ${count} local event(s) recorded`)
  return boundedText(rows.join('\n'), limit)
}

/** Return a data-free recovery summary; raw incident text never crosses this boundary. */
export function projectRecoveryDiagnostics(value) {
  const recovery = value?.recovery
  const profile = value?.profile
  const hasRecovery = recovery !== null && typeof recovery === 'object' && !Array.isArray(recovery)
  const hasProfile = profile !== null && typeof profile === 'object' && !Array.isArray(profile)
  if (!hasRecovery && !hasProfile) return undefined
  const current = hasRecovery ? recovery.currentIncident : undefined
  const incident = current !== null && typeof current === 'object' && !Array.isArray(current)
    ? {
        identified: current.identified === true,
        ...(safeIdentifier(current.pluginName, SAFE_PLUGIN_NAME, 256) === undefined
          ? {}
          : { pluginName: safeIdentifier(current.pluginName, SAFE_PLUGIN_NAME, 256) }),
        ...(safeIdentifier(current.loaderId, SAFE_DIAGNOSTIC_CODE, 128) === undefined
          ? {}
          : { loaderId: safeIdentifier(current.loaderId, SAFE_DIAGNOSTIC_CODE, 128) }),
        ...(safeIdentifier(current.reasonCode, SAFE_DIAGNOSTIC_CODE, 128) === undefined
          ? {}
          : { reasonCode: safeIdentifier(current.reasonCode, SAFE_DIAGNOSTIC_CODE, 128) }),
        technicalDetailsPresent: typeof current.technicalDetails === 'string' && current.technicalDetails.length > 0,
      }
    : undefined
  const dependencies = profile?.dependencies
  const enabledBundles = profile?.enabledBundles
  const dependencyNames = dependencies !== null && typeof dependencies === 'object' && !Array.isArray(dependencies)
    ? Object.keys(dependencies).filter((name) => SAFE_PLUGIN_NAME.test(name)).toSorted().slice(0, MAX_ARRAY_ITEMS)
    : []
  const bundleNames = Array.isArray(enabledBundles)
    ? enabledBundles.filter((name) => typeof name === 'string' && SAFE_PLUGIN_NAME.test(name)).toSorted().slice(0, MAX_ARRAY_ITEMS)
    : []
  return Object.freeze({
    ...(hasRecovery ? {
      safeMode: recovery.safeMode === true,
      ...(incident === undefined ? {} : { currentIncident: Object.freeze(incident) }),
      incidentCount: Array.isArray(recovery.incidents) ? Math.min(recovery.incidents.length, MAX_ARRAY_ITEMS) : 0,
      snapshotCount: Array.isArray(recovery.snapshots) ? Math.min(recovery.snapshots.length, MAX_ARRAY_ITEMS) : 0,
      disabledPluginCount: Array.isArray(recovery.disabledPlugins) ? Math.min(recovery.disabledPlugins.length, MAX_ARRAY_ITEMS) : 0,
    } : {}),
    ...(hasProfile ? { profile: Object.freeze({
      dependencyNames: Object.freeze(dependencyNames),
      enabledBundles: Object.freeze(bundleNames),
    }) } : {}),
  })
}

/** Project third-party inventory onto names, exact versions, and assessed compatibility only. */
export function projectPluginInventory(value) {
  if (!Array.isArray(value)) return undefined
  const plugins = value.slice(0, MAX_ARRAY_ITEMS).flatMap((entry) => {
    const name = safeIdentifier(entry?.name, SAFE_PLUGIN_NAME, 256)
    if (name === undefined) return []
    const compatibility = entry?.compatibility
    const status = ['compatible', 'unknown', 'incompatible', 'blocked'].includes(compatibility?.status)
      ? compatibility.status
      : 'unknown'
    const reasons = Array.isArray(compatibility?.reasons)
      ? compatibility.reasons
        .map((reason) => safeIdentifier(reason?.code, SAFE_DIAGNOSTIC_CODE, 128))
        .filter(Boolean)
        .slice(0, 16)
      : []
    const version = safeIdentifier(entry?.version, SAFE_VERSION, 128)
    return [Object.freeze({
      name,
      ...(version === undefined ? {} : { version }),
      builtIn: entry?.builtIn === true,
      managedByDesktop: entry?.managedByDesktop === true,
      enabled: entry?.enabled === true,
      compatibility: Object.freeze({ status, reasons: Object.freeze(reasons) }),
    })]
  })
  return Object.freeze(plugins)
}

/** Redact bounded logs and omit lines that can carry user conversation content. */
export function redactDiagnosticLog(value, options = {}) {
  const lines = sanitizeLogLine(value ?? '').split(/\r?\n/u)
  const safe = lines
    .filter((line) => !USER_CONTENT_LOG_LINE.test(line))
    .map((line) => redactDiagnosticPaths(line, options))
  return boundedText(safe.join('\n'), options.limit ?? MAX_LOG_LENGTH)
}

/** Remove credentials and local-account identifiers before a diagnostic leaves the device. */
export function redactDiagnosticText(value, options = {}) {
  return redactDiagnosticPaths(sanitizeLogLine(value ?? ''), options)
}

function redactDiagnosticPaths(text, { redactionRoots = [], limit = MAX_DIAGNOSTIC_STRING_LENGTH } = {}) {
  for (const root of normalizeRedactionRoots(redactionRoots)) {
    text = text.replace(new RegExp(escapePathForExpression(root.path), 'giu'), root.replacement)
  }
  return boundedText(
    text
      .replace(WINDOWS_USER_PATH, '%USERPROFILE%')
      .replace(POSIX_USER_PATH, '~'),
    limit,
  )
}

/** Produce a bounded JSON-safe diagnostic value without credentials or recursive data. */
export function redactDiagnosticValue(value, options = {}, state = { seen: new WeakSet(), depth: 0 }) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return redactDiagnosticText(value, options)
  if (typeof value === 'bigint') return `${String(value)}n`
  if (typeof value === 'undefined') return undefined
  if (typeof value === 'function' || typeof value === 'symbol') return `[${typeof value}]`
  if (value instanceof Error) {
    return Object.freeze({ name: 'Error', detail: '[excluded error detail]' })
  }
  if (state.depth >= 10) return '[truncated: nested diagnostic value]'
  if (typeof value !== 'object') return redactDiagnosticText(value, options)
  if (state.seen.has(value)) return '[circular diagnostic value]'
  state.seen.add(value)

  if (Array.isArray(value)) {
    const output = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => redactDiagnosticValue(item, options, { ...state, depth: state.depth + 1 }))
    if (value.length > MAX_ARRAY_ITEMS) output.push(`[truncated: ${value.length - MAX_ARRAY_ITEMS} items]`)
    return output
  }

  const output = {}
  let entries
  try {
    entries = Object.entries(value)
  } catch {
    return '[unavailable diagnostic value]'
  }
  for (const [index, [key, item]] of entries.entries()) {
    if (index >= MAX_OBJECT_ENTRIES) {
      output.__truncated = `${entries.length - MAX_OBJECT_ENTRIES} entries omitted`
      break
    }
    const safeKey = redactDiagnosticText(key, { ...options, limit: 256 })
    output[safeKey] = sensitiveFieldName(key)
      ? '[redacted]'
      : excludedUserContentFieldName(key) || privateDiagnosticFieldName(key)
        ? '[excluded user content]'
        : redactDiagnosticValue(item, options, { ...state, depth: state.depth + 1 })
  }
  return output
}

function currentRuntimeSummary(controller) {
  const status = controller?.status
  return {
    state: typeof status?.state === 'string' ? status.state : 'unknown',
    // The phase the runtime was actually in when the export was taken. A hang
    // that is still open reports the phase it is stuck in, which is the whole
    // point of exporting it.
    ...(isStartupPhase(status?.phase) ? { phase: status.phase } : {}),
    ...(Number.isInteger(status?.pid) && status.pid > 0 && status.pid <= MAX_SAFE_PID ? { pid: status.pid } : {}),
    ...(typeof status?.error === 'string' && status.error.length > 0
      ? { errorPresent: true, errorFingerprint: stableErrorFingerprint(status.error) }
      : {}),
    restartAttempt: Number.isInteger(status?.restartAttempt) ? Math.max(0, status.restartAttempt) : 0,
    ...(status?.restartBlocked === 'repeated-crash' ? { restartBlocked: status.restartBlocked } : {}),
  }
}

function projectSessionRecovery(value) {
  const skipped = value !== null && typeof value === 'object' && !Array.isArray(value)
    && Number.isSafeInteger(value.skipped) && value.skipped > 0
    ? Math.min(value.skipped, 1_000_000)
    : 0
  const recovered = value !== null && typeof value === 'object' && !Array.isArray(value)
    && Number.isSafeInteger(value.recovered) && value.recovered > 0
    ? Math.min(value.recovered, 1_000_000)
    : 0
  return Object.freeze({
    skipped,
    recovered,
    ...(skipped === 0 ? {} : {
      kind: 'corrupt-zstd-header',
      originalFilesPreserved: true,
    }),
    ...(recovered === 0 ? {} : {
      recoveredKind: 'plaintext-zstd-mismatch',
      originalBackupsPreserved: true,
    }),
  })
}

function projectStartupAttempt(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const bootId = safeIdentifier(value.bootId, SAFE_BOOT_ID, 16)
  const trimmedProfileName = typeof value.profileName === 'string' ? value.profileName.trim() : undefined
  const profileName = isDesktopProfileName(trimmedProfileName) ? trimmedProfileName : undefined
  const phase = ['full', 'full-repaired', 'builtins'].includes(value.phase) ? value.phase : undefined
  const event = ['started', 'failed', 'ready'].includes(value.event) ? value.event : undefined
  const failureCategory = STARTUP_FAILURE_CATEGORIES.has(value.failureCategory)
    ? value.failureCategory
    : undefined
  const startupAttempt = Number.isInteger(value.startupAttempt)
    ? Math.max(0, Math.min(value.startupAttempt, 100))
    : undefined
  const directAttempt = Number.isInteger(value.directAttempt)
    ? Math.max(0, Math.min(value.directAttempt, 100))
    : undefined
  const runtimePid = Number.isInteger(value.runtimePid) && value.runtimePid > 0 && value.runtimePid <= MAX_SAFE_PID
    ? value.runtimePid
    : undefined
  const durationMs = Number.isFinite(value.durationMs)
    ? Math.max(0, Math.min(Math.round(value.durationMs), 600_000))
    : undefined
  if (bootId === undefined && profileName === undefined && startupAttempt === undefined && directAttempt === undefined) {
    return undefined
  }
  return Object.freeze({
    ...(bootId === undefined ? {} : { bootId }),
    ...(startupAttempt === undefined ? {} : { startupAttempt }),
    ...(directAttempt === undefined ? {} : { directAttempt }),
    ...(profileName === undefined ? {} : { profileName }),
    ...(runtimePid === undefined ? {} : { runtimePid }),
    ...(phase === undefined ? {} : { phase }),
    ...(event === undefined ? {} : { event }),
    ...(failureCategory === undefined ? {} : { failureCategory }),
    ...(durationMs === undefined ? {} : { durationMs }),
  })
}

function projectPluginGraphFailure(value) {
  if (!PLUGIN_GRAPH_FAILURE_PHASES.has(value?.phase)) return undefined
  const code = safeIdentifier(value.code, SAFE_DIAGNOSTIC_CODE)
  const packageName = safeIdentifier(value.packageName, SAFE_PLUGIN_NAME, 214)
  if (code === undefined || packageName === undefined) return undefined
  const filesystemCode = safeIdentifier(value.filesystemCode, SAFE_DIAGNOSTIC_CODE)
  return {
    phase: value.phase,
    code,
    packageName,
    ...(filesystemCode === undefined ? {} : { filesystemCode }),
  }
}

function projectPluginArchiveRecovery(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value.blocked !== true) {
    return undefined
  }
  const code = PLUGIN_ARCHIVE_RECOVERY_CODES.has(value.code) ? value.code : undefined
  if (code === undefined) return undefined
  const transactionPhase = PLUGIN_ARCHIVE_RECOVERY_PHASES.has(value.phase) ? value.phase : 'unknown'
  const source = PLUGIN_ARCHIVE_RECOVERY_SOURCES.has(value.source) ? value.source : 'unknown'
  return Object.freeze({
    status: 'blocked',
    stage: 'plugin-archive-recovery',
    code,
    transactionPhase,
    source,
    userDataPreserved: true,
  })
}

function boundedTimeout(operation, source, {
  timeoutMs,
  schedule,
  cancelSchedule,
  issues,
}) {
  if (typeof operation !== 'function') return Promise.resolve(undefined)
  const controller = new AbortController()
  const work = Promise.resolve().then(() => operation(controller.signal)).then(
    value => ({ status: 'fulfilled', value }),
    () => ({ status: 'rejected' }),
  )
  // A collector may remain queued behind recovery work. It must not make the
  // only recovery path (exporting a support file) hang with it.
  let timer
  const timeout = new Promise((resolve) => {
    timer = schedule(() => resolve({ status: 'timed-out' }), timeoutMs)
  })
  return Promise.race([work, timeout]).then((result) => {
    cancelSchedule(timer)
    if (result.status === 'timed-out') {
      controller.abort()
      issues.push({ source, summary: `collection timed out after ${timeoutMs}ms` })
      return undefined
    }
    if (result.status === 'rejected') {
      issues.push({ source, summary: COLLECTION_FAILED_SUMMARY })
      return undefined
    }
    return result.value
  })
}

/** Gather the startup state independently so one broken subsystem cannot block export. */
export async function collectStartupDiagnostics({
  application = {},
  controller,
  pluginRecovery,
  pluginManager,
  pluginArchiveRecovery,
  pluginGraphFailure,
  logStore,
  now = () => new Date(),
  redactionRoots = [],
  collectionTimeoutMs = DEFAULT_COLLECTION_TIMEOUT_MS,
  schedule = setTimeout,
  cancelSchedule = clearTimeout,
  taskSummary,
  schedulerSummary,
  updateChannel,
  installation,
  network,
  runtimeSupport,
  patchAssessment,
  migration,
  repairIncidentStore,
  sessionRecovery,
  startupAttempt,
} = {}) {
  const timeoutMs = Number.isInteger(collectionTimeoutMs) && collectionTimeoutMs > 0
    ? collectionTimeoutMs
    : DEFAULT_COLLECTION_TIMEOUT_MS
  const redactionOptions = { redactionRoots }
  const collectionIssues = []
  const [recovery, profile, inventory, recentRuntimeLog, repairIncident] = await Promise.all([
    boundedTimeout(
      typeof pluginRecovery?.readDiagnosticState === 'function'
        ? signal => pluginRecovery.readDiagnosticState({ signal })
        : undefined,
      'plugin-recovery-state',
      { timeoutMs, schedule, cancelSchedule, issues: collectionIssues },
    ),
    boundedTimeout(
      typeof pluginRecovery?.readDiagnosticProfile === 'function'
        ? signal => pluginRecovery.readDiagnosticProfile({ signal })
        : undefined,
      'plugin-recovery-profile',
      { timeoutMs, schedule, cancelSchedule, issues: collectionIssues },
    ),
    boundedTimeout(
      typeof pluginManager?.inventory === 'function' ? signal => pluginManager.inventory({ refreshLock: false, signal }) : undefined,
      'plugin-inventory',
      { timeoutMs, schedule, cancelSchedule, issues: collectionIssues },
    ),
    boundedTimeout(
      typeof logStore?.tail === 'function' ? signal => logStore.tail(600, { signal }) : undefined,
      'runtime-log',
      { timeoutMs, schedule, cancelSchedule, issues: collectionIssues },
    ),
    boundedTimeout(
      typeof repairIncidentStore?.latest === 'function' ? () => repairIncidentStore.latest() : undefined,
      'repair-incident',
      { timeoutMs, schedule, cancelSchedule, issues: collectionIssues },
    ),
  ])
  const startupAttemptSummary = projectStartupAttempt(startupAttempt)
  const pluginArchiveRecoverySummary = projectPluginArchiveRecovery(pluginArchiveRecovery)
  const pluginGraphFailureSummary = projectPluginGraphFailure(pluginGraphFailure)
  // The real phase history: what ran, in what order, how long each phase took
  // and how it ended. It lives in memory, so this is synchronous, and a
  // failure here must never turn a completed export into an error.
  let startupPhases
  try {
    startupPhases = typeof controller?.getStartupPhases === 'function'
      ? controller.getStartupPhases()
      : undefined
  } catch {
    startupPhases = undefined
  }
  const generatedAt = now()
  const document = {
    schemaVersion: STARTUP_DIAGNOSTICS_SCHEMA_VERSION,
    generatedAt: generatedAt instanceof Date && Number.isFinite(generatedAt.valueOf())
      ? generatedAt.toISOString()
      : new Date().toISOString(),
    application: {
      productName: application.productName,
      version: application.version,
      platform: application.platform,
      arch: application.arch,
      osRelease: application.osRelease,
      runtimeVersion: application.runtimeVersion,
    },
    runtime: currentRuntimeSummary(controller),
    startup: {
      ...(startupAttemptSummary === undefined
        ? {}
        : { attempt: startupAttemptSummary }),
      // Answers "where did it hang" from the export alone: every phase with
      // its duration and outcome. Carries no tokens, paths or message text.
      ...(startupPhases === undefined ? {} : { phases: startupPhases }),
    },
    recovery: projectRecoveryDiagnostics({ recovery, profile }),
    ...(pluginArchiveRecoverySummary === undefined
      ? {}
      : { pluginArchiveRecovery: pluginArchiveRecoverySummary }),
    ...(pluginGraphFailureSummary === undefined ? {} : { pluginGraphFailure: pluginGraphFailureSummary }),
    sessionRecovery: projectSessionRecovery(sessionRecovery),
    plugins: projectPluginInventory(inventory),
    taskScheduler: {
      tasks: taskSummary,
      scheduler: schedulerSummary,
    },
    update: { channel: updateChannel },
    ...(network === undefined ? {} : { network }),
    installation,
    runtimeSupport,
    patchAssessment,
    migration,
    repair: publicRepairStatus(repairIncident),
    collectionIssues,
  }
  const redacted = redactDiagnosticValue(document, redactionOptions)
  if (typeof recentRuntimeLog === 'string' && redacted?.startup && typeof redacted.startup === 'object') {
    redacted.startup.recentRuntimeLog = summarizeDiagnosticLog(recentRuntimeLog, { limit: MAX_LOG_LENGTH })
  }
  return redacted
}

function diagnosticFilenameStamp(now) {
  const date = now instanceof Date && Number.isFinite(now.valueOf()) ? now : new Date()
  return date.toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-')
}

export function startupDiagnosticsFilename(now = new Date()) {
  return `dsh-startup-diagnostics-${diagnosticFilenameStamp(now)}.json`
}

export function diagnosticBundleFilename(now = new Date()) {
  return `dsh-diagnostics-${diagnosticFilenameStamp(now)}.zip`
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** Build a user-initiated, local-only diagnostic archive without serializing raw collectors. */
export function createDiagnosticBundle({ diagnostics, now = () => new Date() } = {}) {
  if (diagnostics === null || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) {
    throw new TypeError('diagnostic bundle requires a diagnostic object')
  }
  const generatedAt = now()
  const generatedAtIso = generatedAt instanceof Date && Number.isFinite(generatedAt.valueOf())
    ? generatedAt.toISOString()
    : new Date().toISOString()
  const redacted = redactDiagnosticValue(diagnostics)
  const diagnosticsText = `${JSON.stringify(redacted, null, 2)}\n`
  const files = Object.freeze({ 'diagnostics.json': diagnosticsText })
  const manifest = Object.freeze({
    schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    kind: 'dsh-diagnostic-bundle',
    generatedAt: generatedAtIso,
    userInitiated: true,
    automaticUpload: false,
    files: Object.freeze(Object.entries(files).map(([name, content]) => Object.freeze({
      name,
      size: Buffer.byteLength(content),
      sha256: sha256(content),
    }))),
    exclusions: [...DIAGNOSTIC_EXCLUSIONS],
  })
  return Object.freeze({ diagnostics: redacted, manifest, files })
}

/** Serialize the bounded bundle either as a portable JSON envelope or a ZIP with manifest and hashes. */
export function serializeDiagnosticBundle(bundle, { format = 'json' } = {}) {
  if (!bundle || typeof bundle !== 'object' || !bundle.manifest || !bundle.files) {
    throw new TypeError('diagnostic bundle is invalid')
  }
  const manifestText = `${JSON.stringify(bundle.manifest, null, 2)}\n`
  if (format === 'json') {
    return `${JSON.stringify({ manifest: bundle.manifest, diagnostics: bundle.diagnostics }, null, 2)}\n`
  }
  if (format === 'zip') {
    return Buffer.from(zipSync({
      'manifest.json': strToU8(manifestText),
      ...Object.fromEntries(Object.entries(bundle.files).map(([name, content]) => [name, strToU8(content)])),
    }, { level: 6 }))
  }
  throw new TypeError('diagnostic bundle format is invalid')
}

/** Atomically replace an explicitly selected export path, preserving it on failure. */
export async function writeStartupDiagnostics(path, content) {
  if (typeof path !== 'string' || path.length === 0) throw new TypeError('diagnostic export path is required')
  await writeOrderedFileAtomic(path, content)
}

export async function writeDiagnosticBundle(path, bundle, { writeDiagnostics = writeStartupDiagnostics } = {}) {
  const format = /\.zip$/iu.test(path) ? 'zip' : 'json'
  return writeDiagnostics(path, serializeDiagnosticBundle(bundle, { format }))
}

async function confirmDiagnosticContents(dialog, getWindow, manifest) {
  if (typeof dialog?.showMessageBox !== 'function') return true
  const summary = manifest.files.map((file) => `${file.name} (${file.size} bytes)`).join('\n')
  const result = await dialog.showMessageBox(getWindow(), {
    type: 'info',
    title: '确认导出脱敏诊断包',
    message: '将仅保存以下脱敏诊断信息到你选择的位置。不会自动上传。',
    detail: `${summary}\n\n不会包含：${manifest.exclusions.join('；')}`,
    buttons: ['取消', '导出'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  })
  return result?.response === 1
}

/** Ask the user for a destination, then export a privacy-redacted startup diagnostic package. */
export async function exportStartupDiagnostics({
  dialog,
  getWindow = () => undefined,
  downloadsDirectory,
  logStore,
  now = () => new Date(),
  writeDiagnostics = writeStartupDiagnostics,
  ...collectOptions
} = {}) {
  if (typeof dialog?.showSaveDialog !== 'function') {
    throw new Error('diagnostic export is unavailable')
  }
  const defaultName = diagnosticBundleFilename(now())
  let result
  try {
    result = await dialog.showSaveDialog(getWindow(), {
      title: '导出启动诊断日志',
      buttonLabel: '导出',
      defaultPath: typeof downloadsDirectory === 'string' && downloadsDirectory.length > 0
        ? join(downloadsDirectory, defaultName)
        : defaultName,
      filters: [
        { name: 'DSH diagnostic archive', extensions: ['zip'] },
        { name: 'DSH diagnostic JSON', extensions: ['json'] },
      ],
      showOverwriteConfirmation: true,
    })
  } catch (error) {
    const message = redactDiagnosticText(asErrorMessage(error), { redactionRoots: collectOptions.redactionRoots })
    appendExportDiagnostic(logStore, `[diagnostics] startup diagnostic save dialog failed: ${message}`)
    throw new Error('无法打开诊断日志保存窗口。请稍后重试。')
  }
  if (result?.canceled || typeof result?.filePath !== 'string' || result.filePath.length === 0) {
    return Object.freeze({ canceled: true })
  }
  try {
    const diagnostics = await collectStartupDiagnostics({ ...collectOptions, logStore, now })
    const bundle = createDiagnosticBundle({ diagnostics, now })
    if (!await confirmDiagnosticContents(dialog, getWindow, bundle.manifest)) {
      return Object.freeze({ canceled: true })
    }
    await writeDiagnosticBundle(result.filePath, bundle, { writeDiagnostics })
    appendExportDiagnostic(logStore, '[diagnostics] startup diagnostic package exported')
    return Object.freeze({ canceled: false, exported: true })
  } catch (error) {
    const message = redactDiagnosticText(asErrorMessage(error), { redactionRoots: collectOptions.redactionRoots })
    appendExportDiagnostic(logStore, `[diagnostics] startup diagnostic export failed: ${message}`)
    throw new Error('无法导出诊断日志。请重新选择一个可写入的位置。')
  }
}
