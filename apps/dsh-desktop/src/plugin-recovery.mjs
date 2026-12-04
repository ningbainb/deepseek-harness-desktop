import { readFileIfPresent } from './read-file-if-present.mjs'
import { runOrderedFileOperation, withWritableFileLock, writeJsonAtomic } from './atomic-write-adapter.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { PLUGIN_PACKAGE_MANIFEST_READ_ERROR } from './extensions/plugins.mjs'
import { emitBestEffort, runBestEffort } from './best-effort-events.mjs'
import { readPublishedProfileSnapshot, RestoreProfileConflict } from './profile-files.mjs'

const STATE_VERSION = 1
const RECOVERY_POLICY_VERSION = 4
const LEGACY_FALSE_POSITIVE_POLICY_VERSION = 2
const MAX_INCIDENTS = 20
const MAX_TECHNICAL_DETAILS = 8_000
const MAX_RECOVERY_CANDIDATES = 48
const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u

const HOST_STARTUP_FAILURE = /(?:\bEADDRINUSE\b|\blisten\b[^\r\n]{0,160}\b(?:127\.0\.0\.1|localhost|::1)\b|\bport\s+\d{2,5}\s+(?:is\s+)?(?:already\s+)?(?:in\s+use|occupied)\b|\b(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b[^\r\n]{0,160}(?:-windowstyle|\bwindowstyle\b|\bhidden\b|\bencodedcommand\b)|\bWindows\s+code\s+0xFFFFFFFF\b|\bsigned\s+-1\b|\bcode\s*(?:=|:)?\s*-1\b|\b4294967295\b|\b-WindowStyle\b|\bruntime integrity\b|\bapp\.asar\b)/iu
// Only Desktop/runtime executable lookup failures are host faults. A blanket
// `spawn … ENOENT` rule masks community bundles that launch a missing helper
// and then fail during bootstrap.
const KNOWN_HOST_SPAWN_FAILURE = /\b(?:spawn|createprocess)\b[^\r\n]{0,160}\b(?:git(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?|node(?:\.exe)?|electron(?:\.exe)?|pnpm(?:\.cmd|\.exe)?)\b[^\r\n]{0,160}\b(?:ENOENT|EACCES|EPERM)\b/iu
const UNKNOWN_PROCESS_SPAWN_FAILURE = /\b(?:spawn|createprocess)\b[^\r\n]{0,160}\b(?:ENOENT|EACCES|EPERM)\b/iu
const PLUGIN_BOOTSTRAP_FAILURE = /(?:did not become ready|tim(?:ed|e)[ -]?out|exited before readiness|failed to (?:import|load)|\b(?:plugin|bundle|loader|cordis|patch|module)\b)/iu
// Crashpad's NotConnectedToHandler termination code means the runtime died at
// process level before it could attribute the fault to a loader. Keep this
// deliberately narrow: an arbitrary non-zero exit is not evidence against a
// user's profile and must not trigger automatic isolation.
const CRASHPAD_UNATTRIBUTED_PROCESS_FAILURE = /(?:\bcrashpad\b[^\r\n]{0,240}\bnot[\s_-]*connected\b|\bnot[\s_-]*connected[\s_-]*to[\s_-]*(?:the[\s_-]*)?handler\b|\b0x0*ffff7003\b)/iu

function asMessage(value) {
  return String(value ?? '').slice(-MAX_TECHNICAL_DETAILS)
}

function recoveryCandidates(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value
    .filter((name) => typeof name === 'string' && name.trim().length > 0)
    .map((name) => name.trim().slice(0, 256)))].toSorted().slice(0, MAX_RECOVERY_CANDIDATES)
}

/**
 * A generic early crash should not be blamed on third-party plugins merely
 * because some are installed. In particular, port contention and the known
 * Windows GUI/PowerShell launcher failure need their own repair path. For a
 * plugin-shaped startup failure, though, an intact profile manifest gives us a
 * reversible last resort even when inspecting a package's own manifest fails.
 */
export function isHostStartupFailure(rawText) {
  const technicalDetails = asMessage(rawText)
  return HOST_STARTUP_FAILURE.test(technicalDetails) || KNOWN_HOST_SPAWN_FAILURE.test(technicalDetails)
}

export function isPluginBootstrapFailure(rawText) {
  const technicalDetails = asMessage(rawText)
  return !isHostStartupFailure(technicalDetails)
    && (PLUGIN_BOOTSTRAP_FAILURE.test(technicalDetails) || UNKNOWN_PROCESS_SPAWN_FAILURE.test(technicalDetails))
}

/**
 * Crashpad's handler-disconnect termination is the one unattributed native
 * crash where a reversible user-profile retry is justified. Host signatures
 * remain authoritative even when a Crashpad line happens to be nearby.
 */
export function isCrashpadUnattributedProcessFailure(rawText) {
  const technicalDetails = asMessage(rawText)
  return !isHostStartupFailure(technicalDetails) && CRASHPAD_UNATTRIBUTED_PROCESS_FAILURE.test(technicalDetails)
}

export function shouldAutomaticallyEnterSafeMode(rawText, { candidatePlugins = [] } = {}) {
  return recoveryCandidates(candidatePlugins).length > 0
    && (isPluginBootstrapFailure(rawText) || isCrashpadUnattributedProcessFailure(rawText))
}

/** A tagged package-manifest read failure is safe to recover before runtime startup. */
export function isPluginPackageInspectionFailure(error) {
  return error?.code === PLUGIN_PACKAGE_MANIFEST_READ_ERROR
}

function packagePattern(name) {
  return name
    .split('/')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('[\\\\/]')
}

function attributedActivePlugin(text, activePlugins) {
  return [...activePlugins]
    .sort((left, right) => right.length - left.length)
    .find((name) => new RegExp(
      `(?:imported from|\\bat\\s+)[^\\r\\n]*node_modules[\\\\/]${packagePattern(name)}(?:[\\\\/]|$)`,
      'iu',
    ).test(text))
}

function explicitPlugin(text) {
  const patterns = [
    /failed to import loader entry\s+[^\s(]+\s+\((@?[a-z0-9_.-]+\/[a-z0-9_.-]+|[a-z0-9_.-]+)\)/iu,
    /failed to load (?:plugin|bundle)\s+["']?(@?[a-z0-9_.-]+\/[a-z0-9_.-]+|[a-z0-9_.-]+)/iu,
    /(?:failed|error|unable|could not)[^\r\n]{0,80}\bplugin\s+["'](@?[a-z0-9_.-]+\/[a-z0-9_.-]+|[a-z0-9_.-]+)["']/iu,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match) return match[1]
  }
  return undefined
}

function loaderId(text) {
  return /failed to import loader entry\s+([^\s(]+)/iu.exec(text)?.[1]
}

function conflictSubject(text) {
  return /\b([a-z][a-z0-9_.-]{2,80})\b\s+(?=(?:duplicate|already (?:exists|registered)|conflict))/iu.exec(text)?.[1]
    ?? /(?:duplicate|already (?:exists|registered)|conflict)[^\n]{0,80}\b([a-z][a-z0-9_.-]{2,80})\b/iu.exec(text)?.[1]
}

export function classifyPluginFailure(rawText, {
  activePlugins = [],
  protectedPlugins = [],
} = {}) {
  const technicalDetails = asMessage(rawText)
  // A later host failure is more reliable than a plugin name printed earlier
  // in the same bounded log window.  Never mutate a user profile for a port,
  // launcher, integrity, or permission failure.
  if (isHostStartupFailure(technicalDetails)) {
    return Object.freeze({
      identified: false,
      reasonCode: 'unknown',
      summary: '运行环境启动失败，已保留插件配置',
      technicalDetails,
    })
  }
  const active = new Set(activePlugins.filter((name) => typeof name === 'string'))
  const protectedSet = new Set(protectedPlugins.filter((name) => typeof name === 'string'))
  const explicit = explicitPlugin(technicalDetails)
  const pluginName = explicit && active.has(explicit)
    ? explicit
    : attributedActivePlugin(technicalDetails, active)
  if (!pluginName || protectedSet.has(pluginName)) {
    return Object.freeze({
      identified: false,
      reasonCode: 'unknown',
      summary: '未能可靠定位故障插件，可进入安全模式继续使用',
      technicalDetails,
    })
  }

  const missing = /Cannot find (?:package|module)\s+["']([^"']+)["']/iu.exec(technicalDetails)?.[1]
  const conflict = /duplicate|already (?:exists|registered)|conflict/iu.test(technicalDetails)
  const incompatible = /incompatible|unsupported|does not satisfy|version mismatch/iu.test(technicalDetails)
  let reasonCode = 'load-failed'
  let summary = `插件 ${pluginName} 加载失败`
  if (missing) {
    reasonCode = 'missing-dependency'
    summary = `插件 ${pluginName} 缺少依赖 ${missing}`
  } else if (conflict) {
    reasonCode = 'capability-conflict'
    const subject = conflictSubject(technicalDetails)
    summary = subject
      ? `插件 ${pluginName} 与其他插件重复提供 ${subject} 功能`
      : `插件 ${pluginName} 与其他插件存在功能冲突`
  } else if (incompatible) {
    reasonCode = 'incompatible'
    summary = `插件 ${pluginName} 与当前桌面版不兼容`
  }
  return Object.freeze({
    identified: true,
    pluginName,
    loaderId: loaderId(technicalDetails),
    reasonCode,
    summary,
    technicalDetails,
  })
}

function defaultState() {
  return {
    version: STATE_VERSION,
    policyVersion: RECOVERY_POLICY_VERSION,
    safeMode: false,
    snapshots: [],
    incidents: [],
    disabledDependencies: {},
    currentIncidentId: undefined,
  }
}

function snapshotHash(manifest, lock) {
  return createHash('sha256').update(manifest).update('\0').update(lock ?? '').digest('hex')
}

function publicIncident(incident) {
  if (!incident) return undefined
  return {
    id: incident.id,
    createdAt: incident.createdAt,
    identified: incident.identified === true,
    pluginName: incident.pluginName,
    loaderId: incident.loaderId,
    reasonCode: incident.reasonCode,
    summary: incident.summary,
    technicalDetails: incident.technicalDetails,
    candidatePlugins: Object.freeze(recoveryCandidates(incident.candidatePlugins)),
    resolution: incident.resolution,
  }
}

function publicRecoveryState(state) {
  const current = state.incidents.find((item) => item.id === state.currentIncidentId)
  return Object.freeze({
    safeMode: state.safeMode === true,
    currentIncident: publicIncident(current),
    incidents: Object.freeze(state.incidents.map(publicIncident)),
    disabledPlugins: Object.freeze(Object.keys(state.disabledDependencies ?? {}).toSorted()),
    snapshots: Object.freeze(state.snapshots.map(({ id, createdAt, kind, label }) => ({ id, createdAt, kind, label }))),
  })
}

function recoveryPlan(state) {
  const incident = state.incidents.find(item => item.id === state.currentIncidentId)
  return Object.freeze({
    safeMode: state.safeMode === true,
    incidentId: state.currentIncidentId,
    incidentResolution: incident?.resolution,
    disabledDependencies: Object.freeze({ ...(state.disabledDependencies ?? {}) }),
  })
}

class SnapshotIntegrityError extends Error {}

export class PluginRecoveryStore extends EventEmitter {
  constructor({
    profileDir,
    stateDir,
    builtInBundles = [],
    maxSnapshots = 3,
    now = () => new Date(),
    onLockCleanupError,
  }) {
    super()
    if (!profileDir || !stateDir) throw new TypeError('profileDir and stateDir are required')
    this.profileDir = profileDir
    this.stateDir = stateDir
    this.snapshotsDir = join(stateDir, 'snapshots')
    this.statePath = join(stateDir, 'state.json')
    this.builtInBundles = new Set(builtInBundles)
    this.maxSnapshots = maxSnapshots
    this.now = now
    this.onLockCleanupError = onLockCleanupError
  }

  async #readState(path, { writerLockHeld = false, repairCorruption = true, signal } = {}) {
    const source = await readFileIfPresent(path, { encoding: 'utf8', signal })
    if (source === undefined) return defaultState()
    try {
      const parsed = JSON.parse(source)
      if (parsed?.version !== STATE_VERSION || !Array.isArray(parsed.snapshots) || !Array.isArray(parsed.incidents)) {
        throw new Error('unsupported plugin recovery state')
      }
      return {
        ...defaultState(),
        ...parsed,
        policyVersion: Number.isInteger(parsed.policyVersion) ? parsed.policyVersion : 1,
      }
    } catch (error) {
      if (!repairCorruption) throw error
      // Recovery changes the directory. Re-read after acquiring the writer lock
      // so we never quarantine a valid replacement committed since this read.
      if (!writerLockHeld) {
        return withWritableFileLock(path, () => this.#readState(path, { writerLockHeld: true }), {
          onLockCleanupError: this.onLockCleanupError,
        })
      }
      const preserved = join(dirname(path), `state.corrupt-${Date.now()}-${randomUUID()}.json`)
      await rename(path, preserved)
      return defaultState()
    }
  }

  #readCommitted(select) {
    // Atomic replacement lets status readers see complete state without creating
    // writer locks during shutdown. Keep their order relative to local mutations.
    return runOrderedFileOperation(this.statePath, async path => select(await this.#readState(path)))
  }

  #transaction(perform, alreadyCurrent) {
    return runOrderedFileOperation(this.statePath, async path => {
      if (alreadyCurrent && alreadyCurrent(await this.#readState(path))) return undefined
      let published
      try {
        return await withWritableFileLock(path, async () => {
          const state = await this.#readState(path, { writerLockHeld: true })
          return perform(state, async () => {
            await writeJsonAtomic(path, state)
            published = state
          })
        }, {
          isCommitted: () => published !== undefined,
          onLockCleanupError: this.onLockCleanupError,
        })
      } finally {
        if (published) runBestEffort(() => emitBestEffort(this, 'change', [publicRecoveryState(published)]))
      }
    })
  }

  #snapshotDirectory(id) {
    if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) throw new TypeError('invalid plugin recovery snapshot ID')
    const root = resolve(this.snapshotsDir)
    const directory = resolve(root, id)
    if (dirname(directory) !== root) throw new TypeError('invalid plugin recovery snapshot directory')
    return directory
  }

  async #readSnapshot(snapshot) {
    const directory = this.#snapshotDirectory(snapshot.id)
    const manifest = await readFile(join(directory, 'package.json'), 'utf8')
    const lock = snapshot.hasLock ? await readFile(join(directory, 'pnpm-lock.yaml'), 'utf8') : undefined
    if (snapshot.hash !== undefined && snapshotHash(manifest, lock) !== snapshot.hash) {
      throw new SnapshotIntegrityError('plugin recovery snapshot contents do not match its recorded checksum')
    }
    return Object.freeze({ manifest, lock })
  }

  getState() {
    return this.#readCommitted(publicRecoveryState)
  }

  getLegacyAutoSafeModeRepair() {
    return this.#transaction(async (state, save) => {
      // Only Desktop releases before policy v2 entered safe mode for every
      // unknown timeout. Policy v3 deliberately recovers plugin-shaped
      // unknown failures, so do not undo a v2/v3 recovery on upgrade.
      if (state.policyVersion >= LEGACY_FALSE_POSITIVE_POLICY_VERSION) {
        if (state.policyVersion !== RECOVERY_POLICY_VERSION) {
          state.policyVersion = RECOVERY_POLICY_VERSION
          await save()
        }
        return undefined
      }
      const incident = state.incidents.find((item) => item.id === state.currentIncidentId)
      const legacyUnknownTimeout = state.safeMode === true
        && incident?.identified !== true
        && incident?.resolution === 'safe-mode-auto'
        && /(?:did not become ready within\s*120000\s*ms|runtime\s*120\s*(?:s|秒)[^\r\n]*(?:not ready|未就绪))/iu.test(
          String(incident?.technicalDetails ?? ''),
        )
      if (!legacyUnknownTimeout) {
        state.policyVersion = RECOVERY_POLICY_VERSION
        await save()
        return undefined
      }
      return recoveryPlan(state)
    }, state => state.policyVersion === RECOVERY_POLICY_VERSION)
  }

  completeLegacyAutoSafeModeRepair({ repair, success, restoredPlugins = [], error } = {}) {
    return this.#transaction(async (state, save) => {
      const incident = state.incidents.find((item) => item.id === state.currentIncidentId)
      if (incident?.resolution !== 'safe-mode-auto'
        || state.safeMode !== true || state.policyVersion >= LEGACY_FALSE_POSITIVE_POLICY_VERSION
        || !isDeepStrictEqual(recoveryPlan(state), repair)) return false
      state.policyVersion = RECOVERY_POLICY_VERSION
      if (success === true) {
        state.safeMode = false
        state.disabledDependencies = {}
        if (incident) incident.resolution = 'legacy-false-positive-repaired'
      }
      state.lastRepair = {
        at: this.now().toISOString(),
        success: success === true,
        restoredPlugins: [...new Set(restoredPlugins.filter((name) => typeof name === 'string'))].toSorted(),
        ...(success === true ? {} : { error: asMessage(error) }),
      }
      await save()
      return success === true
    })
  }

  getDisabledDependencies() {
    return this.#readCommitted(state => Object.freeze({ ...(state.disabledDependencies ?? {}) }))
  }

  getRecoveryPlan() {
    return this.#readCommitted(recoveryPlan)
  }

  completeRestore(plan, resolution) {
    return this.#transaction(async (state, save) => {
      if (!isDeepStrictEqual(recoveryPlan(state), plan)) throw new Error('plugin recovery state changed during restore')
      state.safeMode = false
      state.disabledDependencies = {}
      if (resolution !== undefined) {
        state.policyVersion = RECOVERY_POLICY_VERSION
        const incident = state.incidents.find(item => item.id === state.currentIncidentId)
        if (incident) incident.resolution = resolution
      }
      await save()
    })
  }

  captureSnapshot({ kind = 'manual', label = 'Profile 配置' } = {}) {
    return this.#transaction(async (state, save) => {
      const { manifest, lock } = await readPublishedProfileSnapshot(this.profileDir)
      const hash = snapshotHash(manifest, lock)
      const hasLock = lock !== undefined
      const existing = state.snapshots.find(item => item.hash === hash && Boolean(item.hasLock) === hasLock)
      if (existing) {
        try {
          await this.#readSnapshot(existing)
          return { ...existing }
        } catch (error) {
          if (!(error instanceof SnapshotIntegrityError) && error?.code !== 'ENOENT') throw error
        }
      }

      const id = `${Date.now()}-${randomUUID().slice(0, 8)}`
      const directory = this.#snapshotDirectory(id)
      const parsed = JSON.parse(manifest)
      const snapshot = {
        id,
        createdAt: this.now().toISOString(),
        kind,
        label: String(label).slice(0, 160),
        hash,
        hasLock,
        enabledBundles: [...new Set(parsed?.dsh?.profile?.bundles ?? [])],
      }
      await mkdir(this.snapshotsDir, { recursive: true })
      await mkdir(directory)
      // A corrupt duplicate must not occupy a retention slot after its replacement commits.
      if (existing) state.snapshots = state.snapshots.filter(item => item !== existing)
      state.snapshots.unshift(snapshot)
      const removed = state.snapshots.splice(this.maxSnapshots)
      if (existing) removed.push(existing)
      try {
        await writeFile(join(directory, 'package.json'), manifest, { flag: 'wx' })
        if (hasLock) await writeFile(join(directory, 'pnpm-lock.yaml'), lock, { flag: 'wx' })
        await save()
      } catch (error) {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      for (const item of removed) {
        if (typeof item.id !== 'string' || !SNAPSHOT_ID_PATTERN.test(item.id)) continue
        await rm(this.#snapshotDirectory(item.id), { recursive: true, force: true }).catch(() => {})
      }
      return { ...snapshot }
    })
  }

  recordIncident(analysis) {
    return this.#transaction(async (state, save) => {
      const incident = {
        id: randomUUID(),
        createdAt: this.now().toISOString(),
        identified: analysis?.identified === true,
        pluginName: analysis?.pluginName,
        loaderId: analysis?.loaderId,
        reasonCode: analysis?.reasonCode ?? 'unknown',
        summary: String(analysis?.summary ?? '插件启动失败').slice(0, 500),
        technicalDetails: asMessage(analysis?.technicalDetails),
        candidatePlugins: recoveryCandidates(analysis?.candidatePlugins),
      }
      state.incidents.unshift(incident)
      state.incidents.splice(MAX_INCIDENTS)
      state.currentIncidentId = incident.id
      await save()
      return publicIncident(incident)
    })
  }

  resolveIncident(id, resolution) {
    return this.#transaction(async (state, save) => {
      const incident = state.incidents.find((item) => item.id === id)
      if (!incident) return false
      incident.resolution = String(resolution).slice(0, 80)
      await save()
      return true
    })
  }

  setSafeMode(value) {
    return this.#transaction(async (state, save) => {
      state.safeMode = value === true
      await save()
      return state.safeMode
    })
  }

  rememberDisabledDependencies(entries) {
    return this.#transaction(async (state, save) => {
      for (const [name, spec] of Object.entries(entries ?? {})) {
        if (typeof name === 'string' && typeof spec === 'string' && spec.length > 0) {
          state.disabledDependencies[name] = spec
        }
      }
      await save()
      return true
    })
  }

  getDisabledDependency(name) {
    return this.#readCommitted(state => state.disabledDependencies?.[name])
  }

  forgetDisabledDependency(name) {
    return this.#transaction(async (state, save) => {
      if (!Object.hasOwn(state.disabledDependencies ?? {}, name)) return false
      delete state.disabledDependencies[name]
      await save()
      return true
    })
  }

  readSnapshot(id) {
    return this.#transaction(state => {
      const snapshot = state.snapshots.find(item => item.id === id)
      if (!snapshot) throw new TypeError('unknown plugin recovery snapshot')
      return this.#readSnapshot(snapshot)
    })
  }

  async readDiagnosticState({ signal } = {}) {
    signal?.throwIfAborted()
    // Read published evidence without waiting for or modifying state writers.
    return publicRecoveryState(await this.#readState(this.statePath, { repairCorruption: false, signal }))
  }

  async readDiagnosticProfile({ signal } = {}) {
    const source = await readFile(join(this.profileDir, 'package.json'), { encoding: 'utf8', signal })
    const manifest = JSON.parse(source)
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('invalid plugin profile manifest')
    }
    return {
      dependencies: manifest.dependencies ?? {},
      enabledBundles: manifest.dsh?.profile?.bundles ?? [],
    }
  }
}

async function appendRecoveryLog(log, message) {
  try {
    await log(message)
  } catch {
    // Recovery diagnostics must never turn a recoverable startup error into a
    // fatal one.
  }
}

function preparedManifestOptions(prepared) {
  return {
    onManifestWrite: ({ before, after }) => {
      // Only extend the prepared candidate with writes made from its own snapshot.
      if (prepared.profile && prepared.profile.manifest === before) {
        prepared.profile = { ...prepared.profile, manifest: after }
      }
    },
  }
}

/**
 * Recover from a failure while inspecting community package manifests before
 * the runtime controller exists. Normal inventory opens every package.json,
 * but this path uses only the profile manifest and then delegates the actual
 * reversible mutation to PluginManager.enterSafeMode().
 */
export async function recoverProfileAfterPluginInspectionFailure({
  pluginManager,
  store,
  ensureProfile,
  error,
  log = async () => {},
} = {}) {
  if (
    !pluginManager
    || typeof pluginManager.recoveryCandidates !== 'function'
    || typeof pluginManager.enterSafeMode !== 'function'
    || !store
    || typeof store.recordIncident !== 'function'
    || typeof ensureProfile !== 'function'
  ) {
    throw new TypeError('plugin inspection recovery requires a profile-aware plugin manager, store, and profile repair function')
  }

  if (!isPluginPackageInspectionFailure(error)) {
    await appendRecoveryLog(log, '[plugin-recovery] compatibility failure was not a package-manifest inspection error; preserving plugins')
    return Object.freeze({ recovered: false, candidatePlugins: Object.freeze([]) })
  }

  let candidatePlugins
  try {
    candidatePlugins = recoveryCandidates(await pluginManager.recoveryCandidates())
  } catch (candidateError) {
    await appendRecoveryLog(
      log,
      `[plugin-recovery] profile candidate read failed; preserving plugins: ${asMessage(candidateError instanceof Error ? candidateError.message : candidateError)}`,
    )
    return Object.freeze({ recovered: false, candidatePlugins: Object.freeze([]) })
  }
  if (candidatePlugins.length === 0) {
    await appendRecoveryLog(log, '[plugin-recovery] package inspection failed without user plugin candidates; preserving plugins')
    return Object.freeze({ recovered: false, candidatePlugins: Object.freeze([]) })
  }

  const technicalDetails = asMessage(error instanceof Error ? error.message : error)
  const incident = await store.recordIncident({
    identified: false,
    reasonCode: 'plugin-inspection-failed',
    summary: `无法读取用户插件清单，已暂时停用 ${candidatePlugins.length} 个用户插件以恢复启动`,
    technicalDetails,
    candidatePlugins,
  })
  let transaction
  const prepared = {}
  try {
    transaction = await pluginManager.enterSafeMode()
    const disabled = recoveryCandidates(transaction?.result?.disabled)
    if (transaction?.result?.changed !== true || disabled.length === 0) {
      await appendRecoveryLog(log, '[plugin-recovery] package inspection fallback found no mutable user plugin; preserving profile')
      return Object.freeze({ recovered: false, candidatePlugins: Object.freeze(candidatePlugins) })
    }
    prepared.profile = transaction.profileAfter
    await ensureProfile(preparedManifestOptions(prepared))
    await store.rememberDisabledDependencies(transaction.result.disabledDependencies)
    await store.setSafeMode(true)
    await store.resolveIncident(incident.id, 'safe-mode-auto-inspection')
    transaction.commit()
    await appendRecoveryLog(
      log,
      `[plugin-recovery] package inspection failed; entered reversible safe mode; disabled=${disabled.join(',')}`,
    )
    return Object.freeze({
      recovered: true,
      candidatePlugins: Object.freeze(candidatePlugins),
      disabledPlugins: Object.freeze(disabled),
      incident,
    })
  } catch (recoveryError) {
    if (recoveryError instanceof RestoreProfileConflict) throw recoveryError
    try {
      await transaction?.rollback?.(prepared.profile)
    } catch (rollbackError) {
      if (rollbackError instanceof RestoreProfileConflict) {
        throw new RestoreProfileConflict(rollbackError.message, { cause: recoveryError })
      }
    }
    await ensureProfile().catch(() => {})
    throw recoveryError
  }
}

export class DesktopPluginRecovery extends EventEmitter {
  constructor({
    controller,
    pluginManager,
    store,
    ensureProfile,
    builtInBundles = [],
    stableRuntimeMs = 60_000,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
    log = async () => {},
    baselineQuarantine,
    automatic = true,
  }) {
    super()
    if (!controller || !pluginManager || !store || typeof ensureProfile !== 'function') {
      throw new TypeError('controller, pluginManager, store, and ensureProfile are required')
    }
    this.controller = controller
    this.pluginManager = pluginManager
    this.store = store
    this.ensureProfile = ensureProfile
    this.builtInBundles = [...builtInBundles]
    this.stableRuntimeMs = stableRuntimeMs
    this.schedule = schedule
    this.cancelSchedule = cancelSchedule
    this.log = log
    if (typeof automatic !== 'boolean') throw new TypeError('automatic recovery policy must be a boolean')
    this.automatic = automatic
    if (
      baselineQuarantine !== undefined
      && (
        typeof baselineQuarantine.quarantine !== 'function'
        || typeof baselineQuarantine.restore !== 'function'
        || typeof baselineQuarantine.getState !== 'function'
        || typeof baselineQuarantine.hasUntrustedActivation !== 'function'
      )
    ) {
      throw new TypeError('baselineQuarantine must provide quarantine, restore, getState, and hasUntrustedActivation')
    }
    this.baselineQuarantine = baselineQuarantine
    this.lines = []
    this.recoveryStage = 0
    this.crashHandled = false
    this.lastRuntimeState = controller.status?.state
    this.busy = false
    this.disposed = false
    this.stableTimer = undefined
    this.operationQueue = Promise.resolve()
    this.backgroundOperations = new Set()
    this.onLine = (entry) => this.#handleLine(entry)
    this.onStatus = (status) => this.#handleStatus(status)
    this.onStoreChange = () => this.#publish()
  }

  async initialize() {
    await this.store.getState()
    if (this.automatic) {
      const baselineActive = await this.#baselineQuarantineAvailable()
      if (baselineActive) await this.#reconcilePersistedBaseline()

      // A persisted baseline intentionally keeps all user loaders isolated.
      // Do not let the pre-v2 legacy repair put dependencies back into that
      // profile before the user has explicitly chosen Restore.
      const legacyRepair = baselineActive
        ? undefined
        : await this.store.getLegacyAutoSafeModeRepair()
      if (legacyRepair) {
        let prepared
        try {
          prepared = await this.#prepareDisabledDependencyRestore(legacyRepair.disabledDependencies)
          await this.ensureProfile(preparedManifestOptions(prepared))
          const completed = await this.store.completeLegacyAutoSafeModeRepair({
            repair: legacyRepair,
            success: true,
            restoredPlugins: prepared.restoredPlugins,
          })
          if (!completed) throw new Error('plugin recovery state changed during legacy restore')
          for (const { transaction } of prepared.transactions) transaction.commit()
          await this.#log(`[plugin-recovery] repaired legacy unknown-timeout safe mode; restored=${prepared.restoredPlugins.join(',') || 'none'}`)
        } catch (error) {
          if (!(error instanceof RestoreProfileConflict)) {
            try {
              await this.#rollbackDisabledPlugins(prepared?.transactions, prepared?.profile, error)
              await this.ensureProfile().catch(() => {})
            } catch (conflict) {
              error = conflict
            }
          }
          await this.store.completeLegacyAutoSafeModeRepair({ repair: legacyRepair, success: false, error })
          await this.#log(`[plugin-recovery] legacy safe-mode repair needs user action: ${asMessage(error instanceof Error ? error.message : error)}`)
        }
      }
      this.controller.on('line', this.onLine)
      this.controller.on('status', this.onStatus)
    }
    this.store.on('change', this.onStoreChange)
    return this.getState()
  }

  async #prepareDisabledDependencyRestore(disabledDependencies) {
    const inventory = await this.pluginManager.inventory()
    const builtIn = new Set(inventory.filter((item) => item.builtIn).map((item) => item.name))
    const transactions = []
    const restoredPlugins = []
    let profile
    try {
      for (const [name, dependencySpec] of Object.entries(disabledDependencies ?? {}).toSorted()) {
        if (builtIn.has(name)) {
          restoredPlugins.push(name)
          continue
        }
        const transaction = await this.pluginManager.setEnabled(name, true, { dependencySpec })
        const entry = { transaction, profile: null }
        transactions.push(entry)
        profile = null
        profile = transaction.profileAfter ?? await this.pluginManager.captureSnapshot()
        entry.profile = profile
        restoredPlugins.push(name)
      }
      return { transactions, restoredPlugins, profile }
    } catch (error) {
      await this.#rollbackDisabledPlugins(transactions, profile, error)
      throw error
    }
  }

  async #rollbackDisabledPlugins(transactions = [], profile, cause) {
    let expected = profile
    for (let index = transactions.length - 1; index >= 0; index -= 1) {
      await this.#verifyRollbackTarget(expected, cause)
      await transactions[index].transaction.rollback(expected)
      expected = transactions[index - 1]?.profile
    }
  }

  #enqueue(operation) {
    const guarded = async () => {
      this.busy = true
      this.#publish()
      try {
        return await operation()
      } finally {
        this.busy = false
        this.#publish()
      }
    }
    const result = this.operationQueue.then(guarded, guarded)
    this.operationQueue = result.catch(() => {})
    return result
  }

  #trackBackground(operation) {
    const task = Promise.resolve().then(operation)
    this.backgroundOperations.add(task)
    void task.finally(() => this.backgroundOperations.delete(task)).catch(() => {})
    return task
  }

  #handleLine(entry) {
    if (typeof entry?.line !== 'string') return
    this.lines.push(`[${entry.stream === 'stderr' ? 'stderr' : 'stdout'}] ${entry.line}`)
    if (this.lines.length > 200) this.lines.splice(0, this.lines.length - 200)
  }

  #handleStatus(status) {
    const previous = this.lastRuntimeState
    this.lastRuntimeState = status?.state
    if (status?.state === 'starting' && previous !== 'starting') {
      this.lines = []
      this.crashHandled = false
      if (this.stableTimer !== undefined) {
        this.cancelSchedule(this.stableTimer)
        this.stableTimer = undefined
      }
      return
    }
    if (status?.state === 'ready') {
      void this.#trackBackground(() => this.store.captureSnapshot({ kind: 'last-known-good', label: '上次可用配置' })).catch((error) => {
        void this.#log(`[plugin-recovery] failed to capture last-known-good: ${error.message}`)
      })
      if (this.stableTimer !== undefined) this.cancelSchedule(this.stableTimer)
      this.stableTimer = this.schedule(() => {
        this.stableTimer = undefined
        this.recoveryStage = 0
        this.#publish()
      }, this.stableRuntimeMs)
      this.stableTimer?.unref?.()
      return
    }
    if (status?.state !== 'crashed' || this.crashHandled || this.disposed) return
    this.crashHandled = true
    void this.#enqueue(() => this.#recoverFromCrash(status)).catch((error) => {
      void this.#log(`[plugin-recovery] automatic recovery failed: ${error.message}`)
    })
  }

  async #log(message) {
    try {
      await this.log(message)
    } catch {
      // Recovery diagnostics cannot own lifecycle progress.
    }
  }

  async #activeCommunityPlugins() {
    const inventory = await this.pluginManager.inventory()
    // Legacy market/CLI installs can be loader-wired through dependencies
    // without a dsh.profile.bundles row, so the error itself is the final
    // proof of activity for installed community packages.
    return inventory.filter((item) => !item.builtIn).map((item) => item.name)
  }

  async #profileRecoveryCandidates() {
    if (typeof this.pluginManager.recoveryCandidates !== 'function') return []
    try {
      return recoveryCandidates(await this.pluginManager.recoveryCandidates())
    } catch (error) {
      await this.#log(`[plugin-recovery] lightweight profile candidate read failed: ${asMessage(error instanceof Error ? error.message : error)}`)
      return []
    }
  }

  async #baselineQuarantineAvailable() {
    if (!this.baselineQuarantine) return false
    try {
      return (await this.baselineQuarantine.getState())?.available === true
    } catch (error) {
      await this.#log('[plugin-recovery] private baseline recovery state is unavailable')
      return false
    }
  }

  async #hasUntrustedProfileActivation() {
    if (!this.baselineQuarantine) return false
    try {
      return await this.baselineQuarantine.hasUntrustedActivation() === true
    } catch (error) {
      await this.#log('[plugin-recovery] opaque user activation check is unavailable')
      return false
    }
  }

  async #hasUserProfileActivation() {
    if (!this.baselineQuarantine || typeof this.baselineQuarantine.hasUserActivation !== 'function') return false
    try {
      return await this.baselineQuarantine.hasUserActivation() === true
    } catch (error) {
      await this.#log('[plugin-recovery] user profile activation check is unavailable')
      return false
    }
  }

  async #isBaselineQuarantineEligible(technicalDetails) {
    if (isHostStartupFailure(technicalDetails)) return false
    const pluginBootstrapFailure = isPluginBootstrapFailure(technicalDetails)
    const crashpadProcessFailure = isCrashpadUnattributedProcessFailure(technicalDetails)
    if (!pluginBootstrapFailure && !crashpadProcessFailure) return false
    if (await this.#hasUntrustedProfileActivation()) return true
    // A valid community bundle is a recovery target only for the narrow
    // Crashpad handler-disconnect failure. Broader unknown runtime failures
    // retain the existing no-false-positive policy.
    return crashpadProcessFailure && await this.#hasUserProfileActivation()
  }

  async #markBaselineRecoveryActive({ incident } = {}) {
    const state = await this.store.getState()
    let activeIncident = incident
    if (
      !activeIncident?.id
      && ['untrusted-profile-loader', 'untrusted-profile-bootstrap', 'unattributed-process-crash'].includes(state.currentIncident?.reasonCode)
    ) {
      activeIncident = state.currentIncident
    }
    if (!activeIncident?.id) {
      activeIncident = await this.store.recordIncident({
        identified: false,
        reasonCode: 'untrusted-profile-loader',
        summary: '检测到已隔离的用户加载配置，桌面版正在使用可恢复的基线环境',
        // This deliberately contains no path, file name, or source text from
        // the private baseline archive.
        technicalDetails: 'Desktop baseline recovery remains active',
      })
    }
    if (!state.safeMode) await this.store.setSafeMode(true)
    await this.store.resolveIncident(activeIncident.id, 'baseline-quarantine-active')
    return activeIncident
  }

  async #reconcilePersistedBaseline() {
    // An interruption can happen after active.json is durable but before all
    // loader inputs were replaced.  Re-run the idempotent baseline application
    // only when untrusted activation is still visible, then expose a durable
    // safe-mode/restore state on every subsequent launch.
    if (await this.#hasUntrustedProfileActivation()) {
      await this.baselineQuarantine.quarantine()
      await this.ensureProfile()
      await this.#log('[plugin-recovery] reconciled an interrupted private baseline recovery')
    }
    await this.#markBaselineRecoveryActive()
  }

  async #quarantineUntrustedProfile({ incident } = {}) {
    if (!this.baselineQuarantine) return false
    let quarantined = false
    try {
      // stop() also cancels the controller's delayed auto-restart.  The raw
      // loader bytes must never race a new child process while we archive and
      // replace their profile inputs.
      await this.controller.stop()
      const result = await this.baselineQuarantine.quarantine()
      quarantined = result?.changed === true
      if (result?.available !== true) return false
      await this.ensureProfile()
      await this.#markBaselineRecoveryActive({ incident })
      await this.#log('[plugin-recovery] untrusted user loader configuration quarantined; retrying Desktop baseline once')
      try {
        await this.controller.start()
      } catch {
        // The baseline is retained for the user to inspect or restore. Do not
        // loop endlessly when the failure was actually in the host runtime.
      }
      return Object.freeze({ baselineQuarantine: true })
    } catch (error) {
      if (quarantined) {
        await this.baselineQuarantine.restore().catch(() => {})
        await this.ensureProfile().catch(() => {})
      }
      throw error
    }
  }

  async #recoverFromCrash(status) {
    if (this.recoveryStage >= 3) return false
    if (this.recoveryStage === 2) {
      const technicalDetails = `${this.lines.join('\n')}\n${status?.error ?? ''}`
      if (!await this.#isBaselineQuarantineEligible(technicalDetails)) {
        return false
      }
      this.recoveryStage = 3
      const crashpadProcessFailure = isCrashpadUnattributedProcessFailure(technicalDetails)
      const incident = await this.store.recordIncident({
        identified: false,
        reasonCode: crashpadProcessFailure ? 'unattributed-process-crash' : 'untrusted-profile-loader',
        summary: crashpadProcessFailure
          ? '安全模式后仍发生无法归因的进程崩溃，已暂时切换到桌面基线以恢复启动'
          : '安全模式后仍检测到无法识别的用户加载配置，已暂时切换到桌面基线以恢复启动',
        technicalDetails,
      })
      await this.#log(
        crashpadProcessFailure
          ? '[plugin-recovery] plugin-safe-mode retry still saw an unattributed Crashpad failure; trying a reversible Desktop baseline once'
          : '[plugin-recovery] plugin-safe-mode retry still saw an opaque user loader; trying a reversible Desktop baseline once',
      )
      return this.#quarantineUntrustedProfile({ incident })
    }
    if (this.recoveryStage === 1) {
      const technicalDetails = `${this.lines.join('\n')}\n${status?.error ?? ''}`
      if (!isPluginBootstrapFailure(technicalDetails)) {
        await this.#log('[plugin-recovery] second startup failure is host-or-non-plugin; preserving remaining plugins')
        return false
      }
      await this.#log('[plugin-recovery] second startup failure; entering safe mode')
      return this.#enterSafeMode({ automatic: true })
    }

    let activePlugins = []
    try {
      activePlugins = await this.#activeCommunityPlugins()
    } catch (error) {
      await this.#log(`[plugin-recovery] plugin inventory unavailable: ${error.message}`)
    }
    const profileCandidates = await this.#profileRecoveryCandidates()
    const candidatePlugins = recoveryCandidates([...activePlugins, ...profileCandidates])
    const technicalDetails = `${this.lines.join('\n')}\n${status?.error ?? ''}`
    const crashpadProcessFailure = isCrashpadUnattributedProcessFailure(technicalDetails)
    const analysis = classifyPluginFailure(`${this.lines.join('\n')}\n${status?.error ?? ''}`, {
      activePlugins: candidatePlugins,
      protectedPlugins: this.builtInBundles,
    })
    const automaticSafeModeEligible = !analysis.identified
      && shouldAutomaticallyEnterSafeMode(technicalDetails, { candidatePlugins })
    const baselineQuarantineEligible = !analysis.identified
      && await this.#isBaselineQuarantineEligible(technicalDetails)
    const enrichedAnalysis = analysis.identified
      ? analysis
      : Object.freeze({
        ...analysis,
        candidatePlugins,
        ...(automaticSafeModeEligible
          ? {
              reasonCode: crashpadProcessFailure ? 'unattributed-process-crash' : 'unattributed-plugin-startup',
              summary: crashpadProcessFailure
                ? `检测到无法归因的进程崩溃，已暂时停用 ${candidatePlugins.length} 个用户插件以恢复启动`
                : `未能定位单个插件，已暂时停用 ${candidatePlugins.length} 个用户插件以恢复启动`,
            }
          : baselineQuarantineEligible
            ? {
                reasonCode: crashpadProcessFailure ? 'unattributed-process-crash' : 'untrusted-profile-loader',
                summary: crashpadProcessFailure
                  ? '检测到无法归因的进程崩溃，已暂时切换到桌面基线以恢复启动'
                  : '检测到无法识别的用户加载配置，已暂时切换到桌面基线以恢复启动',
              }
          : {}),
      })
    const incident = await this.store.recordIncident(enrichedAnalysis)
    if (!enrichedAnalysis.identified) {
      if (!automaticSafeModeEligible && !baselineQuarantineEligible) {
        await this.#log(
          `[plugin-recovery] culprit was not reliable; preserving all plugins; candidates=${candidatePlugins.length}; host-or-non-plugin startup failure`,
        )
        return false
      }
      this.recoveryStage = 2
      if (automaticSafeModeEligible) {
        await this.#log(
          `[plugin-recovery] culprit was not individually identifiable; entering reversible safe mode for ${candidatePlugins.length} user plugin candidate(s)`,
        )
        const safeModeResult = await this.#enterSafeMode({ automatic: true, incident, requireChanges: true })
        if (safeModeResult !== false) return safeModeResult
      }
      if (!baselineQuarantineEligible) return false
      await this.#log('[plugin-recovery] no trusted mutable plugin candidate remains; trying a reversible Desktop baseline')
      return this.#quarantineUntrustedProfile({ incident })
    }

    this.recoveryStage = 1
    await this.controller.stop()
    const transaction = await this.pluginManager.setEnabled(analysis.pluginName, false)
    transaction.commit()
    if (transaction.result.dependencySpec) {
      await this.store.rememberDisabledDependencies({ [analysis.pluginName]: transaction.result.dependencySpec })
    }
    await this.store.resolveIncident(incident.id, 'auto-disabled')
    await this.store.setSafeMode(false)
    await this.ensureProfile()
    await this.#log(`[plugin-recovery] disabled ${analysis.pluginName}; retrying once`)
    try {
      await this.controller.start()
    } catch {
      // The next crashed status advances to safe mode. The isolated plugin stays disabled.
    }
    return true
  }

  async #enterSafeMode({ automatic = false, incident, requireChanges = false } = {}) {
    this.recoveryStage = 2
    await this.controller.stop()
    const transaction = await this.pluginManager.enterSafeMode()
    if (requireChanges && transaction.result.changed !== true) {
      await this.#log('[plugin-recovery] safe mode had no mutable user plugins; preserving profile')
      return false
    }
    transaction.commit()
    await this.store.rememberDisabledDependencies(transaction.result.disabledDependencies)
    await this.store.setSafeMode(true)
    if (incident?.id) await this.store.resolveIncident(incident.id, automatic ? 'safe-mode-auto' : 'safe-mode')
    await this.ensureProfile()
    await this.#log(`[plugin-recovery] safe mode enabled; disabled=${transaction.result.disabled.join(',') || 'none'}`)
    try {
      await this.controller.start()
    } catch {
      // Safe mode is the last automatic layer. Keep the recovery page available.
    }
    return transaction.result
  }

  async getState() {
    const state = await this.store.getState()
    return Object.freeze({
      ...state,
      baselineQuarantineAvailable: await this.#baselineQuarantineAvailable(),
      busy: this.busy,
      recoveryStage: this.recoveryStage,
    })
  }

  async #verifyRollbackTarget(preparedProfile, cause) {
    if (preparedProfile === undefined) return
    let current
    try {
      if (preparedProfile !== null) current = await this.pluginManager.captureSnapshot()
    } catch (error) {
      throw new RestoreProfileConflict('could not verify the plugin profile before rollback', {
        cause: new AggregateError([cause, error]),
      })
    }
    if (!isDeepStrictEqual(current, preparedProfile)) throw new RestoreProfileConflict('plugin profile changed during restore', { cause })
  }

  async #restoreAndRestart({ prepare, settle, rollback }) {
    await this.controller.stop()
    const prepared = {}
    let startAttempted = false
    try {
      prepared.profile = await prepare(prepared) ?? null
      prepared.profile ??= await this.pluginManager.captureSnapshot()
      await this.ensureProfile(preparedManifestOptions(prepared))
      startAttempted = true
      await this.controller.start()
      await settle()
    } catch (error) {
      if (startAttempted) {
        try {
          await this.controller.stop()
        } catch (stopError) {
          throw new AggregateError([error, stopError], 'could not stop the Runtime before plugin restore rollback')
        }
      }
      try {
        if (error instanceof RestoreProfileConflict) throw error
        await this.#verifyRollbackTarget(prepared.profile, error)
        await rollback(prepared.profile, error)
      } catch (profileError) {
        if (profileError instanceof RestoreProfileConflict) {
          // The profile now belongs to a later writer. Start it without applying the older snapshot.
          await this.controller.start().catch(() => {})
        }
        throw profileError
      }
      await this.ensureProfile()
      await this.controller.start().catch(() => {})
      throw error
    }
  }

  restoreDisabledAndRestart() {
    return this.#enqueue(async () => {
      const plan = await this.store.getRecoveryPlan()
      let prepared
      let baselineRestored = false
      await this.#restoreAndRestart({
        prepare: async () => {
          if (await this.#baselineQuarantineAvailable()) {
            baselineRestored = await this.baselineQuarantine.restore()
          }
          prepared = await this.#prepareDisabledDependencyRestore(plan.disabledDependencies)
          return prepared.profile
        },
        settle: async () => {
          await this.store.completeRestore(plan, 'restored-by-user')
          for (const { transaction } of prepared.transactions) transaction.commit()
        },
        rollback: async (profile, cause) => {
          await this.#rollbackDisabledPlugins(prepared?.transactions, profile, cause)
          if (baselineRestored) await this.baselineQuarantine.quarantine().catch(() => {})
        },
      })
      await this.#log(`[plugin-recovery] user restored disabled plugins: ${prepared.restoredPlugins.join(',') || 'none'}`)
      return Object.freeze({
        restored: Object.freeze([...prepared.restoredPlugins]),
        ...(baselineRestored ? { baselineRestored: true } : {}),
      })
    })
  }

  /** Restore plugins left disabled by an older release before direct startup. */
  restoreForDirectStartup() {
    return this.#enqueue(async () => {
      const plan = await this.store.getRecoveryPlan()
      if (!plan.safeMode && Object.keys(plan.disabledDependencies).length === 0) {
        return Object.freeze({ restored: Object.freeze([]), changed: false })
      }
      let prepared
      try {
        prepared = await this.#prepareDisabledDependencyRestore(plan.disabledDependencies)
        await this.ensureProfile(preparedManifestOptions(prepared))
        await this.store.completeRestore(plan, 'restored-by-direct-start')
        for (const { transaction } of prepared.transactions) transaction.commit()
        await this.#log(`[plugin-recovery] restored prior disabled plugins for direct startup: ${prepared.restoredPlugins.join(',') || 'none'}`)
        return Object.freeze({
          restored: Object.freeze([...prepared.restoredPlugins]),
          changed: true,
        })
      } catch (error) {
        if (error instanceof RestoreProfileConflict) throw error
        await this.#rollbackDisabledPlugins(prepared?.transactions, prepared?.profile, error)
        await this.ensureProfile().catch(() => {})
        throw error
      }
    })
  }

  setPluginEnabledAndRestart(name, enabled) {
    return this.#enqueue(async () => {
      const dependencySpec = enabled ? await this.store.getDisabledDependency(name) : undefined
      let transaction
      await this.#restoreAndRestart({
        prepare: async () => {
          transaction = await this.pluginManager.setEnabled(name, enabled, { dependencySpec })
          return transaction.profileAfter
        },
        settle: () => transaction.commit(),
        rollback: profile => transaction?.rollback(profile),
      })
      if (enabled) {
        await this.store.setSafeMode(false)
        await this.store.forgetDisabledDependency(name)
      } else if (transaction.result.dependencySpec) {
        await this.store.rememberDisabledDependencies({ [name]: transaction.result.dependencySpec })
      }
      return transaction.result
    })
  }

  restoreSnapshotAndRestart(id) {
    return this.#enqueue(async () => {
      const plan = await this.store.getRecoveryPlan()
      const previous = await this.pluginManager.captureSnapshot()
      const snapshot = await this.store.readSnapshot(id)
      let archivePublished = false
      await this.#restoreAndRestart({
        prepare: async prepared => {
          await this.pluginManager.restoreSnapshot(snapshot, {
            reason: 'recovery-center',
            expectedProfile: previous,
            onProfileWrite: profile => {
              prepared.profile = profile
              archivePublished = true
            },
          })
          archivePublished = true
          return snapshot
        },
        settle: () => this.store.completeRestore(plan),
        rollback: expectedProfile => archivePublished
          ? this.pluginManager.restoreSnapshot(previous, { reason: 'restore-rollback', expectedProfile }) : undefined,
      })
      return true
    })
  }

  readDiagnosticState(options) {
    return this.store.readDiagnosticState(options)
  }

  readDiagnosticProfile(options) {
    return this.store.readDiagnosticProfile(options)
  }

  #publish() {
    void this.getState().then((state) => this.emit('status', state)).catch(() => {})
  }

  async dispose() {
    if (this.disposed) return
    this.disposed = true
    this.controller.off('line', this.onLine)
    this.controller.off('status', this.onStatus)
    this.store.off('change', this.onStoreChange)
    if (this.stableTimer !== undefined) this.cancelSchedule(this.stableTimer)
    await this.operationQueue
    await Promise.allSettled([...this.backgroundOperations])
  }
}
