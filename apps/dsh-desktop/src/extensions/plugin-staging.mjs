import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readlink,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { isScalar, parseDocument, visit } from 'yaml'

import { UserPluginArchive } from '../user-plugin-archive.mjs'
import { writeFileAtomic } from '../atomic-write-adapter.mjs'
import { runBestEffort } from '../best-effort-events.mjs'
import { lstatIfPresent, pathExists, readRegularProfileFile, RestoreProfileConflict, runProfileManifestPublication, STAGED_PROFILE_CONFLICT, syncDirectory, writeDurableProfileFile } from '../profile-files.mjs'

export const PLUGIN_TRANSACTION_SCHEMA_VERSION = 1

export const PLUGIN_TRANSACTION_PHASES = Object.freeze([
  'CREATED',
  'METADATA_READY',
  'COMPATIBILITY_APPROVED',
  'PACKAGE_PREFETCHED',
  'STAGING_READY',
  'DEPENDENCIES_RESOLVED',
  'GRAPH_VALIDATED',
  'RUNTIME_STOPPING',
  'OLD_ENV_ARCHIVED',
  'NEW_ENV_ACTIVATED',
  'MANAGED_LINKS_REPAIRED',
  'RUNTIME_STARTING',
  'RUNTIME_HEALTHY',
  'COMMITTED',
  'ROLLING_BACK',
  'ROLLED_BACK',
  'FAILED',
])

const PHASES = new Set(PLUGIN_TRANSACTION_PHASES)
const LINEAR_PHASES = Object.freeze([
  'CREATED',
  'METADATA_READY',
  'COMPATIBILITY_APPROVED',
  'PACKAGE_PREFETCHED',
  'STAGING_READY',
  'DEPENDENCIES_RESOLVED',
  'GRAPH_VALIDATED',
  'RUNTIME_STOPPING',
  'OLD_ENV_ARCHIVED',
  'NEW_ENV_ACTIVATED',
  'MANAGED_LINKS_REPAIRED',
  'RUNTIME_STARTING',
  'RUNTIME_HEALTHY',
  'COMMITTED',
])
const LINEAR_NEXT = new Map(LINEAR_PHASES.slice(0, -1).map((phase, index) => [phase, LINEAR_PHASES[index + 1]]))
const STAGING_ONLY_PHASES = new Set(LINEAR_PHASES.slice(0, LINEAR_PHASES.indexOf('RUNTIME_STOPPING')))
const ID_PATTERN = /^tx-[a-f0-9-]{36}$/u
const ACTIVE_FILE = 'active.json'
const CLEANUP_FILE_PREFIX = '.cleanup-'
const TERMINAL_PHASES = new Set(['COMMITTED', 'ROLLED_BACK', 'FAILED'])
const JOURNAL_FILE = 'plugin-transaction.json'
const STAGE_DIRECTORY = 'stage'
const BACKUP_DIRECTORY = 'backup'
const ACTIVATION_FILES = Object.freeze(['package.json', 'pnpm-lock.yaml'])
const PROFILE_INPUTS = Object.freeze([
  ...ACTIVATION_FILES,
  'pnpm-workspace.yaml',
  'pnpm-workspace.yml',
  '.npmrc',
  'cordis.patch.yml',
  '.dsh-desktop-links.json',
])
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function activationFileDigests(directory) {
  const hashes = await Promise.all(ACTIVATION_FILES.map(async name => {
    const bytes = await readRegularProfileFile(join(directory, name), 'plugin activation input must be a regular file', true)
    return bytes === undefined ? null : digest(bytes)
  }))
  return Object.fromEntries(ACTIVATION_FILES.map((name, index) => [name, hashes[index]]))
}

function isActivationBaseline(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === ACTIVATION_FILES.length
    && ACTIVATION_FILES.every(name => (name !== 'package.json' && value[name] === null)
      || typeof value[name] === 'string' && DIGEST_PATTERN.test(value[name]))
}

function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

async function copyLeafIfPresent(source, destination) {
  const status = await lstatIfPresent(source)
  if (status === undefined) return false
  if (!status.isFile() || status.isSymbolicLink()) {
    throw new Error(`plugin staging input must be a regular file: ${source}`)
  }
  await copyFile(source, destination)
  return true
}

function absoluteLocalPath(baseDirectory, path) {
  return path === '' || isAbsolute(path) ? path : resolve(baseDirectory, path).split(sep).join('/')
}

function absoluteFileSpec(baseDirectory, value) {
  const match = /^((?:@?[^@\s]+@)?file:)(.+)$/u.exec(value)
  if (!match) return value
  const [, prefix, reference] = match
  const suffix = reference.search(/\((?:patch_hash=|[a-f0-9]{32}\)|(?:@[^()/]+\/)?[^()@/]+@[^()]+)/u)
  const path = suffix === -1 ? reference : reference.slice(0, suffix)
  return prefix + absoluteLocalPath(baseDirectory, path) + (suffix === -1 ? '' : reference.slice(suffix))
}

async function normalizeLocalDependencyPaths(directory, baseDirectory) {
  const manifestPath = join(directory, 'package.json')
  const lockPath = join(directory, 'pnpm-lock.yaml')
  const manifestStatus = await lstat(manifestPath)
  const lockStatus = await lstatIfPresent(lockPath)
  if (!manifestStatus.isFile() || (lockStatus !== undefined && !lockStatus.isFile())) {
    throw new Error('plugin staging manifest and lockfile must be regular files')
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  let manifestChanged = false
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const dependencies = manifest[section] ?? {}
    for (const [name, spec] of Object.entries(dependencies)) {
      if (typeof spec !== 'string' || !spec.startsWith('file:')) continue
      const normalized = `file:${absoluteLocalPath(baseDirectory, spec.slice(5))}`
      if (normalized === spec) continue
      dependencies[name] = normalized
      manifestChanged = true
    }
  }
  if (manifestChanged) await writeFile(manifestPath, stableJson(manifest), 'utf8')

  if (lockStatus === undefined) return
  const lock = parseDocument(await readFile(lockPath, 'utf8'))
  // Leave malformed locks for pnpm to diagnose under its normal install policy.
  if (lock.errors.length !== 0) return
  let lockChanged = false
  visit(lock, {
    Scalar(key, node, ancestors) {
      if (typeof node.value !== 'string') return
      const parent = ancestors.at(-1)
      const value = key === 'value' && isScalar(parent?.key) && parent.key.value === 'directory'
        ? absoluteLocalPath(baseDirectory, node.value)
        : absoluteFileSpec(baseDirectory, node.value)
      if (value === node.value) return
      node.value = value
      lockChanged = true
    },
  })
  if (lockChanged) await writeFile(lockPath, lock.toString({ lineWidth: 0 }), 'utf8')
}

async function relocateDependencyLinks(sourceRoot, destinationRoot) {
  const visit = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const destination = join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        const originalLink = await readlink(destination)
        const source = join(sourceRoot, relative(destinationRoot, destination))
        const originalTarget = resolve(dirname(source), originalLink)
        const suffix = relative(sourceRoot, originalTarget)
        const internal = suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`))
        const target = internal ? join(destinationRoot, suffix) : originalTarget
        if (resolve(dirname(destination), originalLink) === resolve(target)) continue
        const status = await stat(target)
        const kind = process.platform === 'win32' && status.isDirectory() ? 'junction' : status.isDirectory() ? 'dir' : 'file'
        await unlink(destination)
        try {
          await symlink(target, destination, kind)
        } catch (error) {
          await symlink(originalLink, destination, kind).catch(() => {})
          throw error
        }
      } else if (entry.isDirectory()) {
        await visit(destination)
      }
    }
  }
  await visit(destinationRoot)
}

function assertTransactionId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new TypeError('plugin transaction id is invalid')
  }
  return value
}

function assertJournal(value) {
  if (
    value === null
    || typeof value !== 'object'
    || value.schemaVersion !== PLUGIN_TRANSACTION_SCHEMA_VERSION
    || !ID_PATTERN.test(value.transactionId)
    || typeof value.operation !== 'string'
    || value.operation.length === 0
    || !Array.isArray(value.pluginIds)
    || value.pluginIds.some((name) => typeof name !== 'string' || name.length === 0)
    || !PHASES.has(value.phase)
    || (value.activationBaseline !== undefined && !isActivationBaseline(value.activationBaseline))
    || (value.publishedInputs !== undefined && (!value.activationBaseline || !isActivationBaseline(value.publishedInputs)))
    || (value.preparedManifest !== undefined && (!value.publishedInputs || !value.preparedManifest
      || !DIGEST_PATTERN.test(value.preparedManifest.before) || !DIGEST_PATTERN.test(value.preparedManifest.after)))
    || typeof value.createdAt !== 'string'
    || typeof value.updatedAt !== 'string'
  ) {
    throw new Error('plugin transaction journal is invalid')
  }
  return Object.freeze({
    schemaVersion: value.schemaVersion,
    transactionId: value.transactionId,
    operation: value.operation,
    pluginIds: Object.freeze([...value.pluginIds]),
    phase: value.phase,
    ...(value.activationBaseline === undefined ? {} : { activationBaseline: Object.freeze({ ...value.activationBaseline }) }),
    ...(value.publishedInputs === undefined ? {} : { publishedInputs: Object.freeze({ ...value.publishedInputs }) }),
    ...(value.preparedManifest === undefined ? {} : { preparedManifest: Object.freeze({ ...value.preparedManifest }) }),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  })
}

async function writeExclusiveJson(path, value) {
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(stableJson(value))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await syncDirectory(dirname(path))
}

async function replaceLeafFromStage(source, target) {
  const sourceStatus = await lstatIfPresent(source)
  if (sourceStatus === undefined) {
    await rm(target, { force: true })
  } else {
    if (!sourceStatus.isFile() || sourceStatus.isSymbolicLink()) {
      throw new Error('plugin staging output must be a regular file')
    }
    await writeFileAtomic(target, await readFile(source), { mode: sourceStatus.mode & 0o777 })
  }
  await syncDirectory(dirname(target))
}

export class StagedPluginTransaction {
  #manager

  constructor(manager, journal) {
    this.#manager = manager
    this.transactionId = journal.transactionId
    this.operation = journal.operation
    this.pluginIds = journal.pluginIds
    this.stageDir = manager.stageDirectory(journal.transactionId)
    Object.freeze(this)
  }

  markDependenciesResolved() {
    return this.#manager.advance(this.transactionId, 'DEPENDENCIES_RESOLVED')
  }

  markGraphValidated() {
    return this.#manager.advance(this.transactionId, 'GRAPH_VALIDATED')
  }

  markRuntimeStopping() {
    return this.#manager.advance(this.transactionId, 'RUNTIME_STOPPING')
  }

  activate({ profileArchive, validateActivated, result } = {}) {
    return this.#manager.activate(this.transactionId, { profileArchive, validateActivated, result })
  }

  cancel() {
    return this.#manager.cancel(this.transactionId)
  }
}

export class PluginStagingManager {
  constructor({ profileDir, transactionRoot, onPhase = () => {}, onLockCleanupError } = {}) {
    if (typeof profileDir !== 'string' || profileDir.length === 0) throw new TypeError('profileDir is required')
    this.profileDir = resolve(profileDir)
    this.transactionRoot = resolve(transactionRoot ?? join(dirname(this.profileDir), '.plugin-transactions'))
    if (parse(this.profileDir).root.toLowerCase() !== parse(this.transactionRoot).root.toLowerCase()) {
      throw new TypeError('plugin transaction root must be on the same volume as the profile')
    }
    if (this.transactionRoot === this.profileDir) {
      throw new TypeError('plugin transaction root must be outside the profile')
    }
    if (typeof onPhase !== 'function') throw new TypeError('onPhase must be a function')
    this.activePath = join(this.transactionRoot, ACTIVE_FILE)
    this.onPhase = onPhase
    this.onLockCleanupError = onLockCleanupError
    this.queue = Promise.resolve()
  }

  #enqueue(operation) {
    const result = this.queue.then(operation, operation)
    this.queue = result.catch(() => {})
    return result
  }

  transactionDirectory(transactionId) {
    return join(this.transactionRoot, assertTransactionId(transactionId))
  }

  stageDirectory(transactionId) {
    return join(this.transactionDirectory(transactionId), STAGE_DIRECTORY)
  }

  backupDirectory(transactionId) {
    return join(this.transactionDirectory(transactionId), BACKUP_DIRECTORY)
  }

  journalPath(transactionId) {
    return join(this.transactionDirectory(transactionId), JOURNAL_FILE)
  }

  async #readJournal(transactionId) {
    let source
    try {
      source = await readFile(this.journalPath(transactionId), 'utf8')
    } catch (error) {
      throw new Error('plugin transaction journal is missing', { cause: error })
    }
    try {
      return assertJournal(JSON.parse(source))
    } catch (error) {
      throw new Error('plugin transaction journal is unreadable', { cause: error })
    }
  }

  async #writeJournal(journal, { notify = true } = {}) {
    const validated = assertJournal(journal)
    await writeDurableProfileFile(this.journalPath(validated.transactionId), stableJson(validated))
    if (notify) this.#notify(validated)
    return validated
  }

  #notify(journal) {
    runBestEffort(() => this.onPhase(Object.freeze({
      transactionId: journal.transactionId,
      operation: journal.operation,
      pluginIds: journal.pluginIds,
      phase: journal.phase,
    })))
  }

  async #readTransactionMarker(path) {
    const status = await lstatIfPresent(path)
    if (status === undefined) return undefined
    if (!status.isFile() || status.isSymbolicLink()) throw new Error('plugin transaction lock is invalid')
    let marker
    try {
      marker = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      throw new Error('plugin transaction lock is unreadable', { cause: error })
    }
    return assertTransactionId(marker?.transactionId)
  }

  async #readActive() {
    const transactionId = await this.#readTransactionMarker(this.activePath)
    return transactionId === undefined ? undefined : this.#readJournal(transactionId)
  }

  async #clearActive(transactionId) {
    const active = await this.#readActive()
    if (active === undefined) return
    if (active.transactionId !== transactionId) throw new Error('another plugin transaction owns the profile lock')
    await rm(this.activePath, { force: true })
    await syncDirectory(this.transactionRoot)
  }

  #cleanupMarkerPath(transactionId) {
    return join(this.transactionRoot, CLEANUP_FILE_PREFIX + assertTransactionId(transactionId) + '.json')
  }

  async #finishRetiredCleanup(transactionId) {
    const markerPath = this.#cleanupMarkerPath(transactionId)
    const markedId = await this.#readTransactionMarker(markerPath)
    if (markedId === undefined) return
    if (markedId !== transactionId) throw new Error('plugin cleanup marker does not match its transaction')
    await rm(this.transactionDirectory(transactionId), { recursive: true, force: true })
    await rm(markerPath, { force: true })
    await syncDirectory(this.transactionRoot)
  }

  async #discardTransactionFiles(transactionId) {
    const active = await this.#readActive()
    if (active?.transactionId !== transactionId || !TERMINAL_PHASES.has(active.phase)) {
      throw new Error('plugin transaction must own a terminal journal before cleanup')
    }
    // Keep the cleanup marker outside the directory being removed, so even a
    // partial recursive deletion cannot erase the only record needed to retry.
    await rename(this.activePath, this.#cleanupMarkerPath(transactionId))
    await syncDirectory(this.transactionRoot)
    await this.#finishRetiredCleanup(transactionId)
  }

  async #resumeRetiredCleanup(activeId) {
    for (const name of await readdir(this.transactionRoot)) {
      if (!name.startsWith(CLEANUP_FILE_PREFIX) || !name.endsWith('.json')) continue
      const transactionId = name.slice(CLEANUP_FILE_PREFIX.length, -'.json'.length)
      if (transactionId === activeId || !ID_PATTERN.test(transactionId)) continue
      await this.#finishRetiredCleanup(transactionId).catch(() => {})
    }
  }

  async #advance(transactionId, phase, evidence = {}) {
    if (!PHASES.has(phase)) throw new TypeError('plugin transaction phase is invalid')
    const journal = await this.#readJournal(transactionId)
    const expected = LINEAR_NEXT.get(journal.phase)
    const rollback = phase === 'ROLLING_BACK'
      && !TERMINAL_PHASES.has(journal.phase)
    const rolledBack = phase === 'ROLLED_BACK' && journal.phase === 'ROLLING_BACK'
    const failedBeforeActivation = phase === 'FAILED' && STAGING_ONLY_PHASES.has(journal.phase)
    if (phase !== expected && !rollback && !rolledBack && !failedBeforeActivation) {
      throw new Error(`plugin transaction cannot advance from ${journal.phase} to ${phase}`)
    }
    return this.#writeJournal({
      ...journal,
      phase,
      ...evidence,
      updatedAt: new Date().toISOString(),
    })
  }

  async #begin({ operation, pluginIds }) {
    if (typeof operation !== 'string' || operation.length === 0) throw new TypeError('plugin operation is required')
    if (!Array.isArray(pluginIds) || pluginIds.some((name) => typeof name !== 'string' || name.length === 0)) {
      throw new TypeError('pluginIds must be package names')
    }
    await mkdir(this.transactionRoot, { recursive: true })
    if (await this.#readActive() !== undefined) {
      const error = new Error('another plugin dependency change is already in progress')
      error.code = 'PLUGIN_MUTATION_BUSY'
      throw error
    }
    const transactionId = `tx-${randomUUID()}`
    const directory = this.transactionDirectory(transactionId)
    const stageDir = this.stageDirectory(transactionId)
    await mkdir(stageDir, { recursive: true })
    const now = new Date().toISOString()
    const journal = assertJournal({
      schemaVersion: PLUGIN_TRANSACTION_SCHEMA_VERSION,
      transactionId,
      operation,
      pluginIds: [...new Set(pluginIds)].toSorted(),
      phase: 'CREATED',
      createdAt: now,
      updatedAt: now,
    })
    await writeExclusiveJson(this.journalPath(transactionId), journal)
    this.#notify(journal)
    try {
      await writeExclusiveJson(this.activePath, {
        schemaVersion: PLUGIN_TRANSACTION_SCHEMA_VERSION,
        transactionId,
      })
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      if (error?.code === 'EEXIST') {
        const busy = new Error('another plugin dependency change is already in progress')
        busy.code = 'PLUGIN_MUTATION_BUSY'
        throw busy
      }
      throw error
    }
    try {
      await this.#advance(transactionId, 'METADATA_READY')
      await this.#advance(transactionId, 'COMPATIBILITY_APPROVED')
      await this.#advance(transactionId, 'PACKAGE_PREFETCHED')
      for (const name of PROFILE_INPUTS) {
        await copyLeafIfPresent(join(this.profileDir, name), join(stageDir, name))
      }
      if (!await pathExists(join(stageDir, 'package.json'))) {
        throw new Error('Desktop plugin profile manifest is missing')
      }
      const activationBaseline = await activationFileDigests(stageDir)
      await normalizeLocalDependencyPaths(stageDir, this.profileDir)
      const staged = await this.#advance(transactionId, 'STAGING_READY', { activationBaseline })
      return new StagedPluginTransaction(this, staged)
    } catch (error) {
      await this.#advance(transactionId, 'FAILED').catch(() => {})
      await this.#clearActive(transactionId).catch(() => {})
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  begin(options) {
    return this.#enqueue(() => this.#begin(options))
  }

  advance(transactionId, phase) {
    return this.#enqueue(() => this.#advance(transactionId, phase))
  }

  async #cancel(transactionId) {
    const journal = await this.#readActive()
    if (journal?.transactionId !== assertTransactionId(transactionId)) return false
    if (!STAGING_ONLY_PHASES.has(journal.phase)) {
      throw new Error('an activated plugin transaction must be rolled back through its profile archive')
    }
    await this.#advance(transactionId, 'FAILED')
    await this.#discardTransactionFiles(transactionId)
    return true
  }

  cancel(transactionId) {
    return this.#enqueue(() => this.#cancel(transactionId))
  }

  #stagedArchive(transactionId) {
    return new UserPluginArchive({
      profileDir: this.profileDir,
      archiveDir: this.backupDirectory(transactionId),
      restoreProfilePaths: ACTIVATION_FILES,
    })
  }

  #profileRestoreConflict(cause) {
    return Object.assign(new RestoreProfileConflict('plugin profile changed after activation; archived configuration was preserved', { cause }),
      { code: STAGED_PROFILE_CONFLICT })
  }

  #ownsProfileInput(journal, name, hash) {
    return hash === journal.activationBaseline[name] || hash === journal.publishedInputs[name]
      || (name === 'package.json' && [journal.preparedManifest?.before, journal.preparedManifest?.after].includes(hash))
  }

  // Called from Desktop preparation while it already owns the manifest lock.
  async #recordManifestPublication(transactionId, { before, after }) {
    const journal = await this.#readJournal(transactionId)
    if (journal.phase !== 'NEW_ENV_ACTIVATED' || !journal.publishedInputs) throw this.#profileRestoreConflict()
    const previous = typeof before === 'string' ? digest(before) : null
    if (!this.#ownsProfileInput(journal, 'package.json', previous)) throw this.#profileRestoreConflict()
    if (before === after) return
    await this.#writeJournal({
      ...journal, preparedManifest: { before: previous, after: digest(after) }, updatedAt: new Date().toISOString(),
    }, { notify: false })
  }

  async #assertRestoreOwnership(journal) {
    if (!journal.publishedInputs) return
    let current
    try {
      current = await activationFileDigests(this.profileDir)
    } catch (error) {
      throw this.#profileRestoreConflict(error)
    }
    if (ACTIVATION_FILES.some(name => !this.#ownsProfileInput(journal, name, current[name]))) {
      throw this.#profileRestoreConflict()
    }
  }

  async #publishStagedProfile(journal, stageDir) {
    const { transactionId, activationBaseline } = journal
    const stagedNodeModules = join(stageDir, 'node_modules')
    const stagedNodeModulesStatus = await lstatIfPresent(stagedNodeModules)
    if (stagedNodeModulesStatus === undefined || !stagedNodeModulesStatus.isDirectory() || stagedNodeModulesStatus.isSymbolicLink()) {
      throw new Error('staged plugin dependency tree is missing')
    }
    const liveInputs = await activationFileDigests(this.profileDir)
    if (!activationBaseline || ACTIVATION_FILES.some(name => liveInputs[name] !== activationBaseline[name])) {
      throw new RestoreProfileConflict('plugin profile changed while the dependency update was being prepared; retry the plugin operation')
    }
    const publishedInputs = await activationFileDigests(stageDir)
    await this.#advance(transactionId, 'RUNTIME_STOPPING', { publishedInputs })
    let archiveTransaction
    try {
      const transactionArchive = this.#stagedArchive(transactionId)
      archiveTransaction = await transactionArchive.begin({
        operation: journal.operation,
        nodeModulesTransfer: 'move',
      })
      await this.#advance(transactionId, 'OLD_ENV_ARCHIVED')
      const liveNodeModules = join(this.profileDir, 'node_modules')
      if (await pathExists(liveNodeModules)) {
        throw new Error('live plugin dependency tree was not atomically archived')
      }
      await rename(stagedNodeModules, liveNodeModules)
      await relocateDependencyLinks(stagedNodeModules, liveNodeModules)
      await syncDirectory(this.profileDir)
      for (const name of ACTIVATION_FILES) {
        await replaceLeafFromStage(join(stageDir, name), join(this.profileDir, name))
      }
      await archiveTransaction.markApplied()
      await this.#advance(transactionId, 'NEW_ENV_ACTIVATED')
    } catch (error) {
      if (archiveTransaction !== undefined) {
        await this.#advance(transactionId, 'ROLLING_BACK').catch(() => {})
        try {
          await this.#assertRestoreOwnership(await this.#readJournal(transactionId))
          await archiveTransaction.rollback()
          await this.#advance(transactionId, 'ROLLED_BACK').catch(() => {})
          await this.#clearActive(transactionId).catch(() => {})
        } catch (rollbackError) {
          throw new Error('plugin activation failed and rollback was incomplete', {
            cause: new AggregateError([error, rollbackError]),
          })
        }
      } else {
        // Archive creation failed before the live dependency tree was moved.
        // Release the active transaction marker so future mutations are not wedged.
        await this.#advance(transactionId, 'ROLLING_BACK').catch(() => {})
        await this.#advance(transactionId, 'ROLLED_BACK').catch(() => {})
        await this.#clearActive(transactionId).catch(() => {})
      }
      throw error
    }
    return archiveTransaction
  }

  async #activate(transactionId, { validateActivated, result } = {}) {
    if (validateActivated !== undefined && typeof validateActivated !== 'function') {
      throw new TypeError('validateActivated must be a function')
    }
    const journal = await this.#readJournal(transactionId)
    if (journal.phase !== 'GRAPH_VALIDATED') throw new Error('plugin transaction is not ready for activation')
    const stageDir = this.stageDirectory(transactionId)
    let archiveTransaction
    try {
      // pnpm can write fresh relative references using the stage as its base.
      await normalizeLocalDependencyPaths(stageDir, stageDir)
      archiveTransaction = await runProfileManifestPublication(this.profileDir,
        () => this.#publishStagedProfile(journal, stageDir), this.onLockCleanupError)
    } catch (error) {
      try {
        const active = await this.#readActive()
        if (active?.transactionId === transactionId && active.phase === 'GRAPH_VALIDATED') await this.#cancel(transactionId)
      } catch (cleanupError) {
        throw new Error('plugin activation failed and staged cleanup was incomplete', { cause: new AggregateError([error, cleanupError]) })
      }
      throw error
    }

    let active = true
    const manager = this
    return Object.freeze({
      result,
      transactionId,
      recordManifestPublication: change => manager.#recordManifestPublication(transactionId, change),
      async validateActivated() {
        if (!active) return false
        if (validateActivated) await validateActivated(manager.profileDir)
        await manager.advance(transactionId, 'MANAGED_LINKS_REPAIRED')
        return true
      },
      async markRuntimeStarting() {
        if (!active) return false
        await manager.advance(transactionId, 'RUNTIME_STARTING')
        return true
      },
      async markRuntimeHealthy() {
        if (!active) return false
        await manager.advance(transactionId, 'RUNTIME_HEALTHY')
        return true
      },
      async commit() {
        if (!active) return false
        const journal = await manager.#readJournal(transactionId)
        if (journal.phase !== 'RUNTIME_HEALTHY') {
          throw new Error(`plugin transaction cannot commit from ${journal.phase}`)
        }
        // Persist the outer commit decision before cleaning up the nested
        // archive. Once this write succeeds rollback is no longer valid, so
        // cleanup failures are retained for startup recovery instead of being
        // misreported as a failed mutation.
        await manager.advance(transactionId, 'COMMITTED')
        active = false
        try {
          await archiveTransaction.commit()
          await manager.#discardTransactionFiles(transactionId)
        } catch {
          // Startup can resume the terminal journal or the retired cleanup marker.
        }
        return true
      },
      rollback() {
        return manager.#enqueue(async () => {
          if (!active) return false
          await runProfileManifestPublication(manager.profileDir, async () => {
            const journal = await manager.#advance(transactionId, 'ROLLING_BACK')
            await manager.#assertRestoreOwnership(journal)
            await archiveTransaction.rollback()
            await manager.#advance(transactionId, 'ROLLED_BACK')
          }, manager.onLockCleanupError)
          active = false
          // Cleanup may be retried, but the live environment is already restored.
          await manager.#discardTransactionFiles(transactionId).catch(() => {})
          return true
        })
      },
    })
  }

  activate(transactionId, options) {
    return this.#enqueue(() => this.#activate(transactionId, options))
  }

  recover({ profileArchive } = {}) {
    return this.#enqueue(async () => {
      await mkdir(this.transactionRoot, { recursive: true })
      const active = await this.#readActive()
      await this.#resumeRetiredCleanup(active?.transactionId)
      if (active === undefined) return Object.freeze({ recovered: false })
      const transactionArchive = this.#stagedArchive(active.transactionId)
      const transactionArchiveState = await transactionArchive.getState()
      const completedHealthy = ['RUNTIME_HEALTHY', 'COMMITTED'].includes(active.phase)
      if (transactionArchiveState.active !== undefined) {
        if (completedHealthy && transactionArchiveState.active.phase === 'applied') {
          await transactionArchive._commit(transactionArchiveState.active.transactionId)
        } else {
          let archiveRecovery
          try {
            archiveRecovery = await runProfileManifestPublication(this.profileDir, async () => {
              if (['archived', 'applied'].includes(transactionArchiveState.active.phase)) {
                await this.#assertRestoreOwnership(active)
              }
              return transactionArchive.recover()
            }, this.onLockCleanupError)
          } catch (error) {
            if (error?.code !== STAGED_PROFILE_CONFLICT) throw error
            archiveRecovery = { blocked: true, code: STAGED_PROFILE_CONFLICT, phase: transactionArchiveState.active.phase }
          }
          if (archiveRecovery.blocked === true) {
            return Object.freeze({
              recovered: false,
              blocked: true,
              code: archiveRecovery.code,
              phase: archiveRecovery.phase,
              source: 'staged-plugin-transaction',
            })
          }
        }
      }
      const legacyArchiveState = typeof profileArchive?.getState === 'function'
        ? await profileArchive.getState()
        : { active: undefined }
      if (legacyArchiveState.active !== undefined) {
        throw new Error('profile archive recovery must finish before plugin staging recovery')
      }
      if (!TERMINAL_PHASES.has(active.phase)) {
        if (completedHealthy) {
          await this.#advance(active.transactionId, 'COMMITTED')
        } else {
          if (active.phase !== 'ROLLING_BACK') await this.#advance(active.transactionId, 'ROLLING_BACK')
          await this.#advance(active.transactionId, 'ROLLED_BACK')
        }
      }
      await this.#discardTransactionFiles(active.transactionId)
      return Object.freeze({
        recovered: true,
        transactionId: active.transactionId,
        previousPhase: active.phase,
        outcome: completedHealthy ? 'committed' : 'rolled-back',
      })
    })
  }

  /**
   * Release a blocked staging lock after an explicit profile reset succeeds.
   * Both markers are retained under quarantine names; transaction contents
   * and the nested byte-preserving archive are left untouched.
   */
  quarantineBlockedRecovery() {
    return this.#enqueue(async () => {
      await mkdir(this.transactionRoot, { recursive: true })
      const status = await lstatIfPresent(this.activePath)
      if (status === undefined) return Object.freeze({ quarantined: false, nestedQuarantined: false })

      let transactionId
      try {
        const marker = JSON.parse(await readFile(this.activePath, 'utf8'))
        transactionId = assertTransactionId(marker?.transactionId)
      } catch {
        // An unreadable marker must still be movable out of the active slot.
      }

      const quarantinePath = join(
        this.transactionRoot,
        `blocked-active-${Date.now()}-${randomUUID()}.json`,
      )
      await rename(this.activePath, quarantinePath)
      await syncDirectory(this.transactionRoot)

      let nestedQuarantined = false
      if (transactionId !== undefined) {
        const transactionArchive = new UserPluginArchive({
          profileDir: this.profileDir,
          archiveDir: this.backupDirectory(transactionId),
        })
        const nested = await transactionArchive.quarantineBlockedRecovery().catch(() => ({ quarantined: false }))
        nestedQuarantined = nested.quarantined === true
      }
      return Object.freeze({ quarantined: true, nestedQuarantined })
    })
  }

  list() {
    return this.#enqueue(async () => {
      await mkdir(this.transactionRoot, { recursive: true })
      const names = await readdir(this.transactionRoot)
      const journals = []
      for (const name of names.filter((entry) => ID_PATTERN.test(entry)).toSorted()) {
        try {
          journals.push(await this.#readJournal(name))
        } catch {
          journals.push(Object.freeze({ transactionId: name, phase: 'FAILED', unreadable: true }))
        }
      }
      return Object.freeze(journals)
    })
  }
}
