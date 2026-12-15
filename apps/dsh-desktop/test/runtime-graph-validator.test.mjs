import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createRuntimeBaseline } from '../src/runtime-baseline.mjs'
import { validateProtectedRuntimeGraph } from '../src/runtime-graph-validator.mjs'
import { createRuntimePackagePolicy } from '../src/runtime-package-policy.mjs'

async function fixture({
  lockedVersion = '1.0.0',
  installedName = 'protected-runtime',
  installedVersion = '1.0.0',
  sourceMatches = true,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-graph-'))
  const applicationRoot = join(root, 'application', 'protected-runtime')
  const profileDir = join(root, 'profile')
  const installedRoot = join(profileDir, 'node_modules', 'protected-runtime')
  await Promise.all([applicationRoot, installedRoot].map(path => mkdir(path, { recursive: true })))
  await writeFile(join(applicationRoot, 'package.json'), JSON.stringify({ name: 'protected-runtime', version: '1.0.0' }))
  await writeFile(join(installedRoot, 'package.json'), JSON.stringify({ name: installedName, version: installedVersion }))
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({
    name: 'profile',
    dependencies: { 'protected-runtime': `link:${applicationRoot.replaceAll('\\', '/')}`, 'community-plugin': '1.0.0' },
  }))
  await writeFile(join(profileDir, 'pnpm-lock.yaml'), `
lockfileVersion: '9.0'
importers: { '.': {} }
packages:
  'protected-runtime@${lockedVersion}': {}
snapshots:
  'protected-runtime@${lockedVersion}': {}
`)
  const policy = createRuntimePackagePolicy({ desktopRuntime: ['protected-runtime'] })
  const baseline = await createRuntimeBaseline({
    desktopVersion: '3.5.0',
    runtimeVersion: '1.0.0',
    packageRoots: new Map([['protected-runtime', applicationRoot]]),
    policy,
  })
  const resolveRealPath = async path => path === installedRoot && sourceMatches ? baseline.packages['protected-runtime'].realPath : path
  return { root, profileDir, policy, baseline, resolveRealPath }
}

test('protected graph accepts the baseline version and application source', async () => {
  const value = await fixture()
  try {
    const result = await validateProtectedRuntimeGraph(value)
    assert.equal(result.valid, true)
    assert.match(result.fingerprint, /^[a-f0-9]{64}$/u)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('direct physical version and source conflicts fail closed', async () => {
  const versionConflict = await fixture({ installedVersion: '2.0.0' })
  const sourceConflict = await fixture({ sourceMatches: false })
  try {
    await assert.rejects(() => validateProtectedRuntimeGraph(versionConflict), { code: 'PROTECTED_PACKAGE_VERSION_CONFLICT' })
    await assert.rejects(() => validateProtectedRuntimeGraph(sourceConflict), { code: 'PROTECTED_PACKAGE_SOURCE_CONFLICT' })
  } finally {
    await Promise.all([versionConflict.root, sourceConflict.root].map(path => rm(path, { recursive: true, force: true })))
  }
})

test('manifest removal or replacement of a protected dependency fails closed', async () => {
  const missing = await fixture()
  const replaced = await fixture()
  try {
    await writeFile(join(missing.profileDir, 'package.json'), JSON.stringify({
      name: 'profile',
      dependencies: { 'community-plugin': '1.0.0' },
    }))
    await writeFile(join(replaced.profileDir, 'package.json'), JSON.stringify({
      name: 'profile',
      dependencies: { 'protected-runtime': '1.0.0', 'community-plugin': '1.0.0' },
    }))
    await assert.rejects(() => validateProtectedRuntimeGraph(missing), { code: 'PROTECTED_PACKAGE_MISSING' })
    await assert.rejects(() => validateProtectedRuntimeGraph(replaced), { code: 'PROTECTED_PACKAGE_SOURCE_CONFLICT' })
  } finally {
    await Promise.all([missing.root, replaced.root].map(path => rm(path, { recursive: true, force: true })))
  }
})

test('a malicious top-level package identity is rejected', async () => {
  const value = await fixture({ installedName: 'different-package' })
  try {
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_PACKAGE_IDENTITY_INVALID',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a transitive protected version hidden in the lockfile is rejected', async () => {
  const value = await fixture({ lockedVersion: '0.9.0' })
  try {
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_TRANSITIVE_VERSION_CONFLICT',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a protected transitive package is audited without becoming a required profile root', async () => {
  const value = await fixture()
  const transitiveRoot = join(value.root, 'application', 'protected-transitive')
  try {
    await mkdir(transitiveRoot, { recursive: true })
    await writeFile(join(transitiveRoot, 'package.json'), JSON.stringify({
      name: 'protected-transitive',
      version: '1.0.0',
    }))
    const policy = createRuntimePackagePolicy({
      desktopRuntime: ['protected-runtime', 'protected-transitive'],
    })
    const baseline = await createRuntimeBaseline({
      desktopVersion: '3.5.0',
      runtimeVersion: '1.0.0',
      packageRoots: new Map([
        ['protected-runtime', value.baseline.packages['protected-runtime'].resolvedPath],
        ['protected-transitive', transitiveRoot],
      ]),
      policy,
    })
    const result = await validateProtectedRuntimeGraph({
      ...value,
      baseline,
      policy,
      managedPackageNames: ['protected-runtime'],
    })
    assert.equal(result.valid, true)
    assert.deepEqual(result.protectedLinks.map(entry => entry.name), ['protected-runtime'])
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('an undeclared protected physical copy in the pnpm virtual store is rejected', async () => {
  const value = await fixture()
  const virtualRoot = join(
    value.profileDir,
    'node_modules',
    '.pnpm',
    'protected-runtime@2.0.0',
    'node_modules',
    'protected-runtime',
  )
  try {
    await mkdir(virtualRoot, { recursive: true })
    await writeFile(join(virtualRoot, 'package.json'), JSON.stringify({
      name: 'protected-runtime',
      version: '2.0.0',
    }))
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_PHYSICAL_VERSION_CONFLICT',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a singleton same-version copy from another physical source is rejected', async () => {
  const value = await fixture()
  const virtualRoot = join(
    value.profileDir,
    'node_modules',
    '.pnpm',
    'protected-runtime@1.0.0',
    'node_modules',
    'protected-runtime',
  )
  try {
    await mkdir(virtualRoot, { recursive: true })
    await writeFile(join(virtualRoot, 'package.json'), JSON.stringify({
      name: 'protected-runtime',
      version: '1.0.0',
    }))
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_SINGLETON_SOURCE_CONFLICT',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a lockless legacy plugin with a complete local graph remains usable', async () => {
  const value = await fixture()
  const pluginRoot = join(value.profileDir, 'node_modules', 'community-plugin')
  try {
    await rm(join(value.profileDir, 'pnpm-lock.yaml'))
    await mkdir(pluginRoot, { recursive: true })
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
      name: 'community-plugin',
      version: '1.0.0',
      dependencies: {},
    }))
    const result = await validateProtectedRuntimeGraph(value)
    assert.equal(result.valid, true)
    assert.deepEqual(result.legacyProtectedNodes, [])
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a lockless legacy plugin with no installed package fails closed', async () => {
  const value = await fixture()
  try {
    await rm(join(value.profileDir, 'pnpm-lock.yaml'))
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'COMMUNITY_PACKAGE_MISSING',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a lockless legacy plugin cannot hide another protected Runtime version', async () => {
  const value = await fixture()
  const pluginRoot = join(value.profileDir, 'node_modules', 'community-plugin')
  const nestedProtected = join(pluginRoot, 'node_modules', 'protected-runtime')
  try {
    await rm(join(value.profileDir, 'pnpm-lock.yaml'))
    await mkdir(nestedProtected, { recursive: true })
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
      name: 'community-plugin',
      version: '1.0.0',
      dependencies: { 'protected-runtime': '2.0.0' },
    }))
    await writeFile(join(nestedProtected, 'package.json'), JSON.stringify({
      name: 'protected-runtime',
      version: '2.0.0',
    }))
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_PHYSICAL_VERSION_CONFLICT',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('a lockless legacy plugin cannot hide a second singleton source', async () => {
  const value = await fixture()
  const pluginRoot = join(value.profileDir, 'node_modules', 'community-plugin')
  const nestedProtected = join(pluginRoot, 'node_modules', 'protected-runtime')
  try {
    await rm(join(value.profileDir, 'pnpm-lock.yaml'))
    await mkdir(nestedProtected, { recursive: true })
    await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
      name: 'community-plugin',
      version: '1.0.0',
      dependencies: { 'protected-runtime': '1.0.0' },
    }))
    await writeFile(join(nestedProtected, 'package.json'), JSON.stringify({
      name: 'protected-runtime',
      version: '1.0.0',
    }))
    await assert.rejects(() => validateProtectedRuntimeGraph(value), {
      code: 'PROTECTED_SINGLETON_SOURCE_CONFLICT',
    })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('market preparation restores an omitted managed dependency from the verified application root', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const target = join(value.profileDir, 'node_modules', 'protected-runtime')
  await rm(target, { recursive: true })
  const inputs = { ...value, resolveRealPath: realpath }

  await assert.rejects(() => validateProtectedRuntimeGraph(inputs), { code: 'PROTECTED_PACKAGE_MISSING' })
  await assert.rejects(() => realpath(target), { code: 'ENOENT' })
  const verified = await validateProtectedRuntimeGraph({ ...inputs, restoreMissingManagedLinks: true })

  assert.equal(verified.valid, true)
  assert.equal(await realpath(target), value.baseline.packages['protected-runtime'].realPath)
  assert.equal((await validateProtectedRuntimeGraph(inputs)).fingerprint, verified.fingerprint)
})

test('market preparation preserves an occupied managed path with an invalid package manifest', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const manifest = join(value.profileDir, 'node_modules', 'protected-runtime', 'package.json')
  await writeFile(manifest, '{broken')

  await assert.rejects(() => validateProtectedRuntimeGraph({ ...value, restoreMissingManagedLinks: true }), {
    code: 'PROTECTED_PACKAGE_IDENTITY_INVALID',
  })
  assert.equal(await readFile(manifest, 'utf8'), '{broken')
})

test('market preparation does not restore a link through a redirected node_modules', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const modules = join(value.profileDir, 'node_modules')
  const outside = join(value.root, 'unowned')
  await rm(modules, { recursive: true })
  await mkdir(outside)
  await symlink(outside, modules, process.platform === 'win32' ? 'junction' : 'dir')

  await assert.rejects(() => validateProtectedRuntimeGraph({ ...value, restoreMissingManagedLinks: true }), {
    code: 'PROTECTED_PACKAGE_MISSING',
  })
  await assert.rejects(() => realpath(join(outside, 'protected-runtime')), { code: 'ENOENT' })
})

test('parallel protected and lockless reads stay bounded and preserve deterministic graph order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-audit-order-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const names = Array.from({ length: 17 }, (_, index) => 'protected-' + index)
  const community = Array.from({ length: 17 }, (_, index) => 'legacy-' + index)
  const policy = createRuntimePackagePolicy({ desktopRuntime: names })
  const packages = {}
  const dependencies = {}
  const files = new Map()
  const roots = new Map()
  for (const name of [...names, ...community]) {
    const installed = join(root, 'node_modules', name)
    files.set(join(installed, 'package.json'), { name, version: '1.0.0' })
    roots.set(installed, installed)
    dependencies[name] = '1.0.0'
    if (policy.owns(name)) {
      packages[name] = { resolvedPath: installed, realPath: installed, version: '1.0.0' }
      dependencies[name] = 'link:' + installed.replaceAll('\\', '/')
    }
  }
  let pending = 0
  const peaks = { protected: 0, legacy: 0 }
  const inputs = {
    profileDir: root, policy, managedPackageNames: names, baseline: { packages, packageVersion() {} },
    read: async path => {
      if (path === join(root, 'package.json')) return JSON.stringify({ dependencies })
      if (path === join(root, 'pnpm-lock.yaml')) throw Object.assign(new Error('no lock'), { code: 'ENOENT' })
      const file = files.get(path)
      const kind = policy.owns(file.name) ? 'protected' : 'legacy'
      peaks[kind] = Math.max(peaks[kind], ++pending)
      await new Promise(resolve => setImmediate(resolve))
      pending--
      return JSON.stringify(file)
    },
    inspectPath: async path => assert.ok(roots.has(path)),
    resolveRealPath: async path => roots.get(path),
    listDirectory: async () => [],
  }
  const result = await validateProtectedRuntimeGraph(inputs)
  assert.equal(pending, 0)
  for (const peak of Object.values(peaks)) assert.ok(peak > 1 && peak <= 8)
  assert.deepEqual(result.protectedLinks.map(link => link.name), names.toSorted())
  const reversed = await validateProtectedRuntimeGraph({ ...inputs, managedPackageNames: names.toReversed() })
  assert.equal(reversed.fingerprint, result.fingerprint)
})

test('a slow earlier validation failure prevents later repair and wins over faster failures', async t => {
  const value = await fixture({ installedVersion: '2.0.0' })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const { profileDir, baseline } = value
  const name = 'z-omitted'
  const target = join(profileDir, 'node_modules', name)
  const policy = createRuntimePackagePolicy({ desktopRuntime: ['protected-runtime', name, 'zz-missing'] })
  const applicationRoot = baseline.packages['protected-runtime'].resolvedPath
  const path = join(profileDir, 'package.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  manifest.dependencies[name] = 'link:' + applicationRoot.replaceAll('\\', '/')
  await writeFile(path, JSON.stringify(manifest))
  const packages = { ...baseline.packages, [name]: baseline.packages['protected-runtime'] }
  await assert.rejects(validateProtectedRuntimeGraph({
    ...value, policy, baseline: { ...baseline, packages }, restoreMissingManagedLinks: true,
    read: async (file, encoding) => {
      if (file === join(profileDir, 'node_modules', 'protected-runtime', 'package.json')) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      return readFile(file, encoding)
    },
  }), { code: 'PROTECTED_PACKAGE_VERSION_CONFLICT', details: { name: 'protected-runtime', expected: '1.0.0', actual: '2.0.0' } })
  await assert.rejects(realpath(target), { code: 'ENOENT' })
})

test('lockless nested validation wins over a later missing sibling in the same batch', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const { profileDir } = value
  await rm(join(profileDir, 'pnpm-lock.yaml'))
  const path = join(profileDir, 'package.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  manifest.dependencies['z-missing'] = '1.0.0'
  await writeFile(path, JSON.stringify(manifest))
  const parent = join(profileDir, 'node_modules', 'community-plugin')
  const dependency = join(parent, 'node_modules', 'protected-runtime')
  await mkdir(dependency, { recursive: true })
  await writeFile(join(parent, 'package.json'), JSON.stringify({ name: 'community-plugin', version: '1.0.0' }))
  await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'protected-runtime', version: '2.0.0' }))
  await assert.rejects(validateProtectedRuntimeGraph(value), { code: 'PROTECTED_PHYSICAL_VERSION_CONFLICT' })
})
