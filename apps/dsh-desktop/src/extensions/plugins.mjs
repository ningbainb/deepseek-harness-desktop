import { readFileIfPresent } from '../read-file-if-present.mjs'
import { execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, win32 } from 'node:path'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import semver from 'semver'
import { parse as parseYaml } from 'yaml'

import { writeFileAtomic, writeJsonAtomic, writeOrderedJsonAtomic } from '../atomic-write-adapter.mjs'
import {
  AGGREGATED_BUNDLES,
  materializeFilesystemPath,
  packagePathSegments,
} from '../profile.mjs'
import { DESKTOP_RUNTIME_PACKAGE_POLICY, PACKAGE_OWNERSHIP } from '../runtime-package-policy.mjs'
import { LEGACY_NBFAST_PACKAGES, NBFAST_PACKAGE } from '../profile-nbfast-migration.mjs'
import { captureProfileSnapshot, readPublishedProfileSnapshot, RestoreProfileConflict, runProfileManifestPublication } from '../profile-files.mjs'
import { assertExternalPluginDescriptor, externalPluginInstallIdentity } from '../external-plugin-source.mjs'
import { assessPluginCompatibility } from './plugin-compatibility.mjs'
import { evaluatePluginCompatibility, readProfileVersionExemptions } from '../skill-market-sdk-adapter.mjs'
import { PluginRegistry } from './plugin-registry.mjs'
import { canonicalDesktopPackage, canonicalPackageEntries, legacyDesktopPackage } from '../desktop-package-identity.mjs'

// The official Runtime adds packages to the isolated profile as its dependency
// graph evolves. Treat the whole official SDK scope as managed so a new peer
// is neither exported as a community plugin nor removed by plugin repair.
const PROTECTED_PACKAGES = Object.freeze({
  has(name) {
    return DESKTOP_RUNTIME_PACKAGE_POLICY.owns(name)
      || LEGACY_NBFAST_PACKAGES.includes(name)
      || (typeof name === 'string' && name.startsWith('@deepseek-ai/'))
  },
})
const MAX_PNPM_PATH_ENTRIES = 64
const MAX_PNPM_PATH_ENTRY_LENGTH = 4_096
const VERSION_PATTERN = /^[a-z0-9][a-z0-9._+~^*<>=|-]*$/i
const SHA512_INTEGRITY_PATTERN = /^sha512-[a-z0-9+/]+={0,2}$/iu
const PNPM_OFFLINE_CACHE_MISS = /\bERR_PNPM_NO_OFFLINE_(?:META|TARBALL)\b/u
const PREBUILT_IM_CONNECT_SPEC = '@michengai/dsh-im-connect@1.0.53'
const UNKNOWN_COMPATIBILITY = Object.freeze({
  status: 'unknown',
  reasons: Object.freeze([Object.freeze({ code: 'compatibility-undeclared' })]),
})
const MANAGED_COMPATIBILITY = Object.freeze({ status: 'compatible', reasons: Object.freeze([]) })
export const DESKTOP_PLUGINS_LOCK_SCHEMA_VERSION = 1
export const PLUGIN_PACKAGE_MANIFEST_READ_ERROR = 'plugin-package-manifest-read-failed'

function unsafeDirectMutationError() {
  const error = new Error('direct Live Profile plugin mutation is disabled; use a staged transaction')
  error.code = 'PLUGIN_STAGING_REQUIRED'
  return error
}

function publicDiagnosticString(value, limit = 256) {
  return typeof value === 'string' ? value.slice(0, limit) : undefined
}

function publicDiagnosticObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const output = {}
  for (const key of ['providerId', 'runtime', 'desktop', 'verifiedAt', 'matrixArtifact']) {
    const item = publicDiagnosticString(value[key])
    if (item !== undefined) output[key] = item
  }
  return Object.keys(output).length > 0 ? Object.freeze(output) : undefined
}

function compatibilityDiagnostic(value) {
  const status = ['compatible', 'unknown', 'incompatible'].includes(value?.status)
    ? value.status
    : 'unknown'
  const reasons = Array.isArray(value?.reasons)
    ? value.reasons.map((reason) => Object.freeze({
      ...(publicDiagnosticString(reason?.code, 96) === undefined ? {} : { code: publicDiagnosticString(reason.code, 96) }),
      ...(publicDiagnosticString(reason?.subject) === undefined ? {} : { subject: publicDiagnosticString(reason.subject) }),
      ...(publicDiagnosticString(reason?.required) === undefined ? {} : { required: publicDiagnosticString(reason.required) }),
      ...(publicDiagnosticString(reason?.actual) === undefined ? {} : { actual: publicDiagnosticString(reason.actual) }),
    }))
    : []
  const details = value?.details
  const requirements = details?.requirements !== null && typeof details?.requirements === 'object' && !Array.isArray(details.requirements)
    ? Object.fromEntries(Object.entries(details.requirements)
      .filter(([, item]) => typeof item === 'string' || Array.isArray(item))
      .map(([key, item]) => [
        key,
        Array.isArray(item)
          ? item.filter((entry) => typeof entry === 'string').map((entry) => entry.slice(0, 256))
          : item.slice(0, 256),
      ]))
    : undefined
  const output = {
    status,
    reasons: Object.freeze(reasons),
    ...(requirements === undefined || Object.keys(requirements).length === 0
      ? {}
      : { requirements: Object.freeze(requirements) }),
    ...(publicDiagnosticObject(details?.tested) === undefined ? {} : { tested: publicDiagnosticObject(details.tested) }),
    ...(publicDiagnosticObject(details?.host) === undefined ? {} : { host: publicDiagnosticObject(details.host) }),
  }
  return Object.freeze(output)
}

/** Return the deterministic, derived desktop compatibility diagnostic for a profile. */
export function createDesktopPluginsLock(inventory) {
  if (!Array.isArray(inventory)) throw new TypeError('plugin inventory must be an array')
  const plugins = inventory.map((plugin) => {
    if (typeof plugin?.name !== 'string' || plugin.name.length === 0) {
      throw new TypeError('plugin inventory item name is invalid')
    }
    return Object.freeze({
      name: plugin.name,
      ...(publicDiagnosticString(plugin.requested) === undefined ? {} : { requested: publicDiagnosticString(plugin.requested) }),
      ...(publicDiagnosticString(plugin.version) === undefined ? {} : { version: publicDiagnosticString(plugin.version) }),
      managedByDesktop: plugin.managedByDesktop === true,
      bundled: plugin.builtIn === true,
      enabled: plugin.enabled === true,
      compatibility: compatibilityDiagnostic(plugin.compatibility),
    })
  })
  return Object.freeze({
    schemaVersion: DESKTOP_PLUGINS_LOCK_SCHEMA_VERSION,
    plugins: Object.freeze(plugins),
  })
}

export function validatePluginSpec(value) {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    throw new TypeError(`invalid plugin package spec: ${JSON.stringify(value)}`)
  }
  if (/\s|[\\;`$]|:\/\//u.test(value) || value.startsWith('-')) {
    throw new TypeError(`invalid plugin package spec: ${JSON.stringify(value)}`)
  }
  let name = value
  let version
  if (value.startsWith('@')) {
    const slash = value.indexOf('/')
    const separator = value.lastIndexOf('@')
    if (slash < 2) throw new TypeError(`invalid plugin package spec: ${JSON.stringify(value)}`)
    if (separator > slash) {
      name = value.slice(0, separator)
      version = value.slice(separator + 1)
    }
  } else {
    const separator = value.lastIndexOf('@')
    if (separator > 0) {
      name = value.slice(0, separator)
      version = value.slice(separator + 1)
    }
  }
  try {
    packagePathSegments(name)
  } catch {
    throw new TypeError(`invalid plugin package spec: ${JSON.stringify(value)}`)
  }
  if (version !== undefined && !VERSION_PATTERN.test(version)) {
    throw new TypeError(`invalid plugin package spec: ${JSON.stringify(value)}`)
  }
  return { name, spec: value }
}

function gitPrepareAllowBuildFromError(error, installSpec) {
  if (typeof installSpec !== 'string' || !installSpec.startsWith('github:')) return undefined
  const message = error instanceof Error ? error.message : String(error)
  if (!message.includes('[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED]')) return undefined

  const sourceMatch = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(#path:[^\s]+)?$/u.exec(installSpec)
  const allowMatch = /(?:^|\r?\n)allowBuilds:\s*\r?\n[ \t]+([^\r\n]{1,4096}): true(?:\r?\n|$)/u.exec(message)
  if (sourceMatch === null || allowMatch === null) return undefined

  const allowedBuild = allowMatch[1]
  if (/\s|[\0\r\n]/u.test(allowedBuild) || allowedBuild.startsWith('-')) return undefined
  const urlSeparator = allowedBuild.lastIndexOf('@https://')
  if (urlSeparator <= 0) return undefined
  const packageName = allowedBuild.slice(0, urlSeparator)
  let parsedPackage
  try {
    parsedPackage = validatePluginSpec(packageName)
  } catch {
    return undefined
  }
  if (parsedPackage.name !== packageName || parsedPackage.version !== undefined) return undefined

  let buildUrl
  try {
    buildUrl = new URL(allowedBuild.slice(urlSeparator + 1))
  } catch {
    return undefined
  }
  if (
    buildUrl.protocol !== 'https:'
    || buildUrl.hostname !== 'codeload.github.com'
    || buildUrl.username
    || buildUrl.password
    || buildUrl.search
  ) return undefined
  const pathMatch = /^\/([^/]+)\/([^/]+)\/tar\.gz\/([a-f0-9]{40,64})$/iu.exec(buildUrl.pathname)
  if (pathMatch === null) return undefined
  const expectedOwner = sourceMatch[1].toLowerCase()
  const expectedRepository = sourceMatch[2].replace(/\.git$/iu, '').toLowerCase()
  if (pathMatch[1].toLowerCase() !== expectedOwner || pathMatch[2].toLowerCase() !== expectedRepository) {
    return undefined
  }
  const expectedHash = sourceMatch[3] ?? ''
  if (buildUrl.hash !== expectedHash) return undefined
  return allowedBuild
}

export function createPluginInventory(manifest, {
  installedManifests = new Map(),
  hostCompatibility,
  compatibilityByName = new Map(),
  updateStates = new Map(),
} = {}) {
  const dependencies = manifest?.dependencies ?? {}
  const bundles = new Set((manifest?.dsh?.profile?.bundles ?? []).map(canonicalDesktopPackage))
  return canonicalPackageEntries(dependencies)
    .map(([name, requested]) => {
      const builtIn = PROTECTED_PACKAGES.has(name)
      const installed = installedManifests.get(name) ?? installedManifests.get(legacyDesktopPackage(name))
      const compatibility = builtIn
        ? MANAGED_COMPATIBILITY
        : compatibilityByName.get(name)
          ?? (hostCompatibility === undefined || typeof hostCompatibility === 'function'
            ? UNKNOWN_COMPATIBILITY
            : assessPluginCompatibility(installed, hostCompatibility))
      const localizedDescription = installed?.description
      const description = typeof localizedDescription === 'string'
        ? localizedDescription
        : typeof localizedDescription?.['zh-CN'] === 'string'
          ? localizedDescription['zh-CN']
          : typeof localizedDescription?.zh === 'string'
            ? localizedDescription.zh
            : typeof localizedDescription?.en === 'string'
              ? localizedDescription.en
              : undefined
      const author = installed?.author
      const publisher = typeof author === 'string'
        ? author
        : typeof author?.name === 'string'
          ? author.name
          : typeof installed?.publisher === 'string'
            ? installed.publisher
            : undefined
      const declaredPermissions = installed?.dsh?.permissions
      return {
        name,
        requested,
        version: typeof installed?.version === 'string' ? installed.version : undefined,
        displayName: typeof installed?.displayName === 'string'
          ? installed.displayName.slice(0, 160)
          : typeof installed?.dsh?.displayName === 'string'
            ? installed.dsh.displayName.slice(0, 160)
            : name,
        description: typeof description === 'string' ? description.slice(0, 320) : undefined,
        publisher: typeof publisher === 'string' ? publisher.slice(0, 120) : undefined,
        permissions: Array.isArray(declaredPermissions)
          ? declaredPermissions.filter((item) => typeof item === 'string').slice(0, 12)
          : [],
        builtIn,
        managedByDesktop: builtIn,
        enabled: bundles.has(name)
          || AGGREGATED_BUNDLES.includes(name)
          || DESKTOP_RUNTIME_PACKAGE_POLICY.get(name)?.ownership === PACKAGE_OWNERSHIP.DESKTOP_SUPPORT,
        compatibility,
        ...(updateStates.get(name) ?? {}),
      }
    })
    .toSorted((left, right) => Number(right.builtIn) - Number(left.builtIn) || left.name.localeCompare(right.name))
}

/**
 * Return the community-owned entries declared by the profile without opening
 * any package below node_modules. This deliberately stays independent from
 * `inventory()`: a partially-written or malformed third-party package.json is
 * exactly the case in which startup recovery still needs to know what it can
 * safely quarantine.
 */
export function createProfileRecoveryCandidates(manifest) {
  const dependencies = manifest?.dependencies !== null
    && typeof manifest?.dependencies === 'object'
    && !Array.isArray(manifest.dependencies)
    ? Object.keys(manifest.dependencies)
    : []
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles)
    ? manifest.dsh.profile.bundles
    : []
  return Object.freeze([...new Set([...dependencies, ...bundles]
    .filter((name) => typeof name === 'string' && name.length > 0 && !PROTECTED_PACKAGES.has(name)))].toSorted())
}

async function readManifest(profileDir) {
  return JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
}

function getProfileBundles(manifest) {
  return manifest.dsh?.profile?.bundles ?? []
}

function setProfileBundles(manifest, bundles) {
  const dsh = manifest.dsh ?? {}
  manifest.dsh = { ...dsh, profile: { ...dsh.profile, bundles: [...bundles] } }
}

async function readInstalledManifest(profileDir, name, signal) {
  try {
    return JSON.parse(await readFile(
      join(profileDir, 'node_modules', ...packagePathSegments(name), 'package.json'),
      { encoding: 'utf8', signal },
    ))
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.code === 'ENOENT') return undefined
    const wrapped = new Error(`failed to inspect installed package manifest for ${name}`, { cause: error })
    wrapped.code = PLUGIN_PACKAGE_MANIFEST_READ_ERROR
    wrapped.packageName = name
    throw wrapped
  }
}

async function readInstalledManifests(profileDir, names) {
  const entries = await Promise.all(names.map(async (name) => [name, await readInstalledManifest(profileDir, name)]))
  return new Map(entries)
}

function requestedVersion(parsed) {
  const suffix = parsed.spec.slice(parsed.name.length)
  return suffix.startsWith('@') ? suffix.slice(1) : 'latest'
}

function compatibilityError(message, code, compatibility) {
  const error = new Error(message)
  error.code = code
  error.userMessage = code === 'PLUGIN_INCOMPATIBLE'
    ? '这个插件与当前版本不兼容，因此没有安装。'
    : '无法确认这个插件与当前版本的兼容性。'
  error.compatibility = compatibility
  return error
}

/**
 * Compatibility is a main-process admission policy, not renderer advice.
 * Unknown and declared-incompatible candidates require separate explicit
 * user decisions. Admission never bypasses the later Bundle, integrity, or
 * protected Runtime graph checks performed in staging.
 */
export function enforceCompatibilityAdmission(compatibility, {
  allowUnknown = false,
  allowIncompatible = false,
} = {}) {
  if (typeof allowUnknown !== 'boolean') throw new TypeError('allowUnknown must be a boolean')
  if (typeof allowIncompatible !== 'boolean') throw new TypeError('allowIncompatible must be a boolean')
  if (!['compatible', 'unknown', 'incompatible'].includes(compatibility?.status)) {
    throw new TypeError('plugin compatibility result is invalid')
  }
  if (compatibility.status === 'incompatible' && !allowIncompatible) {
    throw compatibilityError(
      'plugin is incompatible with the current Desktop Runtime',
      'PLUGIN_INCOMPATIBLE',
      compatibility,
    )
  }
  if (compatibility.status === 'unknown' && !allowUnknown) {
    throw compatibilityError(
      'plugin compatibility requires explicit confirmation',
      'PLUGIN_COMPATIBILITY_CONFIRMATION_REQUIRED',
      compatibility,
    )
  }
  return compatibility
}

function normalizePreserveEnabledNames(value) {
  if (value === undefined) return new Set()
  if (!(value instanceof Set)) {
    throw new TypeError('preserveEnabledNames must be a Set of package names')
  }
  const names = new Set()
  for (const name of value) {
    const parsed = validatePluginSpec(name)
    if (parsed.name !== name || parsed.spec !== name) {
      throw new TypeError('preserveEnabledNames must contain package names without a version')
    }
    names.add(name)
  }
  return names
}

/**
 * A named source keeps its resolved dependency key. An opaque Git or HTTPS
 * source learns its key from the one dependency pnpm changes.
 */
function installedExternalDependency(beforeManifest, afterManifest, identity) {
  const beforeDependencies = beforeManifest?.dependencies ?? {}
  const afterDependencies = afterManifest?.dependencies ?? {}
  const names = new Set([...Object.keys(beforeDependencies), ...Object.keys(afterDependencies)])
  const changedNames = [...names].filter(name => beforeDependencies[name] !== afterDependencies[name])
  if (identity !== undefined) {
    const name = identity.dependencyName
    if (!Object.hasOwn(afterDependencies, name) || typeof afterDependencies[name] !== 'string'
      || (changedNames.length > 0 && !changedNames.includes(name))) {
      throw new Error(`full-access external install did not materialize ${name}`)
    }
    return name
  }
  if (changedNames.length !== 1) {
    throw new Error('full-access external install did not produce one identifiable profile dependency')
  }
  const name = changedNames[0]
  if (validatePluginSpec(name).name !== name || typeof afterDependencies[name] !== 'string') {
    throw new Error('full-access external install returned an invalid profile dependency')
  }
  return name
}

function assertUnmanagedExternalPackage(name) {
  if (PROTECTED_PACKAGES.has(name)) {
    throw new Error(`${name} is a built-in desktop plugin and cannot be replaced by an external source`)
  }
}

function resolveExternalInstall(descriptor) {
  const external = assertExternalPluginDescriptor(descriptor)
  const identity = externalPluginInstallIdentity(external)
  if (identity !== undefined) {
    assertUnmanagedExternalPackage(identity.dependencyName)
    if (identity.packageName !== identity.dependencyName) assertUnmanagedExternalPackage(identity.packageName)
  }
  return { external, identity }
}

async function writeManifest(profileDir, manifest) {
  return writeJsonAtomic(join(profileDir, 'package.json'), manifest)
}

function sameProfileSnapshot(left, right) {
  return left.manifest === right.manifest && left.lock === right.lock
}

export function resolvePnpmCliPath(anchor = import.meta.url) {
  const require = createRequire(anchor)
  return materializeFilesystemPath(join(dirname(require.resolve('pnpm')), 'bin', 'pnpm.mjs'))
}

function pnpmPathDelimiter(platform) {
  return platform === 'win32' ? win32.delimiter : ':'
}

function normalizePnpmPathEntries(value, { platform = process.platform } = {}) {
  if (!Array.isArray(value) || value.length > MAX_PNPM_PATH_ENTRIES) {
    throw new TypeError('pnpm PATH entries must be a bounded array')
  }
  const entryDelimiter = pnpmPathDelimiter(platform)
  const isAbsolutePath = platform === 'win32' ? win32.isAbsolute : isAbsolute
  return Object.freeze(value.map((entry) => {
    if (
      typeof entry !== 'string'
      || entry.length === 0
      || entry.length > MAX_PNPM_PATH_ENTRY_LENGTH
      || /[\0\r\n]/u.test(entry)
      || entry.includes(entryDelimiter)
      || !isAbsolutePath(entry)
    ) {
      throw new TypeError('pnpm PATH entry is invalid')
    }
    return entry
  }))
}

/**
 * Build a child-only pnpm environment. On Windows the conventional `Path`
 * spelling is preserved and all case aliases are collapsed before prepending
 * verified entries, avoiding duplicate case-insensitive environment keys.
 */
export function createPnpmEnvironment({
  pathEntries = [],
  environment = process.env,
  platform = process.platform,
} = {}) {
  if (environment === null || typeof environment !== 'object' || Array.isArray(environment)) {
    throw new TypeError('pnpm environment must be an object')
  }
  if (typeof platform !== 'string' || platform.length === 0) {
    throw new TypeError('pnpm platform is invalid')
  }
  const entries = normalizePnpmPathEntries(pathEntries, { platform })
  const childEnvironment = { ...environment, ELECTRON_RUN_AS_NODE: '1' }
  // With no injected entry, preserve legacy child-environment behavior
  // exactly, including the parent platform's original PATH key casing.
  if (entries.length === 0) return childEnvironment

  const pathKeys = platform === 'win32'
    ? Object.keys(childEnvironment).filter((key) => key.toUpperCase() === 'PATH')
    : ['PATH']
  const pathKey = platform === 'win32' ? pathKeys[0] ?? 'Path' : 'PATH'
  const inheritedPath = childEnvironment[pathKey]
  if (inheritedPath !== undefined && typeof inheritedPath !== 'string') {
    throw new TypeError('pnpm inherited PATH is invalid')
  }
  if (platform === 'win32') {
    for (const key of pathKeys) delete childEnvironment[key]
  }
  childEnvironment[pathKey] = [...entries, inheritedPath]
    .filter((entry) => typeof entry === 'string' && entry.length > 0)
    .join(pnpmPathDelimiter(platform))
  return childEnvironment
}

export function runPnpm({
  pnpmCli,
  profileDir,
  args,
  executable = process.execPath,
  pathEntries = [],
  environment = process.env,
  timeoutMs = 15 * 60 * 1000,
  signal,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('pnpm execution aborted'))
      return
    }
    const childEnvironment = createPnpmEnvironment({ pathEntries, environment })
    const child = spawn(executable, [pnpmCli, ...args], {
      cwd: profileDir,
      env: childEnvironment,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let timer
    const killChildTree = () => {
      if (child.exitCode !== null) return
      if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
      } else {
        child.kill('SIGTERM')
      }
    }
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        killChildTree()
        reject(new Error(`pnpm timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer?.unref?.()
    }
    const onAbort = () => {
      killChildTree()
      reject(new Error('pnpm execution aborted'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })

    let output = ''
    const append = (chunk) => { output = `${output}${chunk.toString('utf8')}`.slice(-20_000) }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.once('error', (error) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      reject(error)
    })
    child.once('close', (code) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      if (code === 0) resolve(output)
      else reject(new Error(`pnpm exited with code ${String(code)}\n${output}`))
    })
  })
}

export class PluginManager {
  constructor({
    profileDir,
    pnpmCli = resolvePnpmCliPath(),
    runner = runPnpm,
    executable = process.execPath,
    registry = new PluginRegistry(),
    hostCompatibility,
    pathEntries = [],
    environment = undefined,
    beforeMutation = async () => {},
    onLockCleanupError,
    profileArchive,
    stagingManager,
    runtimeGraphValidator,
  }) {
    this.profileDir = profileDir
    this.pnpmCli = pnpmCli
    this.runner = runner
    this.executable = executable
    this.registry = registry
    this.hostCompatibility = hostCompatibility
    this.pathEntries = normalizePnpmPathEntries(pathEntries)
    if (environment !== undefined && (environment === null || typeof environment !== 'object' || Array.isArray(environment))) {
      throw new TypeError('plugin manager environment must be an object')
    }
    this.environment = environment === undefined ? undefined : { ...environment }
    if (typeof beforeMutation !== 'function') throw new TypeError('beforeMutation must be a function')
    this.beforeMutation = beforeMutation
    this.onLockCleanupError = onLockCleanupError
    if (profileArchive !== undefined && typeof profileArchive.begin !== 'function') {
      throw new TypeError('profileArchive must provide begin()')
    }
    this.profileArchive = profileArchive
    if (stagingManager !== undefined && typeof stagingManager.begin !== 'function') {
      throw new TypeError('stagingManager must provide begin()')
    }
    if (runtimeGraphValidator !== undefined && typeof runtimeGraphValidator !== 'function') {
      throw new TypeError('runtimeGraphValidator must be a function')
    }
    this.stagingManager = stagingManager
    this.runtimeGraphValidator = runtimeGraphValidator
    this.updateStates = new Map()
    this.queue = Promise.resolve()
  }

  #enqueue(operation) {
    const result = this.queue.then(operation, operation)
    this.queue = result.catch(() => {})
    return result
  }

  #runPnpm(args, profileDir = this.profileDir) {
    return this.runner({
      pnpmCli: this.pnpmCli,
      profileDir,
      executable: this.executable,
      args,
      // Preserve the runner's historical input shape unless Electron main
      // explicitly supplied a child-only PATH prefix.
      ...(this.pathEntries.length === 0 ? {} : { pathEntries: this.pathEntries }),
      ...(this.environment === undefined ? {} : { environment: this.environment }),
    })
  }

  async #validateRuntimeGraph(profileDir, options) {
    if (this.runtimeGraphValidator === undefined) return undefined
    return this.runtimeGraphValidator(profileDir, options)
  }

  #assertBundle(name, installed, enabled = true) {
    if (typeof installed?.dsh?.bundle?.patch !== 'string') throw new Error(`${name} is not a DSH bundle package`)
    if (!enabled || PROTECTED_PACKAGES.has(name)) return
    // A healthy host can silently skip an incompatible bundle. Match its
    // admission rules before activating the staged profile.
    const issue = evaluatePluginCompatibility(installed, readProfileVersionExemptions(this.profileDir))
    if (issue && !issue.exempted) {
      const error = new Error(`${name} ${issue.version} 不支持当前内核 ${issue.runtimeVersion}，请使用兼容的插件版本。`)
      error.code = 'PLUGIN_RUNTIME_INCOMPATIBLE'
      throw error
    }
  }

  async #verifyExactInstall(profileDir, items, enabledNames) {
    let integrities
    if (items.some(item => typeof item.integrity === 'string')) {
      const lock = await readFileIfPresent(join(profileDir, 'pnpm-lock.yaml'), 'utf8')
      if (lock === undefined) throw new Error('installed lockfile is missing')
      integrities = registryLockIntegrities(lock)
    }
    for (const { name, version, spec, integrity } of items) {
      if (typeof integrity === 'string' && integrities.get(spec) !== integrity) {
        throw new Error(`installed lockfile integrity does not match ${spec}`)
      }
      const installed = await readInstalledManifest(profileDir, name)
      if (installed?.name !== name || installed?.version !== version) {
        throw new Error(`installed package identity does not match ${spec}`)
      }
      this.#assertBundle(name, installed, enabledNames === undefined || enabledNames.has(name))
    }
  }

  async #prepareStagedInstall(items, { operation, enabledNames }) {
    if (this.stagingManager === undefined) return undefined
    const staged = await this.stagingManager.begin({
      operation,
      pluginIds: items.map((item) => item.name),
    })
    try {
      const addArgs = ['add', ...items.map((item) => item.spec), '--save-exact']
      // The reviewed IM Connect release has prebuilt dependencies. Keep the
      // existing profile's build policy for every other install and mixed batch.
      if (items.length === 1 && items[0].spec === PREBUILT_IM_CONNECT_SPEC) addArgs.push('--ignore-scripts')
      try {
        await this.#runPnpm([...addArgs, '--offline'], staged.stageDir)
      } catch (error) {
        if (!(error instanceof Error) || !PNPM_OFFLINE_CACHE_MISS.test(error.message)) throw error
        // A store prefetch may only cache the requested tarball. Resolve missing
        // dependencies in the clone before validating or stopping the runtime.
        await this.#runPnpm([...addArgs, '--prefer-offline'], staged.stageDir)
      }
      await this.#verifyExactInstall(staged.stageDir, items, enabledNames)
      const manifest = await readManifest(staged.stageDir)
      const bundles = new Set(getProfileBundles(manifest))
      for (const item of items) {
        if (enabledNames === undefined || enabledNames.has(item.name)) bundles.add(item.name)
        else bundles.delete(item.name)
      }
      setProfileBundles(manifest, bundles)
      await writeManifest(staged.stageDir, manifest)
      await staged.markDependenciesResolved()
      await this.#validateRuntimeGraph(staged.stageDir, { restoreMissingManagedLinks: true })
      await staged.markGraphValidated()
      return staged
    } catch (error) {
      try {
        await staged.cancel()
      } catch (cancelError) {
        throw new Error('staged plugin resolution failed and cleanup was incomplete', {
          cause: new AggregateError([error, cancelError]),
        })
      }
      throw error
    }
  }

  async inventory({ refreshLock = true, signal } = {}) {
    return this.#enqueue(async () => {
      signal?.throwIfAborted()
      const { manifest, expectedProfile } = await this.#readCompatibilitySource(refreshLock, signal)
      const inventory = await this.#inventoryNow(manifest, signal)
      if (expectedProfile) {
        try {
          await this.#writeCompatibilityLock(inventory, expectedProfile)
        } catch (error) {
          // The UI can still display its inventory when the diagnostic lock cannot be refreshed.
          if (!(error instanceof RestoreProfileConflict) && error?.code !== 'FILE_LOCK_TIMEOUT') throw error
        }
      }
      return inventory
    })
  }

  /**
   * Recovery must not depend on reading third-party package manifests. This
   * method reads only the Desktop profile's own manifest, so it remains usable
   * when normal inventory/compatibility inspection is what failed.
   */
  recoveryCandidates() {
    return this.#enqueue(async () => createProfileRecoveryCandidates(await readManifest(this.profileDir)))
  }

  writeCompatibilityLock() {
    return this.#enqueue(async () => {
      const { manifest, expectedProfile, lockReadError } = await this.#readCompatibilitySource(true)
      if (!expectedProfile) throw lockReadError
      return this.#writeCompatibilityLock(await this.#inventoryNow(manifest), expectedProfile)
    })
  }

  /**
   * Inspect the enabled community bundle set without changing the Profile.
   * Missing, malformed, or unreadable third-party manifests become bounded
   * diagnostic rows so the Runtime still gets the first real load attempt.
   */
  inspectCompatibility({ refreshLock = false } = {}) {
    return this.#enqueue(async () => {
      const { manifest, expectedProfile, lockReadError } = await this.#readCompatibilitySource(refreshLock)
      const names = Object.keys(manifest.dependencies ?? {})
      const enabledBundles = new Set(getProfileBundles(manifest))
      const communityNames = names
        .filter((name) => !PROTECTED_PACKAGES.has(name) && enabledBundles.has(name))
        .toSorted()
      const evidence = await this.#readCompatibilityEvidence(communityNames, {
        assessMissing: expectedProfile !== undefined,
        batchSize: 1,
      })
      const diagnostic = {
        changed: false,
        compatible: [],
        incompatible: [],
        unknown: [],
        unavailable: [],
      }
      for (const name of communityNames) {
        const { installed, compatibility, problem } = evidence.get(name)
        const reason = problem === 'manifest-unreadable' ? problem : installed === undefined ? 'manifest-missing' : problem
        if (reason !== undefined) {
          diagnostic.unavailable.push(Object.freeze({ name, reason }))
          continue
        }
        diagnostic[compatibility.status].push(Object.freeze({
          name,
          reasons: compatibility.reasons,
        }))
      }
      if (refreshLock) {
        try {
          if (!expectedProfile) throw lockReadError
          const enabledEvidenceNames = new Set(communityNames)
          const remainingEvidence = await this.#readCompatibilityEvidence(names.filter(name => !enabledEvidenceNames.has(name)), {
            assessMissing: true,
          })
          for (const [name, record] of remainingEvidence) evidence.set(name, record)
          await this.#writeCompatibilityLock(this.#projectInventory(manifest, evidence), expectedProfile)
        } catch (error) {
          diagnostic.lockError = error instanceof RestoreProfileConflict ? 'plugin-profile-changed'
            : error instanceof Error ? error.name : 'unknown'
        }
      }
      return Object.freeze(Object.fromEntries(Object.entries(diagnostic).map(([key, value]) => [
        key,
        Array.isArray(value) ? Object.freeze(value) : value,
      ])))
    })
  }

  async portablePackages() {
    return this.#enqueue(async () => {
      const manifest = await readManifest(this.profileDir)
      const names = Object.keys(manifest.dependencies ?? {})
        .filter((name) => !PROTECTED_PACKAGES.has(name))
        .toSorted()
      // Managed Desktop packages (including repair) are linked from the app.
      // A normal built-in-only profile has no pnpm lock and needs no registry I/O.
      if (names.length === 0) return Object.freeze([])
      const lock = await readFileIfPresent(join(this.profileDir, 'pnpm-lock.yaml'), 'utf8')
      if (lock === undefined) throw new Error('desktop profile lockfile is required for preset export')
      const installed = await readInstalledManifests(this.profileDir, names)
      const integrities = registryLockIntegrities(lock)
      return Object.freeze(names.map((name) => {
        const version = installed.get(name)?.version
        if (typeof version !== 'string' || semver.valid(version) === null) {
          throw new Error(`installed version is unavailable for ${name}`)
        }
        const integrity = integrities.get(`${name}@${version}`)
        if (typeof integrity !== 'string' || !SHA512_INTEGRITY_PATTERN.test(integrity)) {
          throw new Error(`lockfile integrity is unavailable for ${name}@${version}`)
        }
        return Object.freeze({ name, version, integrity })
      }))
    })
  }

  captureSnapshot() {
    return this.#enqueue(() => readPublishedProfileSnapshot(this.profileDir))
  }

  restoreSnapshot(snapshot, { reason = 'manual-restore', expectedProfile, onProfileWrite } = {}) {
    if (
      snapshot === null
      || typeof snapshot !== 'object'
      || typeof snapshot.manifest !== 'string'
      || (snapshot.lock !== undefined && typeof snapshot.lock !== 'string')
    ) {
      throw new TypeError('invalid plugin profile snapshot')
    }
    return this.#enqueue(async () => {
      await this.beforeMutation({ type: 'restore', reason })
      await this.#restoreProfileTransaction(snapshot, expectedProfile, onProfileWrite)
      this.updateStates.clear()
      return true
    })
  }

  async #inventoryNow(manifest, signal) {
    const evidence = await this.#readCompatibilityEvidence(Object.keys(manifest.dependencies ?? {}), { assessMissing: true, signal })
    return this.#projectInventory(manifest, evidence)
  }

  async #readCompatibilitySource(refreshLock, signal) {
    const manifestText = await readFile(join(this.profileDir, 'package.json'), { encoding: 'utf8', signal })
    const manifest = JSON.parse(manifestText)
    if (!refreshLock) return { manifest }
    try {
      const lock = await readFileIfPresent(join(this.profileDir, 'pnpm-lock.yaml'), { encoding: 'utf8', signal })
      return { manifest, expectedProfile: { manifest: manifestText, lock } }
    } catch (lockReadError) {
      signal?.throwIfAborted()
      return { manifest, lockReadError }
    }
  }

  async #readCompatibilityEvidence(names, { assessMissing, batchSize = 8, signal }) {
    const inspect = async name => {
      let installed
      try {
        installed = await readInstalledManifest(this.profileDir, name, signal)
      } catch (error) {
        signal?.throwIfAborted()
        return [name, { problem: 'manifest-unreadable', error }]
      }
      if (PROTECTED_PACKAGES.has(name) || (installed === undefined && !assessMissing)) return [name, { installed }]
      try {
        return [name, { installed, compatibility: await this.#assess(installed) }]
      } catch (error) {
        return [name, { installed, problem: 'assessment-unavailable', error }]
      }
    }
    // Bound open files and host assessments even for unusually large profiles.
    const entries = []
    for (let offset = 0; offset < names.length; offset += batchSize) {
      signal?.throwIfAborted()
      entries.push(...await Promise.all(names.slice(offset, offset + batchSize).map(inspect)))
    }
    signal?.throwIfAborted()
    return new Map(entries)
  }

  #projectInventory(profileManifest, evidence) {
    const failure = evidence.values().find(item => item.problem === 'manifest-unreadable')
      ?? evidence.values().find(item => item.problem === 'assessment-unavailable')
    if (failure !== undefined) throw failure.error
    const installedManifests = new Map()
    const compatibilityByName = new Map()
    for (const [name, { installed, compatibility }] of evidence) {
      installedManifests.set(name, installed)
      if (compatibility !== undefined) compatibilityByName.set(name, compatibility)
    }
    return createPluginInventory(profileManifest, {
      installedManifests,
      hostCompatibility: this.hostCompatibility,
      compatibilityByName,
      updateStates: this.updateStates,
    })
  }

  async #writeCompatibilityLock(inventory, expectedProfile) {
    const lock = createDesktopPluginsLock(inventory)
    const maxAttempts = 5
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await runProfileManifestPublication(this.profileDir, async () => {
          if (!sameProfileSnapshot(await captureProfileSnapshot(this.profileDir), expectedProfile)) {
            throw new RestoreProfileConflict('plugin profile changed during compatibility inspection')
          }
          await writeOrderedJsonAtomic(join(this.profileDir, 'desktop-plugins.lock.json'), lock)
        }, this.onLockCleanupError)
        return lock
      } catch (error) {
        const isTransientLockError = error instanceof Error
          && (error.name === 'FileLockError' || error.code === 'FILE_LOCK_TIMEOUT' || error.code === 'EBUSY' || error.code === 'EPERM')
        if (!isTransientLockError || attempt === maxAttempts) throw error
        await new Promise((resolve) => setTimeout(resolve, 120 * (2 ** (attempt - 1))))
      }
    }
    return lock
  }

  async #assess(manifest) {
    if (this.hostCompatibility === undefined) return UNKNOWN_COMPATIBILITY
    const host = typeof this.hostCompatibility === 'function'
      ? await this.hostCompatibility(manifest)
      : this.hostCompatibility
    return assessPluginCompatibility(manifest, host)
  }

  checkUpdates() {
    return this.#enqueue(async () => {
      const manifest = await readManifest(this.profileDir)
      const names = Object.keys(manifest.dependencies ?? {})
        .filter((name) => !PROTECTED_PACKAGES.has(name))
        .toSorted()
      const installedManifests = await readInstalledManifests(this.profileDir, names)
      const results = await this.registry.check(names)
      const updateEntries = []
      for (const { name, manifest: candidate, error } of results) {
        if (error || candidate === undefined) {
          updateEntries.push([name, { updateError: 'unavailable' }])
          continue
        }
        const installedVersion = installedManifests.get(name)?.version
        const updateCompatibility = await this.#assess(candidate)
        updateEntries.push([name, {
          latestVersion: candidate.version,
          updateAvailable: typeof installedVersion === 'string'
            && semver.valid(installedVersion) !== null
            && semver.gt(candidate.version, installedVersion),
          updateCompatibility,
        }])
      }
      this.updateStates = new Map(updateEntries)
      return this.#inventoryNow(manifest)
    })
  }

  prepare(rawSpec, { allowUnknown = false, allowIncompatible = false, enabled = true } = {}) {
    if (typeof allowUnknown !== 'boolean') throw new TypeError('allowUnknown must be a boolean')
    if (typeof allowIncompatible !== 'boolean') throw new TypeError('allowIncompatible must be a boolean')
    if (typeof enabled !== 'boolean') throw new TypeError('plugin enablement must be a boolean')
    const parsed = validatePluginSpec(rawSpec)
    return this.#enqueue(async () => {
      if (PROTECTED_PACKAGES.has(parsed.name)) throw new Error(`${parsed.name} is a built-in desktop plugin`)
      const candidate = await this.registry.fetchManifest(parsed.name, requestedVersion(parsed))
      const compatibility = await this.#assess(candidate)
      enforceCompatibilityAdmission(compatibility, { allowUnknown, allowIncompatible })
      const spec = `${parsed.name}@${candidate.version}`
      await this.#runPnpm(['store', 'add', spec])
      const previous = await readInstalledManifest(this.profileDir, parsed.name)
      const staging = await this.#prepareStagedInstall([{
        name: parsed.name,
        version: candidate.version,
        spec,
        integrity: typeof candidate.dist?.integrity === 'string' ? candidate.dist.integrity : undefined,
      }], { operation: 'plugin-install', enabledNames: enabled ? undefined : new Set() })
      return Object.freeze({
        name: parsed.name,
        version: candidate.version,
        spec,
        manifest: candidate,
        compatibility,
        ...(enabled ? {} : { enabled: false }),
        ...(staging === undefined ? {} : {
          staging,
          previousVersion: typeof previous?.version === 'string' ? previous.version : undefined,
        }),
      })
    })
  }

  prepareMany(rawSpecs, { allowUnknown = false, enabledNames, validateCandidates } = {}) {
    return this.#enqueue(async () => {
      if (!Array.isArray(rawSpecs) || rawSpecs.length === 0) {
        throw new TypeError('plugin batch must contain at least one package spec')
      }
      if (typeof allowUnknown !== 'boolean') throw new TypeError('allowUnknown must be a boolean')
      if (validateCandidates !== undefined && typeof validateCandidates !== 'function') {
        throw new TypeError('batch candidate validation must be a function')
      }
      if (enabledNames !== undefined && (!Array.isArray(enabledNames) || enabledNames.some((name) => typeof name !== 'string'))) {
        throw new TypeError('enabled plugin names must be an array of package names')
      }

      const parsedByName = new Map()
      for (const rawSpec of rawSpecs) {
        const parsed = validatePluginSpec(rawSpec)
        const exactVersion = requestedVersion(parsed)
        if (semver.valid(exactVersion) === null || parsed.spec !== `${parsed.name}@${exactVersion}`) {
          throw new TypeError(`plugin batch requires an exact version for ${parsed.name}`)
        }
        const previous = parsedByName.get(parsed.name)
        if (previous !== undefined) {
          if (previous.spec !== parsed.spec) {
            throw new TypeError(`conflicting duplicate plugin specs for ${parsed.name}`)
          }
          continue
        }
        if (PROTECTED_PACKAGES.has(parsed.name)) {
          throw new Error(`${parsed.name} is a built-in desktop plugin`)
        }
        parsedByName.set(parsed.name, parsed)
      }

      const queuedManifests = new AbortController()
      const candidates = await Promise.all([...parsedByName.values()].map(async (parsed) => {
        const candidate = await this.registry.fetchManifest(parsed.name, requestedVersion(parsed), {
          queueSignal: queuedManifests.signal,
        })
        if (
          candidate?.name !== parsed.name
          || typeof candidate.version !== 'string'
          || semver.valid(candidate.version) === null
          || candidate.version !== requestedVersion(parsed)
        ) {
          throw new Error(`registry candidate identity does not match ${parsed.spec}`)
        }
        const compatibility = await this.#assess(candidate)
        enforceCompatibilityAdmission(compatibility, { allowUnknown })
        const integrity = candidate.dist?.integrity
        if (typeof integrity !== 'string' || !SHA512_INTEGRITY_PATTERN.test(integrity)) {
          throw new Error(`${parsed.name}@${candidate.version} does not publish a valid sha512 integrity`)
        }
        return Object.freeze({
          name: parsed.name,
          version: candidate.version,
          spec: `${parsed.name}@${candidate.version}`,
          integrity,
          bundle: typeof candidate.dsh?.bundle?.patch === 'string',
          status: compatibility.status,
        })
      })).finally(() => queuedManifests.abort())

      const enabledSet = enabledNames === undefined ? undefined : new Set(enabledNames)
      if (enabledSet !== undefined) {
        for (const name of enabledSet) {
          if (!parsedByName.has(name)) throw new TypeError(`enabled plugin is not present in the batch: ${name}`)
        }
      }

      Object.freeze(candidates)
      if (validateCandidates !== undefined) await validateCandidates(candidates)
      await this.#runPnpm(['store', 'add', ...candidates.map((candidate) => candidate.spec)])
      const previous = await readInstalledManifests(this.profileDir, candidates.map((candidate) => candidate.name))
      const staging = await this.#prepareStagedInstall(candidates, {
        operation: 'plugin-batch-install',
        enabledNames: enabledSet,
      })
      return Object.freeze({
        items: candidates,
        ...(staging === undefined ? {} : {
          staging,
          previousVersions: Object.freeze(Object.fromEntries(candidates.map((candidate) => [
            candidate.name,
            typeof previous.get(candidate.name)?.version === 'string'
              ? previous.get(candidate.name).version
              : undefined,
          ]))),
        }),
      })
    })
  }

  inspect(rawSpec) {
    const parsed = validatePluginSpec(rawSpec)
    return this.#enqueue(async () => {
      if (PROTECTED_PACKAGES.has(parsed.name)) {
        return Object.freeze({ name: parsed.name, requestedSpec: parsed.spec, status: 'managed' })
      }
      const candidate = await this.registry.fetchManifest(parsed.name, requestedVersion(parsed))
      if (candidate?.name !== parsed.name || typeof candidate.version !== 'string' || semver.valid(candidate.version) === null) {
        throw new Error(`registry candidate identity does not match ${parsed.spec}`)
      }
      const compatibility = await this.#assess(candidate)
      const integrity = candidate.dist?.integrity
      return Object.freeze({
        name: parsed.name,
        requestedSpec: parsed.spec,
        version: candidate.version,
        spec: `${parsed.name}@${candidate.version}`,
        integrity: typeof integrity === 'string' && SHA512_INTEGRITY_PATTERN.test(integrity) ? integrity : undefined,
        bundle: typeof candidate.dsh?.bundle?.patch === 'string',
        compatibility,
        status: compatibility.status,
      })
    })
  }

  async #restoreProfileSnapshot(snapshot, { verifyAfterInstall = false, previousLock, onProfileWrite } = {}) {
    const manifestPath = join(this.profileDir, 'package.json')
    const lockPath = join(this.profileDir, 'pnpm-lock.yaml')
    await writeFileAtomic(manifestPath, snapshot.manifest, { mode: 0o666 })
    onProfileWrite?.({ manifest: snapshot.manifest, lock: previousLock })
    if (snapshot.lock === undefined) await rm(lockPath, { force: true })
    else await writeFileAtomic(lockPath, snapshot.lock, { mode: 0o666 })
    onProfileWrite?.(snapshot)
    await this.#runPnpm(snapshot.lock === undefined
      ? ['install', '--offline', '--lockfile=false']
      : ['install', '--offline', '--frozen-lockfile'])
    if (verifyAfterInstall) {
      if (!sameProfileSnapshot(await captureProfileSnapshot(this.profileDir), snapshot)) {
        throw new RestoreProfileConflict('plugin profile changed during restore')
      }
      return
    }
    // pnpm should leave both inputs unchanged, but restore them once more so
    // a future pnpm release cannot widen the rollback snapshot implicitly.
    await writeFileAtomic(manifestPath, snapshot.manifest, { mode: 0o666 })
    if (snapshot.lock === undefined) await rm(lockPath, { force: true })
    else await writeFileAtomic(lockPath, snapshot.lock, { mode: 0o666 })
  }

  #restoreProfileTransaction(snapshot, expectedProfile, onProfileWrite) {
    return runProfileManifestPublication(this.profileDir, async () => {
      let previousLock
      if (expectedProfile !== undefined || onProfileWrite !== undefined) {
        const current = await captureProfileSnapshot(this.profileDir)
        if (expectedProfile !== undefined && !sameProfileSnapshot(current, expectedProfile)) {
          throw new RestoreProfileConflict('plugin profile changed during restore')
        }
        previousLock = current.lock
      }
      await this.#restoreProfileSnapshot(snapshot, { verifyAfterInstall: expectedProfile !== undefined, previousLock, onProfileWrite })
    }, this.onLockCleanupError)
  }

  async #publishProfileChange(snapshot, manifest, operation) {
    const profileAfter = Object.freeze({ manifest: `${JSON.stringify(manifest, null, 2)}\n`, lock: snapshot.lock })
    await runProfileManifestPublication(this.profileDir, async path => {
      const current = await captureProfileSnapshot(this.profileDir)
      if (!sameProfileSnapshot(current, snapshot)) throw new RestoreProfileConflict(`plugin profile changed during ${operation}`)
      await writeFileAtomic(path, profileAfter.manifest, { mode: 0o666 })
    }, this.onLockCleanupError)
    return profileAfter
  }

  async #beginProfileChange(snapshot, manifest, operation, result) {
    const profileAfter = await this.#publishProfileChange(snapshot, manifest, operation)
    let active = true
    return Object.freeze({
      profileAfter,
      result: Object.freeze(result),
      commit() {
        if (!active) return false
        active = false
        return true
      },
      rollback: (expectedProfile = profileAfter) => this.#enqueue(async () => {
        if (!active) return false
        await this.#restoreProfileTransaction(snapshot, expectedProfile)
        active = false
        return true
      }),
    })
  }

  applyPrepared(prepared) {
    if (prepared === null || typeof prepared !== 'object') throw new TypeError('prepared plugin candidate is required')
    const parsed = validatePluginSpec(prepared.spec)
    if (parsed.name !== prepared.name || semver.valid(prepared.version) === null) {
      throw new TypeError('prepared plugin candidate identity is invalid')
    }
    if (prepared.spec !== `${prepared.name}@${prepared.version}`) {
      throw new TypeError('prepared plugin candidate must use an exact version')
    }
    return this.#enqueue(async () => {
      if (PROTECTED_PACKAGES.has(prepared.name)) throw new Error(`${prepared.name} is a built-in desktop plugin`)
      if (this.stagingManager !== undefined && prepared.staging === undefined) throw unsafeDirectMutationError()
      await this.beforeMutation({ type: 'install', name: prepared.name, version: prepared.version })
      if (prepared.staging !== undefined) {
        const result = Object.freeze({
          name: prepared.name,
          version: prepared.version,
          previousVersion: prepared.previousVersion,
          restartRequired: true,
        })
        this.updateStates.delete(prepared.name)
        return prepared.staging.activate({
          profileArchive: this.profileArchive,
          validateActivated: (profileDir) => this.#validateRuntimeGraph(profileDir),
          result,
        })
      }
      const snapshot = await captureProfileSnapshot(this.profileDir)
      const previous = await readInstalledManifest(this.profileDir, prepared.name)
      try {
        await this.#runPnpm(['add', prepared.spec, '--save-exact', '--offline'])
        await this.#verifyExactInstall(this.profileDir, [{
          name: prepared.name,
          version: prepared.version,
          spec: prepared.spec,
          integrity: prepared.manifest?.dist?.integrity,
        }], prepared.enabled === false ? new Set() : undefined)
        const manifest = await readManifest(this.profileDir)
        const bundles = new Set(getProfileBundles(manifest))
        if (prepared.enabled === false) bundles.delete(prepared.name)
        else bundles.add(prepared.name)
        setProfileBundles(manifest, bundles)
        await writeManifest(this.profileDir, manifest)
        this.updateStates.delete(prepared.name)

        let active = true
        const rollback = () => this.#enqueue(async () => {
          if (!active) return false
          active = false
          await this.#restoreProfileSnapshot(snapshot)
          this.updateStates.delete(prepared.name)
          return true
        })
        const transaction = {
          result: Object.freeze({
            name: prepared.name,
            version: prepared.version,
            previousVersion: typeof previous?.version === 'string' ? previous.version : undefined,
            restartRequired: true,
          }),
          commit() {
            if (!active) return false
            active = false
            return true
          },
          rollback,
        }
        return Object.freeze(transaction)
      } catch (error) {
        try {
          await this.#restoreProfileSnapshot(snapshot)
        } catch (rollbackError) {
          throw new Error(
            `plugin mutation failed and rollback failed: ${String(error?.message ?? error).slice(0, 1_000)}; ${String(rollbackError?.message ?? rollbackError).slice(0, 1_000)}`,
            { cause: new AggregateError([error, rollbackError]) },
          )
        }
        throw new Error(
          `plugin mutation failed and was rolled back: ${String(error?.message ?? error).slice(0, 1_000)}`,
          { cause: error },
        )
      }
    })
  }

  applyPreparedBatch(prepared) {
    let items
    try {
      items = validatePreparedBatch(prepared)
    } catch (error) {
      return Promise.reject(error)
    }
    return this.#enqueue(async () => {
      for (const item of items) {
        if (PROTECTED_PACKAGES.has(item.name)) throw new Error(`${item.name} is a built-in desktop plugin`)
      }
      if (this.stagingManager !== undefined && prepared.staging === undefined) throw unsafeDirectMutationError()
      const names = items.map((item) => item.name)
      const versions = items.map((item) => item.version)
      await this.beforeMutation({ type: 'install-batch', names, versions })
      if (prepared.staging !== undefined) {
        const result = Object.freeze({
          plugins: Object.freeze(items.map((item) => Object.freeze({
            name: item.name,
            version: item.version,
            previousVersion: prepared.previousVersions?.[item.name],
          }))),
          restartRequired: true,
          activation: Object.freeze({
            mode: 'restart',
            reason: 'runtime-bundle-graph-changed',
          }),
        })
        for (const name of names) this.updateStates.delete(name)
        return prepared.staging.activate({
          profileArchive: this.profileArchive,
          validateActivated: (profileDir) => this.#validateRuntimeGraph(profileDir),
          result,
        })
      }
      const snapshot = await captureProfileSnapshot(this.profileDir)
      const previous = await readInstalledManifests(this.profileDir, names)
      try {
        await this.#runPnpm(['add', ...items.map((item) => item.spec), '--save-exact', '--offline'])
        await this.#verifyExactInstall(this.profileDir, items)

        const manifest = await readManifest(this.profileDir)
        const bundles = new Set(getProfileBundles(manifest))
        for (const item of items) bundles.add(item.name)
        setProfileBundles(manifest, bundles)
        await writeManifest(this.profileDir, manifest)
        for (const name of names) this.updateStates.delete(name)

        let active = true
        const rollback = () => this.#enqueue(async () => {
          if (!active) return false
          active = false
          await this.#restoreProfileSnapshot(snapshot)
          for (const name of names) this.updateStates.delete(name)
          return true
        })
        return Object.freeze({
          result: Object.freeze({
            plugins: Object.freeze(items.map((item) => Object.freeze({
              name: item.name,
              version: item.version,
              previousVersion: typeof previous.get(item.name)?.version === 'string'
                ? previous.get(item.name).version
                : undefined,
            }))),
            restartRequired: true,
            activation: Object.freeze({
              mode: 'restart',
              reason: 'runtime-bundle-graph-changed',
            }),
          }),
          commit() {
            if (!active) return false
            active = false
            return true
          },
          rollback,
        })
      } catch (error) {
        try {
          await this.#restoreProfileSnapshot(snapshot)
        } catch (rollbackError) {
          throw new Error(
            `plugin batch mutation failed and rollback failed: ${String(error?.message ?? error).slice(0, 1_000)}; ${String(rollbackError?.message ?? rollbackError).slice(0, 1_000)}`,
            { cause: new AggregateError([error, rollbackError]) },
          )
        }
        throw new Error(
          `plugin batch mutation failed and was rolled back: ${String(error?.message ?? error).slice(0, 1_000)}`,
          { cause: error },
        )
      }
    })
  }

  prepareRemoval(rawName) {
    const { name } = validatePluginSpec(rawName)
    if (name !== rawName) throw new TypeError('plugin removal requires a package name without a version')
    if (PROTECTED_PACKAGES.has(name)) throw new Error(`${name} is a built-in desktop plugin and cannot be removed`)
    return this.#enqueue(async () => {
      const previous = await readInstalledManifest(this.profileDir, name)
      if (previous === undefined) throw new Error(`${name} is not installed in the desktop profile`)
      if (this.stagingManager === undefined) {
        return Object.freeze({ name, previousVersion: previous.version })
      }
      const staged = await this.stagingManager.begin({
        operation: 'plugin-remove',
        pluginIds: [name],
      })
      try {
        // pnpm 11 no longer accepts --offline on `remove`. Removal only edits
        // the staged profile and never needs to resolve a package from the
        // registry, so omitting it preserves the transactional rollback path.
        await this.#runPnpm(['remove', name], staged.stageDir)
        // Removing the last community package may make pnpm omit the physical
        // directory. Activation still swaps one complete dependency root.
        await mkdir(join(staged.stageDir, 'node_modules'), { recursive: true })
        const manifest = await readManifest(staged.stageDir)
        if (manifest.dependencies) delete manifest.dependencies[name]
        setProfileBundles(manifest, getProfileBundles(manifest).filter(bundle => bundle !== name))
        await writeManifest(staged.stageDir, manifest)
        await staged.markDependenciesResolved()
        await this.#validateRuntimeGraph(staged.stageDir, { restoreMissingManagedLinks: true })
        await staged.markGraphValidated()
        return Object.freeze({
          name,
          previousVersion: previous.version,
          staging: staged,
        })
      } catch (error) {
        try {
          await staged.cancel()
        } catch (cancelError) {
          throw new Error('staged plugin removal failed and cleanup was incomplete', {
            cause: new AggregateError([error, cancelError]),
          })
        }
        throw error
      }
    })
  }

  applyPreparedRemoval(prepared) {
    if (
      prepared === null
      || typeof prepared !== 'object'
      || typeof prepared.name !== 'string'
      || prepared.staging === undefined
    ) {
      throw new TypeError('prepared plugin removal is required')
    }
    const { name } = validatePluginSpec(prepared.name)
    if (name !== prepared.name || PROTECTED_PACKAGES.has(name)) {
      throw new TypeError('prepared plugin removal identity is invalid')
    }
    return this.#enqueue(async () => {
      await this.beforeMutation({ type: 'remove', name })
      this.updateStates.delete(name)
      return prepared.staging.activate({
        profileArchive: this.profileArchive,
        validateActivated: (profileDir) => this.#validateRuntimeGraph(profileDir),
        result: Object.freeze({
          name,
          previousVersion: prepared.previousVersion,
          restartRequired: true,
        }),
      })
    })
  }

  /**
   * Disable incompatible community bundles unless Electron main explicitly
   * supplies their already-approved full-access package names. The manager
   * never reads authorization state itself, so normal startup policy remains
   * fail-closed when no trusted name set is supplied.
   */
  reconcileCompatibility({ preserveEnabledNames, preserveAllEnabled = false } = {}) {
    const preservedNames = normalizePreserveEnabledNames(preserveEnabledNames)
    if (typeof preserveAllEnabled !== 'boolean') throw new TypeError('preserveAllEnabled must be a boolean')
    return this.#enqueue(async () => {
      const snapshot = await captureProfileSnapshot(this.profileDir)
      const manifest = JSON.parse(snapshot.manifest)
      const bundles = new Set(getProfileBundles(manifest))
      const communityNames = Object.keys(manifest.dependencies ?? {})
        .filter((name) => !PROTECTED_PACKAGES.has(name))
        .toSorted()
      const installedManifests = await readInstalledManifests(this.profileDir, communityNames)
      const disabled = []
      const preserved = []
      for (const name of communityNames) {
        if (!bundles.has(name)) continue
        const compatibility = await this.#assess(installedManifests.get(name))
        if (compatibility.status !== 'incompatible') continue
        if (preserveAllEnabled || preservedNames.has(name)) {
          preserved.push(Object.freeze({ name, reasons: compatibility.reasons }))
          continue
        }
        bundles.delete(name)
        disabled.push(Object.freeze({ name, reasons: compatibility.reasons }))
      }
      const reconciliation = {
        changed: disabled.length > 0,
        disabled: Object.freeze(disabled),
        ...(preserved.length === 0 ? {} : { preserved: Object.freeze(preserved) }),
      }
      if (disabled.length === 0) return Object.freeze(reconciliation)
      await this.beforeMutation({ type: 'compatibility-disable', names: disabled.map((item) => item.name) })
      setProfileBundles(manifest, bundles)
      await this.#publishProfileChange(snapshot, manifest, 'compatibility reconciliation')
      return Object.freeze(reconciliation)
    })
  }

  install(rawSpec) {
    const parsed = validatePluginSpec(rawSpec)
    if (PROTECTED_PACKAGES.has(parsed.name)) throw new Error(`${parsed.name} is a built-in desktop plugin`)
    return this.#enqueue(async () => {
      if (this.stagingManager !== undefined) throw unsafeDirectMutationError()
      await this.beforeMutation({ type: 'install', name: parsed.name })
      const previous = await readFile(join(this.profileDir, 'package.json'), 'utf8')
      let added = false
      try {
        await this.#runPnpm(['add', parsed.spec, '--save-exact'])
        added = true
        const packageManifest = JSON.parse(await readFile(
          join(this.profileDir, 'node_modules', ...packagePathSegments(parsed.name), 'package.json'),
          'utf8',
        ))
        this.#assertBundle(parsed.name, packageManifest)
        const manifest = await readManifest(this.profileDir)
        const bundles = new Set(getProfileBundles(manifest))
        bundles.add(parsed.name)
        setProfileBundles(manifest, bundles)
        await writeManifest(this.profileDir, manifest)
        this.updateStates.delete(parsed.name)
        return { name: parsed.name, version: packageManifest.version, restartRequired: true }
      } catch (error) {
        if (added) {
          await this.#runPnpm(['remove', parsed.name]).catch(() => {})
        }
        await writeFile(join(this.profileDir, 'package.json'), previous)
        throw error
      }
    })
  }

  async #materializeExternalPackage(profileDir, external, identity, { expectedName, enabled = true } = {}) {
    const beforeManifest = await readManifest(profileDir)
    const addArgs = ['add', external.installSpec, '--save-exact']
    try {
      await this.#runPnpm(addArgs, profileDir)
    } catch (error) {
      const allowedBuild = gitPrepareAllowBuildFromError(error, external.installSpec)
      if (allowedBuild === undefined) throw error
      await this.#runPnpm([...addArgs, `--allow-build=${allowedBuild}`], profileDir)
    }
    const manifest = await readManifest(profileDir)
    const name = installedExternalDependency(beforeManifest, manifest, identity)
    if (expectedName !== undefined && name !== expectedName) {
      throw new Error(`external plugin identity changed: expected ${expectedName}, received ${name}`)
    }
    assertUnmanagedExternalPackage(name)
    const installed = await readInstalledManifest(profileDir, name)
    if (installed === undefined) throw new Error(`full-access external install did not materialize ${name}`)
    const packageName = identity?.packageName ?? name
    if (installed?.name !== packageName) {
      throw new Error(`external plugin identity changed: installed manifest does not match ${packageName}`)
    }
    this.#assertBundle(name, installed, enabled)
    const bundles = new Set(getProfileBundles(manifest))
    if (enabled) bundles.add(name)
    else bundles.delete(name)
    setProfileBundles(manifest, bundles)
    await writeManifest(profileDir, manifest)
    return { name, version: typeof installed.version === 'string' ? installed.version : external.package.version }
  }

  prepareFullAccessExternal(descriptor, { expectedName, enabled = true } = {}) {
    const { external, identity } = resolveExternalInstall(descriptor)
    if (typeof enabled !== 'boolean') throw new TypeError('external plugin enabled state must be a boolean')
    const validatedExpectedName = expectedName === undefined ? undefined : validatePluginSpec(expectedName).name
    if (validatedExpectedName !== expectedName) throw new TypeError('expected external plugin name is invalid')
    if (this.stagingManager === undefined) {
      return Promise.resolve(Object.freeze({ descriptor: external }))
    }
    return this.#enqueue(async () => {
      const staged = await this.stagingManager.begin({
        operation: 'full-access-external-plugin-install',
        pluginIds: [external.package.name],
      })
      try {
        const { name, version } = await this.#materializeExternalPackage(staged.stageDir, external, identity, { expectedName, enabled })
        await staged.markDependenciesResolved()
        await this.#validateRuntimeGraph(staged.stageDir, { restoreMissingManagedLinks: true })
        await staged.markGraphValidated()
        const previous = await readInstalledManifest(this.profileDir, name)
        return Object.freeze({
          descriptor: external,
          name,
          version,
          previousVersion: typeof previous?.version === 'string' ? previous.version : undefined,
          staging: staged,
        })
      } catch (error) {
        try {
          await staged.cancel()
        } catch (cancelError) {
          throw new Error('full-access plugin staging failed and cleanup was incomplete', {
            cause: new AggregateError([error, cancelError]),
          })
        }
        throw error
      }
    })
  }

  applyPreparedFullAccessExternal(prepared) {
    if (
      prepared === null
      || typeof prepared !== 'object'
      || typeof prepared.name !== 'string'
      || prepared.staging === undefined
    ) {
      throw new TypeError('prepared full-access plugin is required')
    }
    const name = validatePluginSpec(prepared.name).name
    if (name !== prepared.name || PROTECTED_PACKAGES.has(name)) {
      throw new TypeError('prepared full-access plugin identity is invalid')
    }
    return this.#enqueue(async () => {
      await this.beforeMutation({
        type: 'full-access-external-install',
        name,
        sourceId: prepared.descriptor?.sourceId,
        candidateId: prepared.descriptor?.candidateId,
      })
      this.updateStates.delete(name)
      return prepared.staging.activate({
        profileArchive: this.profileArchive,
        validateActivated: (profileDir) => this.#validateRuntimeGraph(profileDir),
        result: Object.freeze({
          name,
          ...(typeof prepared.version === 'string' ? { version: prepared.version } : {}),
          previousVersion: prepared.previousVersion,
          fullAccess: true,
          restartRequired: true,
        }),
      })
    })
  }

  /**
   * Install an already-resolved local plugin after the main process has
   * obtained an explicit full-access user grant. This is deliberately a
   * separate API from `install()`: it accepts only a resolver descriptor and
   * keeps external-source admission separate from registry compatibility.
   * It still requires a DSH bundle and refuses Desktop-managed identities. User consent
   * authorizes the external Runtime code, not replacing the Desktop recovery
   * surface or the reviewed Runtime dependency graph in the normal profile.
  */
  installFullAccessExternal(descriptor) {
    const { external, identity } = resolveExternalInstall(descriptor)
    const sourceId = external.sourceId
    const candidateId = external.candidateId
    return this.#enqueue(async () => {
      if (this.stagingManager !== undefined) throw unsafeDirectMutationError()
      await this.beforeMutation({
        type: 'full-access-external-install',
        name: external.package.name,
        sourceId,
        candidateId,
      })
      const archiveTransaction = await this.profileArchive?.begin({
        operation: 'full-access-external-plugin-install',
        nodeModulesTransfer: 'auto',
      })
      let snapshot
      try {
        snapshot = await captureProfileSnapshot(this.profileDir)
        const { name, version } = await this.#materializeExternalPackage(this.profileDir, external, identity)
        this.updateStates.delete(name)
        await archiveTransaction?.markApplied()

        let active = true
        const rollback = () => this.#enqueue(async () => {
          if (!active) return false
          active = false
          if (archiveTransaction) await archiveTransaction.rollback()
          else if (snapshot) await this.#restoreProfileSnapshot(snapshot)
          this.updateStates.delete(name)
          return true
        })
        return Object.freeze({
          result: Object.freeze({
            name,
            ...(typeof version === 'string' ? { version } : {}),
            fullAccess: true,
            restartRequired: true,
          }),
          async commit() {
            if (!active) return false
            await archiveTransaction?.commit()
            active = false
            return true
          },
          rollback,
        })
      } catch (error) {
        try {
          if (archiveTransaction) await archiveTransaction.rollback()
          else if (snapshot) await this.#restoreProfileSnapshot(snapshot)
        } catch (rollbackError) {
          throw new Error(
            `full-access external plugin mutation failed and rollback failed: ${String(error?.message ?? error).slice(0, 1_000)}; ${String(rollbackError?.message ?? rollbackError).slice(0, 1_000)}`,
            { cause: new AggregateError([error, rollbackError]) },
          )
        }
        throw new Error(
          `full-access external plugin mutation failed and was rolled back: ${String(error?.message ?? error).slice(0, 1_000)}`,
          { cause: error },
        )
      }
    })
  }

  remove(rawName) {
    return this.#enqueue(async () => {
      if (this.stagingManager !== undefined) throw unsafeDirectMutationError()
      const { name } = validatePluginSpec(rawName)
      if (name !== rawName) throw new TypeError('plugin removal requires a package name without a version')
      if (PROTECTED_PACKAGES.has(name)) throw new Error(`${name} is a built-in desktop plugin and cannot be removed`)
      await this.beforeMutation({ type: 'remove', name })
      const snapshot = await captureProfileSnapshot(this.profileDir)
      try {
        await this.#runPnpm(['remove', name])
        const manifest = await readManifest(this.profileDir)
        if (manifest.dependencies) delete manifest.dependencies[name]
        setProfileBundles(manifest, getProfileBundles(manifest).filter(bundle => bundle !== name))
        await writeManifest(this.profileDir, manifest)
        this.updateStates.delete(name)

        let active = true
        const rollback = () => this.#enqueue(async () => {
          if (!active) return false
          active = false
          await this.#restoreProfileSnapshot(snapshot)
          this.updateStates.delete(name)
          return true
        })
        const transaction = {
          result: Object.freeze({ name, restartRequired: true }),
          commit() {
            if (!active) return false
            active = false
            return true
          },
          rollback,
        }
        return Object.freeze(transaction)
      } catch (error) {
        try {
          await this.#restoreProfileSnapshot(snapshot)
        } catch (rollbackError) {
          throw new Error(
            `plugin removal failed and rollback failed: ${String(error?.message ?? error).slice(0, 1_000)}; ${String(rollbackError?.message ?? rollbackError).slice(0, 1_000)}`,
            { cause: new AggregateError([error, rollbackError]) },
          )
        }
        throw new Error(
          `plugin removal failed and was rolled back: ${String(error?.message ?? error).slice(0, 1_000)}`,
          { cause: error },
        )
      }
    })
  }

  setEnabled(rawName, enabled, { dependencySpec } = {}) {
    return this.#enqueue(async () => {
      const parsed = validatePluginSpec(rawName)
      if (parsed.name !== rawName || typeof enabled !== 'boolean') {
        throw new TypeError('plugin enablement requires a package name and boolean state')
      }
      const name = canonicalDesktopPackage(parsed.name)
      if (LEGACY_NBFAST_PACKAGES.includes(name)) throw new Error(`${name} is now provided by ${NBFAST_PACKAGE}`)
      if (!enabled && PROTECTED_PACKAGES.has(name)) {
        throw new Error(`${name} is a built-in desktop plugin and cannot be disabled`)
      }
      const snapshot = await captureProfileSnapshot(this.profileDir)
      const manifest = JSON.parse(snapshot.manifest)
      const dependencies = manifest.dependencies ?? {}
      const installedSpec = dependencies[name]
      if (installedSpec === undefined && (!enabled || typeof dependencySpec !== 'string' || dependencySpec.length === 0)) {
        throw new Error(`${name} is not installed in the desktop profile`)
      }
      if (enabled) {
        const installed = await readInstalledManifest(this.profileDir, name)
        this.#assertBundle(name, installed)
      }
      const bundles = new Set(getProfileBundles(manifest))
      const bundleWasEnabled = bundles.has(name) || AGGREGATED_BUNDLES.includes(name)
      const removedDependencySpec = !enabled && !bundleWasEnabled ? installedSpec : undefined
      const changed = enabled
        ? !bundleWasEnabled || installedSpec === undefined
        : bundleWasEnabled || removedDependencySpec !== undefined
      if (!changed) {
        return Object.freeze({
          result: Object.freeze({ name, enabled, changed: false, restartRequired: false }),
          commit: () => false,
          rollback: async () => false,
        })
      }
      await this.beforeMutation({ type: enabled ? 'enable' : 'disable', name })
      if (enabled) {
        dependencies[name] = installedSpec ?? dependencySpec
        bundles.add(name)
      } else {
        bundles.delete(name)
        if (!bundleWasEnabled) delete dependencies[name]
      }
      manifest.dependencies = dependencies
      setProfileBundles(manifest, bundles)
      return this.#beginProfileChange(snapshot, manifest, 'restore', {
        name,
        enabled,
        changed: true,
        restartRequired: true,
        ...(removedDependencySpec ? { dependencySpec: removedDependencySpec } : {}),
      })
    })
  }

  enterSafeMode() {
    return this.#enqueue(async () => {
      const snapshot = await captureProfileSnapshot(this.profileDir)
      const manifest = JSON.parse(snapshot.manifest)
      const bundles = [...new Set(getProfileBundles(manifest))]
      const disabledDependencies = Object.fromEntries(
        Object.entries(manifest.dependencies ?? {}).filter(([name]) => !PROTECTED_PACKAGES.has(name)),
      )
      const disabled = [...new Set([
        ...bundles.filter((name) => !PROTECTED_PACKAGES.has(name)),
        ...Object.keys(disabledDependencies),
      ])].toSorted()
      if (disabled.length === 0) {
        return Object.freeze({
          result: Object.freeze({
            disabled: Object.freeze([]),
            disabledDependencies: Object.freeze({}),
            changed: false,
            restartRequired: false,
          }),
          commit: () => false,
          rollback: async () => false,
        })
      }
      await this.beforeMutation({ type: 'safe-mode', names: disabled })
      setProfileBundles(manifest, bundles.filter(name => PROTECTED_PACKAGES.has(name)))
      for (const name of Object.keys(disabledDependencies)) delete manifest.dependencies[name]
      return this.#beginProfileChange(snapshot, manifest, 'safe mode preparation', {
        disabled: Object.freeze(disabled),
        disabledDependencies: Object.freeze(disabledDependencies),
        changed: true,
        restartRequired: true,
      })
    })
  }
}

function registryLockSpec(key) {
  const start = key.startsWith('/') ? 1 : 0
  const suffix = key.indexOf('(')
  if (suffix === -1) return key.slice(start)
  let depth = 0
  for (const char of key.slice(suffix)) {
    if (char === '(') depth += 1
    else if (char === ')' && depth > 0) depth -= 1
    else if (depth === 0) return undefined
  }
  return depth === 0 ? key.slice(start, suffix) : undefined
}

function registryLockIntegrities(lock) {
  let document
  try {
    document = parseYaml(lock)
  } catch (error) {
    throw new Error('desktop profile lockfile is invalid', { cause: error })
  }
  const packages = document?.packages
  const integrities = new Map()
  if (packages === null || typeof packages !== 'object' || Array.isArray(packages)) return integrities
  for (const [key, value] of Object.entries(packages)) {
    const integrity = value?.resolution?.integrity
    if (typeof integrity !== 'string' || integrity.length === 0) continue
    // Older locks may store a peer-qualified package key. All records for
    // the same exact registry package must agree on its tarball integrity.
    const spec = registryLockSpec(key)
    if (spec === undefined) continue
    const previous = integrities.get(spec)
    integrities.set(spec, previous === undefined || previous === integrity ? integrity : null)
  }
  return integrities
}

function validatePreparedBatchItem(item) {
  if (item === null || typeof item !== 'object') {
    throw new TypeError('prepared plugin batch item is required')
  }
  const parsed = validatePluginSpec(item.spec)
  if (
    parsed.name !== item.name
    || semver.valid(item.version) === null
    || item.spec !== `${item.name}@${item.version}`
  ) {
    throw new TypeError('prepared plugin batch item identity is invalid')
  }
  if (typeof item.integrity !== 'string' || !SHA512_INTEGRITY_PATTERN.test(item.integrity)) {
    throw new TypeError(`prepared plugin batch item integrity is invalid for ${item.name}`)
  }
  return Object.freeze({
    name: item.name,
    version: item.version,
    spec: item.spec,
    integrity: item.integrity,
  })
}

function validatePreparedBatch(prepared) {
  if (prepared === null || typeof prepared !== 'object' || !Array.isArray(prepared.items)) {
    throw new TypeError('prepared plugin batch is required')
  }
  if (prepared.items.length === 0) throw new TypeError('prepared plugin batch must not be empty')
  const names = new Set()
  const items = prepared.items.map((item) => {
    const validated = validatePreparedBatchItem(item)
    if (names.has(validated.name)) {
      throw new TypeError(`prepared plugin batch contains duplicate package ${validated.name}`)
    }
    names.add(validated.name)
    return validated
  })
  return Object.freeze(items)
}
