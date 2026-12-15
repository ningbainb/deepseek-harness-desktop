import { readFileIfPresent } from './read-file-if-present.mjs'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import semver from 'semver'

import { packagePathSegments } from './profile.mjs'
import { PnpmLockGraph } from './pnpm-lock-graph.mjs'
import { lstatIfPresent } from './profile-files.mjs'

// Only independent reads run ahead. Drain each bounded batch before publishing
// results, reporting the first error in graph order or touching any links.
const AUDIT_BATCH_SIZE = 8

async function* orderedReads(names, inspect) {
  for (let start = 0; start < names.length; start += AUDIT_BATCH_SIZE) {
    const batch = names.slice(start, start + AUDIT_BATCH_SIZE)
    const results = await Promise.allSettled(batch.map(name => inspect(name)))
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
      yield result.value
    }
  }
}

function graphError(code, message, details = {}) {
  const error = new Error(message)
  error.code = code
  error.details = Object.freeze(details)
  return error
}

function communityDependencyNames(manifest, policy) {
  return Object.keys(manifest.dependencies ?? {}).filter(name => !policy.owns(name))
}

async function readDirectoryIfPresent(path, listDirectory) {
  try {
    return await listDirectory(path, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function virtualStorePrefix(name) {
  return `${name.replace('/', '+')}@`
}

async function readInstalledPackage(root, read) {
  try {
    return JSON.parse(await read(join(root, 'package.json'), 'utf8'))
  } catch (error) {
    throw graphError('COMMUNITY_PACKAGE_INVALID', 'an installed community package is unreadable', {
      cause: error?.code,
    })
  }
}

async function installedPackageEntries(nodeModulesRoot, listDirectory) {
  const entries = await readDirectoryIfPresent(nodeModulesRoot, listDirectory)
  const packages = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const entryRoot = join(nodeModulesRoot, entry.name)
    if (entry.name.startsWith('@')) {
      for (const scoped of await readDirectoryIfPresent(entryRoot, listDirectory)) {
        if (scoped.name.startsWith('.')) continue
        packages.push({ name: `${entry.name}/${scoped.name}`, root: join(entryRoot, scoped.name) })
      }
      continue
    }
    packages.push({ name: entry.name, root: entryRoot })
  }
  return packages
}

/**
 * Old Desktop profiles can predate pnpm-lock.yaml while still containing a
 * complete installed plugin tree. Audit that physical tree locally instead of
 * deleting the plugin or inventing lockfile evidence. Protected packages must
 * still match the immutable application baseline by version and, for
 * singletons, by real path.
 */
async function inspectLocklessCommunityGraph({
  profileDir,
  names,
  baseline,
  policy,
  read,
  resolveRealPath,
  inspectPath,
  listDirectory,
}) {
  const visited = new Set()
  const protectedNodes = []
  const MAX_PACKAGES = 10_000

  const inspectPackage = async (root, expectedName, preview) => {
    const actualRoot = preview?.actualRoot ?? await resolveRealPath(root)
    if (visited.has(actualRoot)) return
    visited.add(actualRoot)
    if (visited.size > MAX_PACKAGES) {
      throw graphError('COMMUNITY_GRAPH_TOO_LARGE', 'the installed community dependency graph is too large to audit')
    }

    // A preceding subtree may already have visited a later top-level alias.
    // Its speculative metadata (including any read error) is then irrelevant.
    if (preview?.failure) throw preview.failure
    const installed = preview && Object.hasOwn(preview, 'installed')
      ? preview.installed : await readInstalledPackage(root, read)
    if (installed?.name !== expectedName || semver.valid(installed?.version) === null) {
      throw graphError('COMMUNITY_PACKAGE_INVALID', 'an installed community package has an invalid identity', {
        name: expectedName,
      })
    }
    if (policy.owns(expectedName)) {
      const expected = baseline.packages[expectedName]
      if (expected === undefined || installed.version !== expected.version) {
        throw graphError('PROTECTED_PHYSICAL_VERSION_CONFLICT', 'a legacy plugin contains a different protected Runtime version', {
          name: expectedName,
          expected: expected?.version,
          actual: installed.version,
        })
      }
      if (policy.get(expectedName)?.singleton === true && actualRoot !== expected.realPath) {
        throw graphError('PROTECTED_SINGLETON_SOURCE_CONFLICT', 'a legacy plugin contains another protected Runtime source', {
          name: expectedName,
        })
      }
      protectedNodes.push({ name: expectedName, version: installed.version, realPath: actualRoot })
      return
    }

    for (const dependency of await installedPackageEntries(join(root, 'node_modules'), listDirectory)) {
      await inspectPackage(dependency.root, dependency.name)
    }
  }

  const readRoot = async name => {
    const root = join(profileDir, 'node_modules', ...packagePathSegments(name))
    try {
      await inspectPath(root)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw graphError('COMMUNITY_PACKAGE_MISSING', 'an installed community package is missing', { name })
      }
      throw error
    }
    const actualRoot = await resolveRealPath(root)
    const preview = { root, name, actualRoot }
    if (!visited.has(actualRoot) && visited.size + AUDIT_BATCH_SIZE <= MAX_PACKAGES) {
      try { preview.installed = await readInstalledPackage(root, read) }
      catch (error) { preview.failure = error }
    }
    return preview
  }
  for await (const preview of orderedReads([...names].toSorted(), readRoot)) {
    await inspectPackage(preview.root, preview.name, preview)
  }
  return protectedNodes.toSorted((left, right) => left.name.localeCompare(right.name) || left.realPath.localeCompare(right.realPath))
}

async function inspectProtectedVirtualStore({
  profileDir,
  baseline,
  policy,
  read,
  resolveRealPath,
  listDirectory,
}) {
  const virtualStore = join(profileDir, 'node_modules', '.pnpm')
  const entries = await readDirectoryIfPresent(virtualStore, listDirectory)
  const protectedNodes = []
  for (const name of policy.names) {
    const prefix = virtualStorePrefix(name)
    const expected = baseline.packages[name]
    for (const entry of entries.filter((item) => item.isDirectory() && item.name.startsWith(prefix))) {
      const root = join(virtualStore, entry.name, 'node_modules', ...packagePathSegments(name))
      let installed
      try {
        installed = JSON.parse(await read(join(root, 'package.json'), 'utf8'))
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw graphError('PROTECTED_PACKAGE_IDENTITY_INVALID', 'a protected package in the dependency store is unreadable', { name })
      }
      if (installed?.name !== name || semver.valid(installed?.version) === null) {
        throw graphError('PROTECTED_PACKAGE_IDENTITY_INVALID', 'a protected package in the dependency store has an invalid identity', { name })
      }
      if (expected === undefined || installed.version !== expected.version) {
        throw graphError('PROTECTED_PHYSICAL_VERSION_CONFLICT', 'the plugin dependency store contains a different protected Runtime version', {
          name,
          expected: expected?.version,
          actual: installed.version,
        })
      }
      const actualRealPath = await resolveRealPath(root)
      if (policy.get(name)?.singleton === true && actualRealPath !== expected.realPath) {
        throw graphError('PROTECTED_SINGLETON_SOURCE_CONFLICT', 'the plugin dependency store contains another protected Runtime source', {
          name,
        })
      }
      protectedNodes.push({ name, version: installed.version, realPath: actualRealPath })
    }
  }
  return protectedNodes.toSorted((left, right) => left.name.localeCompare(right.name) || left.realPath.localeCompare(right.realPath))
}

function protectedPackageReadError(name, error) {
  const cause = error?.code
  if (cause === 'ENOENT') {
    return graphError('PROTECTED_PACKAGE_MISSING', 'a protected Desktop package is missing', { name, cause })
  }
  const code = ['EACCES', 'EPERM', 'EBUSY', 'ENOTDIR'].includes(cause) ? cause : 'PROTECTED_PACKAGE_UNREADABLE'
  return graphError(code, 'a protected Desktop package is unreadable', { name, cause })
}

async function restoreAbsentManagedLink(profileDir, root, source, name) {
  const directories = new Set([profileDir, join(profileDir, 'node_modules'), dirname(root)])
  try {
    for (const path of directories) {
      const entry = await lstatIfPresent(path)
      if (!entry?.isDirectory() || entry.isSymbolicLink()) return
    }
    // An occupied path, including a dangling link, must still pass the
    // original identity and source checks. Never replace it here.
    if (await lstatIfPresent(root)) return
    await symlink(source, root, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (error?.code !== 'EEXIST') throw protectedPackageReadError(name, error)
  }
}

async function readProtectedPackage({ profileDir, root, expected, name, read, inspectPath, restoreMissingManagedLinks }) {
  const path = join(root, 'package.json')
  const readMetadata = async () => {
    const content = await read(path, 'utf8')
    await inspectPath(root)
    return content
  }
  let content
  try {
    content = await readMetadata()
  } catch (error) {
    if (!restoreMissingManagedLinks || error?.code !== 'ENOENT') throw protectedPackageReadError(name, error)
    await restoreAbsentManagedLink(profileDir, root, expected.resolvedPath, name)
    try {
      content = await readMetadata()
    } catch (retryError) {
      throw protectedPackageReadError(name, retryError)
    }
  }
  try {
    return JSON.parse(content)
  } catch {
    throw graphError('PROTECTED_PACKAGE_IDENTITY_INVALID', 'a protected Desktop package has an invalid manifest', { name })
  }
}

/** Prove the profile graph. Only explicit preparation may restore an absent managed link. */
export async function validateProtectedRuntimeGraph({
  profileDir,
  baseline,
  policy,
  managedPackageNames = policy?.names,
  restoreMissingManagedLinks = false,
  read = readFile,
  resolveRealPath = realpath,
  inspectPath = lstat,
  listDirectory = readdir,
} = {}) {
  if (typeof profileDir !== 'string' || profileDir.length === 0) throw new TypeError('profileDir is required')
  if (!baseline?.packages || typeof baseline.packageVersion !== 'function') throw new TypeError('RuntimeBaseline is required')
  if (!policy || typeof policy.owns !== 'function') throw new TypeError('package policy is required')
  if (!Array.isArray(managedPackageNames) || managedPackageNames.some(name => !policy.owns(name))) {
    throw new TypeError('managed profile package names must belong to the Runtime package policy')
  }
  const manifest = JSON.parse(await read(join(profileDir, 'package.json'), 'utf8'))
  const dependencies = manifest?.dependencies
  if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
    throw graphError('INVALID_PROFILE_MANIFEST', 'plugin environment manifest is invalid')
  }

  const checkedLinks = []
  const checkLink = async (name, repair = false) => {
    const expected = baseline.packages[name]
    if (expected === undefined) {
      throw graphError('PROTECTED_PACKAGE_BASELINE_MISSING', 'a protected package is missing from the Desktop baseline', { name })
    }
    if (!Object.hasOwn(dependencies, name)) {
      throw graphError('PROTECTED_PACKAGE_MISSING', 'a protected Desktop package is missing from the profile manifest', { name })
    }
    const expectedSpec = `link:${expected.resolvedPath.replaceAll('\\', '/')}`
    if (dependencies[name] !== expectedSpec) {
      throw graphError('PROTECTED_PACKAGE_SOURCE_CONFLICT', 'a protected Desktop package no longer points to the application Runtime', { name })
    }
    const root = join(profileDir, 'node_modules', ...packagePathSegments(name))
    let installed
    try {
      installed = await readProtectedPackage({
        profileDir, root, expected, name, read, inspectPath, restoreMissingManagedLinks: repair,
      })
    } catch (error) {
      if (!repair && restoreMissingManagedLinks && error?.code === 'PROTECTED_PACKAGE_MISSING') {
        // Defer writes until all earlier names passed. Recheck the path
        // before restoring anything, including a concurrently occupied path.
        return () => checkLink(name, true)
      }
      throw error
    }
    if (installed?.name !== name || semver.valid(installed?.version) === null) {
      throw graphError('PROTECTED_PACKAGE_IDENTITY_INVALID', 'a protected Desktop package has an invalid identity', { name })
    }
    if (installed.version !== expected.version) {
      throw graphError('PROTECTED_PACKAGE_VERSION_CONFLICT', 'a plugin requires a different protected Runtime package', {
        name,
        expected: expected.version,
        actual: installed.version,
      })
    }
    let actualRealPath
    try {
      actualRealPath = await resolveRealPath(root)
    } catch (error) {
      throw protectedPackageReadError(name, error)
    }
    if (actualRealPath !== expected.realPath) {
      throw graphError('PROTECTED_PACKAGE_SOURCE_CONFLICT', 'a protected Desktop package no longer comes from the application Runtime', { name })
    }
    return { name, version: installed.version, realPath: actualRealPath }
  }
  for await (const result of orderedReads([...new Set(managedPackageNames)].toSorted(), checkLink)) {
    checkedLinks.push(typeof result === 'function' ? await result() : result)
  }

  const lockSource = await readFileIfPresent(join(profileDir, 'pnpm-lock.yaml'), 'utf8', read)
  const communityNames = communityDependencyNames(manifest, policy)
  const legacyProtectedNodes = lockSource === undefined && communityNames.length > 0
    ? await inspectLocklessCommunityGraph({
      profileDir,
      names: communityNames,
      baseline,
      policy,
      read,
      resolveRealPath,
      inspectPath,
      listDirectory,
    })
    : []
  const protectedLockPackages = lockSource === undefined
    ? []
    : PnpmLockGraph.parse(lockSource).protectedPackages(policy)
  for (const entry of protectedLockPackages) {
    const expected = baseline.packages[entry.name]
    if (expected === undefined || semver.valid(entry.version) === null || entry.version !== expected.version) {
      throw graphError('PROTECTED_TRANSITIVE_VERSION_CONFLICT', 'a plugin dependency conflicts with the Desktop Runtime', {
        name: entry.name,
        expected: expected?.version,
        actual: entry.version,
      })
    }
  }

  const protectedStoreNodes = await inspectProtectedVirtualStore({
    profileDir,
    baseline,
    policy,
    read,
    resolveRealPath,
    listDirectory,
  })

  const projection = {
    links: checkedLinks,
    lock: protectedLockPackages.map(({ name, version }) => ({ name, version })),
    store: protectedStoreNodes,
    legacy: legacyProtectedNodes,
  }
  return Object.freeze({
    valid: true,
    protectedLinks: Object.freeze(checkedLinks.map(Object.freeze)),
    protectedLockPackages,
    protectedStoreNodes: Object.freeze(protectedStoreNodes.map(Object.freeze)),
    legacyProtectedNodes: Object.freeze(legacyProtectedNodes.map(Object.freeze)),
    fingerprint: createHash('sha256').update(JSON.stringify(projection)).digest('hex'),
  })
}
