import assert from 'node:assert/strict'
import fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
import { stringify as stringifyYaml } from 'yaml'

import { resolveExternalPluginSource } from '../src/external-plugin-source.mjs'
import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { BUILTIN_BUNDLES, DESKTOP_PLUGIN_COMPAT_PACKAGES, setAgentTeamProfileEnabled } from '../src/profile.mjs'
import { createHostCompatibility } from '../src/extensions/plugin-compatibility.mjs'
import { PluginRegistry } from '../src/extensions/plugin-registry.mjs'
import {
  DESKTOP_PLUGINS_LOCK_SCHEMA_VERSION,
  PLUGIN_PACKAGE_MANIFEST_READ_ERROR,
  PluginManager,
  createPnpmEnvironment,
  createDesktopPluginsLock,
  createProfileRecoveryCandidates,
  createPluginInventory,
  validatePluginSpec,
} from '../src/extensions/plugins.mjs'

const hostCompatibility = createHostCompatibility({
  desktopVersion: '0.1.9',
  nodeVersion: '24.11.1',
  runtimeVersion: '0.1.0-rc.7',
  packages: { '@deepseek-ai/cordis': '4.0.1' },
})

test('cancelled read-only inventory never reads the profile when its queue entry is reached', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-diagnostic-inventory-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const manifest = join(profileDir, 'package.json')
  await writeFile(manifest, '{"private":true}')
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const manager = new PluginManager({
    profileDir,
    pnpmCli: 'pnpm.mjs',
    registry: { async fetchManifest(name) {
      entered.resolve()
      await release.promise
      return { name, version: '1.0.0' }
    } },
  })
  const previous = manager.inspect('fixture-plugin')
  await entered.promise
  const read = fsPromises.readFile
  let manifestReads = 0
  const mock = t.mock.method(fsPromises, 'readFile', (path, ...args) => {
    if (path === manifest) manifestReads += 1
    return read(path, ...args)
  })
  syncBuiltinESMExports()
  const controller = new AbortController()
  try {
    const result = assert.rejects(manager.inventory({ refreshLock: false, signal: controller.signal }), { name: 'AbortError' })
    controller.abort()
    release.resolve()
    await previous
    await result
    assert.equal(manifestReads, 0)
  } finally {
    release.resolve()
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('plugin spec validation accepts registry packages and rejects command or URL input', () => {
  assert.deepEqual(validatePluginSpec('@community/example@1.2.3'), {
    name: '@community/example',
    spec: '@community/example@1.2.3',
  })
  assert.deepEqual(validatePluginSpec('example@latest'), { name: 'example', spec: 'example@latest' })
  for (const value of ['--global', 'https://example.com/plugin.tgz', 'example;calc', '../plugin', '']) {
    assert.throws(() => validatePluginSpec(value), /plugin package spec/)
  }
})

test('PluginManager forwards validated child-only PATH entries without changing the parent environment', async () => {
  const parentEnvironment = Object.freeze({
    Path: 'C:\\Windows\\System32',
    PATH: 'C:\\discarded-case-alias',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  })
  const windowsChildEnvironment = createPnpmEnvironment({
    environment: parentEnvironment,
    platform: 'win32',
    pathEntries: ['C:\\dsh-managed-git\\cmd'],
  })
  assert.deepEqual(parentEnvironment, {
    Path: 'C:\\Windows\\System32',
    PATH: 'C:\\discarded-case-alias',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  })
  assert.equal(windowsChildEnvironment.Path, 'C:\\dsh-managed-git\\cmd;C:\\Windows\\System32')
  assert.equal(Object.hasOwn(windowsChildEnvironment, 'PATH'), false)
  assert.equal(windowsChildEnvironment.ELECTRON_RUN_AS_NODE, '1')

  const managedGitDirectory = process.platform === 'win32'
    ? 'C:\\dsh-managed-git\\cmd'
    : '/opt/dsh-managed-git/cmd'
  const requestedEntries = [managedGitDirectory]
  const calls = []
  const manager = new PluginManager({
    profileDir: 'profile',
    pnpmCli: 'pnpm.mjs',
    pathEntries: requestedEntries,
    registry: {
      fetchManifest: async () => ({ name: '@community/example', version: '1.0.0' }),
    },
    runner: async (options) => { calls.push(options) },
  })
  requestedEntries[0] = process.platform === 'win32' ? 'C:\\mutated' : '/mutated'
  await manager.prepare('@community/example@1.0.0', { allowUnknown: true })
  assert.deepEqual(calls[0].pathEntries, [managedGitDirectory])
  assert.equal(Object.isFrozen(calls[0].pathEntries), true)

  const proxyEnvironment = { HTTPS_PROXY: 'http://proxy.example:8443', NO_PROXY: 'localhost' }
  const proxiedCalls = []
  const proxiedManager = new PluginManager({
    profileDir: 'profile',
    pnpmCli: 'pnpm.mjs',
    environment: proxyEnvironment,
    registry: {
      fetchManifest: async () => ({ name: '@community/example', version: '1.0.0' }),
    },
    runner: async (options) => { proxiedCalls.push(options) },
  })
  proxyEnvironment.HTTPS_PROXY = 'http://mutated.example:9000'
  await proxiedManager.prepare('@community/example@1.0.0', { allowUnknown: true })
  assert.equal(proxiedCalls[0].environment.HTTPS_PROXY, 'http://proxy.example:8443')
  assert.equal(proxiedCalls[0].environment.NO_PROXY, 'localhost')

  assert.throws(
    () => new PluginManager({ profileDir: 'profile', pnpmCli: 'pnpm.mjs', pathEntries: ['relative'] }),
    /pnpm PATH entry/u,
  )
  assert.throws(
    () => new PluginManager({ profileDir: 'profile', pnpmCli: 'pnpm.mjs', pathEntries: Array(65).fill(managedGitDirectory) }),
    /bounded array/u,
  )
})

test('plugin inventory distinguishes protected built-ins from community bundles', () => {
  const inventory = createPluginInventory({
    dependencies: {
      '@ningbainb/dsh-web-ui-all': 'link:C:/runtime',
      '@community/example': '1.2.3',
      schemastery: 'link:C:/runtime/schemastery',
    },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, '@community/example'] } },
  }, {
    hostCompatibility,
    installedManifests: new Map([
      ['@ningbainb/dsh-web-ui-all', { name: '@ningbainb/dsh-web-ui-all', version: '0.1.15' }],
      ['@community/example', {
        name: '@community/example',
        version: '1.2.3',
        displayName: 'Example Plugin',
        description: { 'zh-CN': '示例能力' },
        author: { name: 'Community Author' },
        dsh: { bundle: { patch: './cordis.patch.yml' }, permissions: ['读取当前项目文件'] },
        peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
      }],
    ]),
  })
  const builtIn = inventory.find((item) => item.name === '@ningbainb/dsh-web-ui-all')
  const community = inventory.find((item) => item.name === '@community/example')
  const compatibilityDependency = inventory.find((item) => item.name === 'schemastery')
  assert.equal(builtIn.builtIn, true)
  assert.equal(builtIn.version, '0.1.15')
  assert.equal(builtIn.compatibility.status, 'compatible')
  assert.equal(community.enabled, true)
  assert.equal(community.version, '1.2.3')
  assert.equal(community.displayName, 'Example Plugin')
  assert.equal(community.description, '示例能力')
  assert.equal(community.publisher, 'Community Author')
  assert.deepEqual(community.permissions, ['读取当前项目文件'])
  assert.equal(community.compatibility.status, 'compatible')
  assert.equal(compatibilityDependency.builtIn, true)
  assert.equal(compatibilityDependency.managedByDesktop, true)
})

test('nbfast displays its product name and resolves under its nbfast package identity', async () => {
  const packageName = '@ningbainb/nbfast'
  const manifest = JSON.parse(await readFile(new URL('../../../packages/nbfast/package.json', import.meta.url), 'utf8'))
  const inventory = createPluginInventory({ dependencies: { [packageName]: 'workspace:*' } }, {
    hostCompatibility,
    installedManifests: new Map([[packageName, manifest]]),
  })
  const plugin = inventory.find(item => item.name === packageName)
  assert.equal(plugin?.displayName, 'nbfast')
  assert.equal(plugin?.builtIn, true)
  assert.equal(plugin?.enabled, true)
})

test('retired nbfast names cannot be installed or enabled as an additional community bundle', async () => {
  const manager = new PluginManager({ profileDir: 'unused', pnpmCli: 'pnpm.mjs',
    registry: { fetchManifest: () => assert.fail('legacy name must be rejected before registry lookup') } })
  for (const name of ['@ningbainb/dsh-fast-ops', '@linxin666/dsh-fast-ops']) {
    await assert.rejects(manager.prepare(name), /built-in desktop plugin/u)
    await assert.rejects(manager.setEnabled(name, true), /provided by @ningbainb\/nbfast/u)
  }
})

test('enabling SSH through its old package name does not register a second copy of the suite component', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-suite-alias-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const name = '@ningbainb/dsh-ssh'
  const oldName = '@linxin666/dsh-ssh'
  const oldManifest = { version: '0.1.15', author: 'original contributor' }
  const restored = createPluginInventory({ dependencies: { [oldName]: '0.1.14', [name]: '0.1.15' } },
    { installedManifests: new Map([[oldName, oldManifest]]) })
  assert.equal(restored.length, 1)
  assert.equal(restored[0].name, name)
  assert.equal(restored[0].requested, '0.1.15')
  assert.equal(restored[0].publisher, 'original contributor')
  const profile = JSON.stringify({ dependencies: { [name]: '0.1.15' }, dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } } })
  await writeFile(join(profileDir, 'package.json'), profile)
  const moduleDir = join(profileDir, 'node_modules', ...name.split('/'))
  await mkdir(moduleDir, { recursive: true })
  await writeFile(join(moduleDir, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs' })
  const transition = await manager.setEnabled(oldName, true)
  assert.deepEqual(transition.result, { name, enabled: true, changed: false, restartRequired: false })
  assert.equal(await readFile(join(profileDir, 'package.json'), 'utf8'), profile)
  assert.throws(() => manager.prepareRemoval(oldName), /built-in desktop plugin/u)
})

test('profile recovery candidates do not inspect broken third-party package manifests', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-recovery-candidates-'))
  const packageName = '@community/opaque'
  try {
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        '@ningbainb/dsh-web-ui-all': 'link:C:/runtime',
        [packageName]: '1.0.0',
      },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, packageName, '@community/bundle-only'] } },
    }, null, 2)}\n`)
    const brokenRoot = join(profileDir, 'node_modules', ...packageName.split('/'))
    await mkdir(brokenRoot, { recursive: true })
    await writeFile(join(brokenRoot, 'package.json'), '{ invalid json')

    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs' })
    assert.deepEqual(await manager.recoveryCandidates(), [
      '@community/bundle-only',
      packageName,
    ])
    assert.deepEqual(createProfileRecoveryCandidates({
      dependencies: { [packageName]: '1.0.0' },
      dsh: { profile: { bundles: [packageName] } },
    }), [packageName])
    await assert.rejects(
      manager.reconcileCompatibility(),
      (error) => error?.code === PLUGIN_PACKAGE_MANIFEST_READ_ERROR && error?.packageName === packageName,
    )
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('desktop plugin diagnostic lock records deterministic compatibility requirements and evidence', () => {
  const lock = createDesktopPluginsLock([{
    name: '@community/example',
    requested: '1.2.3',
    version: '1.2.3',
    managedByDesktop: false,
    builtIn: false,
    enabled: true,
    compatibility: {
      status: 'compatible',
      reasons: [],
      details: {
        requirements: {
          desktop: '>=2.7.0 <3.0.0',
          runtime: '>=0.1.0-rc.7 <0.2.0',
          desktopApi: '^1.2.0',
          capabilities: ['workspace-files.open'],
          surfaces: ['main'],
        },
        tested: { runtime: '0.1.0-rc.7', desktop: '2.7.0' },
      },
    },
  }])
  assert.deepEqual(lock, {
    schemaVersion: DESKTOP_PLUGINS_LOCK_SCHEMA_VERSION,
    plugins: [{
      name: '@community/example',
      requested: '1.2.3',
      version: '1.2.3',
      managedByDesktop: false,
      bundled: false,
      enabled: true,
      compatibility: {
        status: 'compatible',
        reasons: [],
        requirements: {
          desktop: '>=2.7.0 <3.0.0',
          runtime: '>=0.1.0-rc.7 <0.2.0',
          desktopApi: '^1.2.0',
          capabilities: ['workspace-files.open'],
          surfaces: ['main'],
        },
        tested: { runtime: '0.1.0-rc.7', desktop: '2.7.0' },
      },
    }],
  })
})

test('plugin manager writes the derived desktop plugin diagnostic inside the profile', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-lock-'))
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const lock = await manager.writeCompatibilityLock()
    assert.equal(lock.schemaVersion, DESKTOP_PLUGINS_LOCK_SCHEMA_VERSION)
    assert.deepEqual(
      JSON.parse(await readFile(join(profileDir, 'desktop-plugins.lock.json'), 'utf8')),
      lock,
    )
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('startup compatibility and its diagnostic lock use one installed evidence scan', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-compat-scan-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const enabled = '@community/enabled'
  const extraEnabled = '@community/extra'
  const disabled = '@community/disabled'
  const builtIn = BUILTIN_BUNDLES[0]
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'desktop-plugins.lock.json')
  const manifests = new Map()
  for (const name of [enabled, extraEnabled, disabled, builtIn]) {
    const packageDir = join(profileDir, 'node_modules', name)
    await mkdir(packageDir, { recursive: true })
    const path = join(packageDir, 'package.json')
    await writeFile(path, JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    manifests.set(path, name)
  }
  const profile = {
    dependencies: Object.fromEntries([...manifests.values()].map(name => [name, '1.0.0'])),
    dsh: { profile: { bundles: [enabled, extraEnabled, builtIn] } },
  }
  await writeFile(manifestPath, JSON.stringify(profile))

  const reads = []
  let activeEnabledReads = 0
  let peakEnabledReads = 0
  const realReadFile = fsPromises.readFile
  const observe = t.mock.method(fsPromises, 'readFile', async (path, ...args) => {
    const name = manifests.get(path)
    if (name) reads.push(name)
    if (name !== enabled && name !== extraEnabled) return realReadFile(path, ...args)
    activeEnabledReads += 1
    peakEnabledReads = Math.max(peakEnabledReads, activeEnabledReads)
    try {
      await delay(10)
      return await realReadFile(path, ...args)
    } finally {
      activeEnabledReads -= 1
    }
  })
  syncBuiltinESMExports()
  try {
    const assessments = []
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility: manifest => {
      assessments.push(manifest.name)
      return hostCompatibility
    } })
    const diagnostic = await manager.inspectCompatibility({ refreshLock: true })

    assert.equal(diagnostic.lockError, undefined)
    assert.deepEqual(diagnostic.unknown.map(item => item.name), [enabled, extraEnabled])
    assert.deepEqual(reads.toSorted(), [enabled, extraEnabled, disabled, builtIn].toSorted())
    assert.deepEqual(assessments.toSorted(), [enabled, extraEnabled, disabled].toSorted())
    assert.equal(peakEnabledReads, 1)
    const lock = JSON.parse(await readFile(lockPath, 'utf8'))
    assert.deepEqual(new Map(lock.plugins.map(item => [item.name, item.enabled])), new Map([[enabled, true], [extraEnabled, true], [disabled, false], [builtIn, true]]))
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), profile)
  } finally {
    observe.mock.restore()
    syncBuiltinESMExports()
  }
})

test('startup compatibility retains the earlier diagnostic lock if profile inputs change during assessment', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-compat-stale-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const name = '@community/plugin'
  const path = join(profileDir, 'desktop-plugins.lock.json')
  const dependenciesLock = join(profileDir, 'pnpm-lock.yaml')
  const previous = '{"schemaVersion":1,"plugins":[]}\n'
  await writeFile(path, previous)
  await writeFile(dependenciesLock, 'lockfileVersion: 9\n')
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' }, dsh: { profile: { bundles: [name] } } }))
  const packageDir = join(profileDir, 'node_modules', name)
  await mkdir(packageDir, { recursive: true })
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility: async () => {
    await writeFile(dependenciesLock, 'lockfileVersion: 9\nsettings: {}\n')
    return hostCompatibility
  } })

  const diagnostic = await manager.inspectCompatibility({ refreshLock: true })
  assert.deepEqual(diagnostic.unknown.map(item => item.name), [name])
  assert.equal(diagnostic.lockError, 'plugin-profile-changed')
  assert.equal(await readFile(path, 'utf8'), previous)
})

for (const operation of ['inventory', 'writeCompatibilityLock']) {
  test(`${operation} cannot replace a newer manager's diagnostic lock`, async t => {
    const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-compat-publisher-'))
    t.after(() => rm(profileDir, { recursive: true, force: true }))
    const name = '@community/plugin'
    const manifestPath = join(profileDir, 'package.json')
    const lockPath = join(profileDir, 'desktop-plugins.lock.json')
    const manifest = version => ({ dependencies: { [name]: version }, dsh: { profile: { bundles: [name] } } })
    await writeFile(manifestPath, JSON.stringify(manifest('1.0.0')))
    const packageDir = join(profileDir, 'node_modules', name)
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const slow = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility: async () => {
      entered.resolve()
      await resume.promise
      return hostCompatibility
    } })
    const fresh = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const old = slow[operation]()
    // Observe a rejection even if the prerequisite assertions fail.
    old.catch(() => {})
    try {
      await Promise.race([entered.promise, old.then(() => { throw new Error('The old inventory skipped assessment') })])
      await writeFile(manifestPath, JSON.stringify(manifest('2.0.0')))
      assert.equal((await fresh.inspectCompatibility({ refreshLock: true })).lockError, undefined)
      resume.resolve()
      if (operation === 'inventory') assert.equal((await old).find(plugin => plugin.name === name).requested, '1.0.0')
      else await assert.rejects(old, /profile changed during compatibility inspection/u)
      assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).plugins.find(plugin => plugin.name === name).requested, '2.0.0')
    } finally {
      resume.resolve()
      await Promise.allSettled([old])
    }
  })
}

test('inventory remains available when a profile writer prevents diagnostic publication', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-compat-locked-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'desktop-plugins.lock.json')
  const previous = '{"schemaVersion":1,"plugins":[]}\n'
  await writeFile(manifestPath, '{"dependencies":{}}\n')
  await writeFile(lockPath, previous)
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })

  await withFileLock(manifestPath, async () => {
    assert.deepEqual(await manager.inventory(), [])
    assert.equal(await readFile(lockPath, 'utf8'), previous)
  })
})

test('plugin diagnostic readers can see the last complete lock while its replacement is pending', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-lock-replace-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: [] } } }))
  const path = join(profileDir, 'desktop-plugins.lock.json')
  const previous = '{"schemaVersion":1,"plugins":[]}\n'
  await writeFile(path, previous)

  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const realRename = fsPromises.rename
  const replace = t.mock.method(fsPromises, 'rename', async (from, to) => {
    if (to === path) { entered.resolve(); await release.promise }
    return realRename(from, to)
  })
  syncBuiltinESMExports()
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
  const pending = manager.writeCompatibilityLock()
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('Diagnostic write skipped the rename barrier') })])
    assert.equal(await readFile(path, 'utf8'), previous)
    release.resolve()
    const next = await pending
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), next)
  } finally {
    release.resolve()
    await Promise.allSettled([pending])
    replace.mock.restore()
    syncBuiltinESMExports()
  }
})

test('plugin manager lazily checks only community updates and assesses candidates', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-updates-'))
  const checkedNames = []
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        '@ningbainb/dsh-web-ui-all': 'link:C:/runtime',
        '@community/example': '1.2.3',
      },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, '@community/example'] } },
    }))
    for (const [name, packageManifest] of [
      ['@ningbainb/dsh-web-ui-all', { name: '@ningbainb/dsh-web-ui-all', version: '0.1.15' }],
      ['@community/example', {
        name: '@community/example',
        version: '1.2.3',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
      }],
    ]) {
      const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify(packageManifest))
    }
    const registry = {
      check: async (names) => {
        checkedNames.push(...names)
        return names.map((name) => ({
          name,
          manifest: {
            name,
            version: '1.3.0',
            dsh: { bundle: { patch: './cordis.patch.yml' } },
            peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
          },
        }))
      },
    }
    const manager = new PluginManager({ profileDir, registry, hostCompatibility, pnpmCli: 'pnpm.mjs' })
    const inventory = await manager.checkUpdates()
    assert.deepEqual(checkedNames, ['@community/example'])
    const builtIn = inventory.find((item) => item.name === '@ningbainb/dsh-web-ui-all')
    const community = inventory.find((item) => item.name === '@community/example')
    assert.equal(builtIn.latestVersion, undefined)
    assert.equal(community.latestVersion, '1.3.0')
    assert.equal(community.updateAvailable, true)
    assert.equal(community.updateCompatibility.status, 'compatible')
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('candidate preparation enforces compatible, unknown, and incompatible admission', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-prepare-'))
  const calls = []
  let candidate = {
    name: '@community/example',
    version: '2.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
  }
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    const manager = new PluginManager({
      profileDir,
      hostCompatibility,
      pnpmCli: 'pnpm.mjs',
      registry: { fetchManifest: async () => candidate },
      runner: async (options) => { calls.push(options.args) },
    })
    const prepared = await manager.prepare('@community/example@latest')
    assert.equal(prepared.spec, '@community/example@2.0.0')
    assert.equal(prepared.compatibility.status, 'compatible')
    assert.deepEqual(calls, [['store', 'add', '@community/example@2.0.0']])

    candidate = {
      ...candidate,
      version: '2.1.0',
      peerDependencies: undefined,
    }
    await assert.rejects(
      manager.prepare('@community/example@latest'),
      (error) => error.code === 'PLUGIN_COMPATIBILITY_CONFIRMATION_REQUIRED'
        && error.userMessage === '无法确认这个插件与当前版本的兼容性。',
    )
    const unknown = await manager.prepare('@community/example@latest', { allowUnknown: true })
    assert.equal(unknown.compatibility.status, 'unknown')

    candidate = {
      ...candidate,
      version: '3.0.0',
      engines: { node: '>=25' },
    }
    await assert.rejects(
      manager.prepare('@community/example@latest', { allowUnknown: true }),
      (error) => error.code === 'PLUGIN_INCOMPATIBLE'
        && error.userMessage === '这个插件与当前版本不兼容，因此没有安装。',
    )
    const riskAccepted = await manager.prepare('@community/example@latest', {
      allowUnknown: true,
      allowIncompatible: true,
    })
    assert.equal(riskAccepted.compatibility.status, 'incompatible')
    assert.deepEqual(calls.at(-1), ['store', 'add', '@community/example@3.0.0'])
    assert.equal(calls.length, 3)
    await assert.rejects(manager.prepare('@ningbainb/dsh-web-ui-all@latest'), /built-in/u)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('prepared updates apply exact offline versions and can restore the previous profile', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-transaction-'))
  const packageName = '@community/example'
  const packageRoot = join(profileDir, 'node_modules', ...packageName.split('/'))
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [packageName]: '1.2.3' },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, packageName], desktopAgentTeamEnabled: true, customOption: { retained: 1 } } },
  }
  const calls = []
  try {
    await mkdir(packageRoot, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
      name: packageName,
      version: '1.2.3',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    const runner = async ({ args }) => {
      calls.push(args)
      if (args[0] === 'add') {
        const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
        changed.dependencies[packageName] = '2.0.0'
        await writeFile(manifestPath, `${JSON.stringify(changed, null, 2)}\n`)
        await writeFile(lockPath, 'new-lock\n')
        await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
          name: packageName,
          version: '2.0.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
          peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
        }))
      }
    }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const transaction = await manager.applyPrepared({
      name: packageName,
      version: '2.0.0',
      spec: `${packageName}@2.0.0`,
      manifest: {
        name: packageName,
        version: '2.0.0',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      },
      compatibility: { status: 'compatible', reasons: [] },
    })
    assert.deepEqual(calls[0], ['add', `${packageName}@2.0.0`, '--save-exact', '--offline'])
    assert.equal(transaction.result.previousVersion, '1.2.3')
    assert.equal(transaction.result.version, '2.0.0')
    const installed = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(installed.dependencies[packageName], '2.0.0')
    assert.deepEqual(installed.dsh.profile, oldManifest.dsh.profile)

    assert.equal(await transaction.rollback(), true)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.deepEqual(calls[1], ['install', '--offline', '--frozen-lockfile'])
    assert.equal(await transaction.rollback(), false)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('failed prepared mutation rolls itself back before returning an error', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-invalid-transaction-'))
  const packageName = '@community/example'
  const packageRoot = join(profileDir, 'node_modules', ...packageName.split('/'))
  const manifestPath = join(profileDir, 'package.json')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
  }
  const calls = []
  try {
    await mkdir(packageRoot, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    const runner = async ({ args }) => {
      calls.push(args)
      if (args[0] === 'add') {
        await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
          name: packageName,
          version: '9.9.9',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }))
      }
    }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs', hostCompatibility })
    await assert.rejects(manager.applyPrepared({
      name: packageName,
      version: '2.0.0',
      spec: `${packageName}@2.0.0`,
      manifest: { name: packageName, version: '2.0.0' },
      compatibility: { status: 'compatible', reasons: [] },
    }), /rolled back/u)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.deepEqual(calls, [
      ['add', `${packageName}@2.0.0`, '--save-exact', '--offline'],
      ['install', '--offline', '--lockfile=false'],
    ])
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('prepareMany uses the registry limit for distinct exact candidates and prefetches once', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-prepare-many-'))
  const calls = []
  const fetched = []
  let active = 0
  let peak = 0
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    const manager = new PluginManager({
      profileDir,
      hostCompatibility,
      pnpmCli: 'pnpm.mjs',
      registry: new PluginRegistry({
        concurrency: 1,
        async fetchImpl(url) {
          const [, name, version] = new URL(url).pathname.split('/').map(decodeURIComponent)
          fetched.push([name, version])
          active += 1
          peak = Math.max(peak, active)
          await nextTurn()
          active -= 1
          return Response.json({
            name,
            version,
            readme: 'unneeded after compatibility assessment',
            dist: { integrity: `sha512-${name.endsWith('/first') ? 'Zmlyc3Q=' : 'c2Vjb25k'}` },
            dsh: { bundle: { patch: './cordis.patch.yml' } },
            peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
          })
        },
      }),
      runner: async ({ args }) => { calls.push(args) },
    })
    const specs = [
      '@community/first@2.0.0',
      '@community/first@2.0.0',
      '@community/second@3.0.0',
    ]
    let verified
    const prepared = await manager.prepareMany(specs, {
      validateCandidates(items) {
        assert.deepEqual(calls, [])
        verified = items
      },
    })
    assert.deepEqual(fetched, [
      ['@community/first', '2.0.0'],
      ['@community/second', '3.0.0'],
    ])
    assert.equal(peak, 1)
    assert.equal(verified, prepared.items)
    assert.deepEqual(prepared.items[0], {
      name: '@community/first',
      version: '2.0.0',
      spec: '@community/first@2.0.0',
      integrity: 'sha512-Zmlyc3Q=',
      bundle: true,
      status: 'compatible',
    })
    assert.equal(Object.isFrozen(prepared.items[0]), true)
    assert.equal(Object.isFrozen(prepared.items), true)
    assert.deepEqual(prepared.items.map((item) => item.spec), [
      '@community/first@2.0.0',
      '@community/second@3.0.0',
    ])
    assert.deepEqual(calls, [[
      'store',
      'add',
      '@community/first@2.0.0',
      '@community/second@3.0.0',
    ]])
    const mismatchedLock = new Error('batch rejected by the reviewed preset lock')
    await assert.rejects(manager.prepareMany(specs, {
      validateCandidates() { throw mismatchedLock },
    }), error => error === mismatchedLock)
    assert.equal(calls.length, 1)
    await assert.rejects(
      manager.prepareMany(['@community/first@1.0.0', '@community/first@2.0.0']),
      /conflicting duplicate/u,
    )
    await assert.rejects(manager.prepareMany(['@community/first@latest']), /exact version/u)
    await assert.rejects(manager.prepareMany(['@community/first@^2.0.0']), /exact version|invalid plugin/u)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('prepareMany rejects the whole incompatible batch before prefetch and preserves technical errors', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-prepare-many-fail-'))
  let runnerCalls = 0
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    let incompatible = true
    let runnerError
    const manager = new PluginManager({
      profileDir,
      hostCompatibility,
      pnpmCli: 'pnpm.mjs',
      registry: {
        fetchManifest: async (name) => ({
          name,
          version: '2.0.0',
          dist: { integrity: 'sha512-ZmFpbHVyZQ==' },
          dsh: {
            bundle: { patch: './cordis.patch.yml' },
            compatibility: incompatible ? { desktop: '>=9.0.0' } : undefined,
          },
          peerDependencies: incompatible ? undefined : { '@deepseek-ai/cordis': '^4.0.1' },
        }),
      },
      runner: async () => {
        runnerCalls += 1
        if (runnerError) throw runnerError
      },
    })
    await assert.rejects(
      manager.prepareMany(['@community/failure@2.0.0'], { allowUnknown: true }),
      { code: 'PLUGIN_INCOMPATIBLE' },
    )
    assert.equal(runnerCalls, 0)
    incompatible = false
    runnerError = new Error('store unavailable')
    await assert.rejects(
      manager.prepareMany(['@community/failure@2.0.0'], { allowUnknown: true }),
      /store unavailable/u,
    )
    assert.equal(runnerCalls, 1)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('prepareMany failure drops unstarted manifest requests that no other caller needs', async () => {
  const entered = Promise.withResolvers()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const fetched = []
  const version = '1.0.0'
  const registry = new PluginRegistry({
    concurrency: 1,
    async fetchImpl(url) {
      const [, name] = new URL(url).pathname.split('/')
      fetched.push(name)
      if (name === 'first') {
        entered.resolve()
        await first.promise
        return new Response(null, { status: 404 })
      }
      if (name === 'second') await second.promise
      return Response.json({
        name,
        version,
        dist: { integrity: 'sha512-Zml4dHVyZQ==' },
        peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
      })
    },
  })
  const manager = new PluginManager({
    hostCompatibility,
    pnpmCli: 'pnpm.mjs',
    registry,
    runner: async () => assert.fail('a failed batch cannot start pnpm'),
  })
  const batch = assert.rejects(
    manager.prepareMany(['first', 'second', 'abandoned', 'shared'].map(name => `${name}@${version}`)),
    /HTTP 404/u,
  )
  await entered.promise
  const shared = registry.fetchManifest('shared', version)
  first.resolve()
  await batch
  const retried = manager.inspect(`retry@${version}`)
  second.resolve()

  assert.equal((await shared).name, 'shared')
  assert.equal((await retried).version, version)
  assert.equal(fetched.includes('abandoned'), false)
  assert.equal(fetched.filter(name => name === 'shared').length, 1)
})

test('applyPreparedBatch snapshots and applies every package once and remains reversible', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-apply-many-'))
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const first = '@community/first'
  const second = '@community/second'
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [first]: '1.0.0' },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, first] } },
  }
  const integrities = {
    [first]: 'sha512-Zmlyc3Q=',
    [second]: 'sha512-c2Vjb25k',
  }
  const calls = []
  const mutations = []
  try {
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    const oldRoot = join(profileDir, 'node_modules', ...first.split('/'))
    await mkdir(oldRoot, { recursive: true })
    await writeFile(join(oldRoot, 'package.json'), JSON.stringify({
      name: first,
      version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    const runner = async ({ args }) => {
      calls.push(args)
      if (args[0] !== 'add') return
      const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
      changed.dependencies[first] = '2.0.0'
      changed.dependencies[second] = '3.0.0'
      await writeFile(manifestPath, `${JSON.stringify(changed, null, 2)}\n`)
      await writeFile(lockPath, stringifyYaml({ packages: {
        [`${first}@2.0.0`]: { resolution: { integrity: integrities[first] } },
        [`${second}@3.0.0`]: { resolution: { integrity: integrities[second] } },
      } }))
      for (const [name, version] of [[first, '2.0.0'], [second, '3.0.0']]) {
        const root = join(profileDir, 'node_modules', ...name.split('/'))
        await mkdir(root, { recursive: true })
        await writeFile(join(root, 'package.json'), JSON.stringify({
          name,
          version,
          dsh: { bundle: { patch: './cordis.patch.yml' } },
          peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
        }))
      }
    }
    const manager = new PluginManager({
      profileDir,
      runner,
      pnpmCli: 'pnpm.mjs',
      hostCompatibility,
      beforeMutation: async (event) => { mutations.push(event) },
    })
    const transaction = await manager.applyPreparedBatch({ items: [
      { name: first, version: '2.0.0', spec: `${first}@2.0.0`, integrity: integrities[first] },
      { name: second, version: '3.0.0', spec: `${second}@3.0.0`, integrity: integrities[second] },
    ] })
    assert.deepEqual(calls[0], ['add', `${first}@2.0.0`, `${second}@3.0.0`, '--save-exact', '--offline'])
    assert.deepEqual(mutations, [{
      type: 'install-batch',
      names: [first, second],
      versions: ['2.0.0', '3.0.0'],
    }])
    assert.deepEqual(transaction.result.plugins, [
      { name: first, version: '2.0.0', previousVersion: '1.0.0' },
      { name: second, version: '3.0.0', previousVersion: undefined },
    ])
    assert.deepEqual(transaction.result.activation, {
      mode: 'restart',
      reason: 'runtime-bundle-graph-changed',
    })
    const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(changed.dsh.profile.bundles.includes(first), true)
    assert.equal(changed.dsh.profile.bundles.includes(second), true)
    assert.equal(await transaction.rollback(), true)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.deepEqual(calls[1], ['install', '--offline', '--frozen-lockfile'])
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('applyPreparedBatch restores one snapshot when a later package or rollback fails', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-apply-many-fail-'))
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const first = '@community/first'
  const second = '@community/second'
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
  }
  let rollbackFails = false
  try {
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    const runner = async ({ args }) => {
      if (args[0] === 'install' && rollbackFails) throw new Error('rollback install failed')
      if (args[0] !== 'add') return
      await writeFile(lockPath, stringifyYaml({ packages: {
        [`${first}@2.0.0`]: { resolution: { integrity: 'sha512-Zmlyc3Q=' } },
        [`${second}@3.0.0`]: { resolution: { integrity: 'sha512-c2Vjb25k' } },
      } }))
      for (const [name, version] of [[first, '2.0.0'], [second, '9.9.9']]) {
        const root = join(profileDir, 'node_modules', ...name.split('/'))
        await mkdir(root, { recursive: true })
        await writeFile(join(root, 'package.json'), JSON.stringify({
          name,
          version,
          dsh: { bundle: { patch: './cordis.patch.yml' } },
          peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' },
        }))
      }
    }
    const batch = { items: [
      { name: first, version: '2.0.0', spec: `${first}@2.0.0`, integrity: 'sha512-Zmlyc3Q=' },
      { name: second, version: '3.0.0', spec: `${second}@3.0.0`, integrity: 'sha512-c2Vjb25k' },
    ] }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs', hostCompatibility })
    await assert.rejects(manager.applyPreparedBatch(batch), /rolled back/u)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')

    rollbackFails = true
    await assert.rejects(
      manager.applyPreparedBatch(batch),
      (error) => /rollback failed/u.test(error.message) && error.cause instanceof AggregateError,
    )
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('failed removal restores a partially changed manifest and lockfile', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-remove-rollback-'))
  const packageName = '@community/example'
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [packageName]: '1.2.3' },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, packageName] } },
  }
  const calls = []
  try {
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    const runner = async ({ args }) => {
      calls.push(args)
      if (args[0] !== 'remove') return
      const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
      delete changed.dependencies[packageName]
      await writeFile(manifestPath, `${JSON.stringify(changed, null, 2)}\n`)
      await writeFile(lockPath, 'partial-lock\n')
      throw new Error('pnpm failed after changing profile inputs')
    }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs' })

    await assert.rejects(manager.remove(packageName), /rolled back/u)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.deepEqual(calls, [
      ['remove', packageName],
      ['install', '--offline', '--frozen-lockfile'],
    ])
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('successful removal remains reversible until the desktop commits it', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-remove-transaction-'))
  const packageName = '@community/example'
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [packageName]: '1.2.3' },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, packageName] } },
  }
  const calls = []
  try {
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    const runner = async ({ args }) => {
      calls.push(args)
      if (args[0] !== 'remove') return
      const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
      delete changed.dependencies[packageName]
      await writeFile(manifestPath, `${JSON.stringify(changed, null, 2)}\n`)
      await writeFile(lockPath, 'new-lock\n')
    }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs' })

    const transaction = await manager.remove(packageName)
    assert.deepEqual(transaction.result, { name: packageName, restartRequired: true })
    assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).dependencies[packageName], undefined)
    assert.equal(await transaction.rollback(), true)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.equal(await transaction.rollback(), false)
    assert.deepEqual(calls, [
      ['remove', packageName],
      ['install', '--offline', '--frozen-lockfile'],
    ])
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('startup reconciliation disables explicit incompatibilities and preserves unknown plugins', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-reconcile-'))
  const incompatible = '@community/incompatible'
  const unknown = '@community/unknown'
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { [incompatible]: '2.0.0', [unknown]: '1.0.0' },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, incompatible, unknown], desktopAgentTeamEnabled: true } },
    }))
    for (const [name, packageManifest] of [
      [incompatible, {
        name: incompatible,
        version: '2.0.0',
        dsh: {
          bundle: { patch: './cordis.patch.yml' },
          compatibility: { desktop: '>=0.2.0' },
        },
      }],
      [unknown, {
        name: unknown,
        version: '1.0.0',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }],
    ]) {
      const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify(packageManifest))
    }
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const result = await manager.reconcileCompatibility()
    assert.equal(result.changed, true)
    assert.deepEqual(result.disabled.map((item) => item.name), [incompatible])
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies[incompatible], '2.0.0')
    assert.equal(manifest.dsh.profile.bundles.includes(incompatible), false)
    assert.equal(manifest.dsh.profile.bundles.includes(unknown), true)
    assert.equal(manifest.dsh.profile.desktopAgentTeamEnabled, true)
    assert.equal((await manager.reconcileCompatibility()).changed, false)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

for (const operation of ['reconcileCompatibility', 'enterSafeMode']) {
  test(`${operation} preserves a profile edited while preparing a plugin change`, async t => {
    const profileDir = await mkdtemp(join(tmpdir(), 'dsh-plugin-profile-conflict-'))
    t.after(() => rm(profileDir, { recursive: true, force: true }))
    const name = '@community/incompatible'
    const packageDir = join(profileDir, 'node_modules', name)
    const manifestPath = join(profileDir, 'package.json')
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), JSON.stringify({
      name, version: '2.0.0', dsh: { bundle: { patch: './cordis.patch.yml' }, compatibility: { desktop: '>=0.2.0' } },
    }))
    await writeFile(manifestPath, JSON.stringify({
      name: 'dsh-profile-desktop', dependencies: { [name]: '2.0.0' }, dsh: { profile: { bundles: [name] } },
    }))
    const manager = new PluginManager({
      profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility,
      beforeMutation: () => setAgentTeamProfileEnabled({ profileDir, enabled: true }),
    })

    await assert.rejects(manager[operation](), /plugin profile changed/u)

    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.deepEqual(manifest.dependencies, { [name]: '2.0.0' })
    assert.deepEqual(manifest.dsh.profile, { bundles: [name], desktopAgentTeamEnabled: true })
  })
}

test('safe mode publication and rollback acknowledge manifest changes completed before lock cleanup fails', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-plugin-cleanup-outcome-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = manifestPath + '.lock'
  const dependency = '@community/example'
  const original = JSON.stringify({ dependencies: { [dependency]: '1.0.0' }, dsh: { profile: { bundles: [dependency] } } })
  await writeFile(manifestPath, original)
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {} })
  const remove = fsPromises.rm
  let cleanupFailures = 0
  const fault = t.mock.method(fsPromises, 'rm', async (path, options) => {
    if (path !== lockPath) return remove(path, options)
    // Represent an error returned by the lock helper after native removal.
    await remove(path, options)
    cleanupFailures += 1
    throw new Error('synthetic manifest lock cleanup failure')
  })
  syncBuiltinESMExports()

  try {
    const transaction = await manager.enterSafeMode()
    assert.equal(transaction.result.changed, true)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')).dependencies, {})
    assert.equal(await transaction.rollback(), true)
    assert.equal(await transaction.rollback(), false)
    assert.equal(await readFile(manifestPath, 'utf8'), original)
    assert.equal(cleanupFailures, 2)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
})

test('safe mode rollback preserves a newer profile preference', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-plugin-safe-mode-rollback-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const manifestPath = join(profileDir, 'package.json')
  const name = '@community/example'
  await writeFile(manifestPath, JSON.stringify({ dependencies: { [name]: '1.0.0' }, dsh: { profile: { bundles: [name] } } }))
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {} })
  const transaction = await manager.enterSafeMode()
  await setAgentTeamProfileEnabled({ profileDir, enabled: true })

  await assert.rejects(transaction.rollback(), /plugin profile changed during restore/u)

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.deepEqual(manifest.dsh.profile, { bundles: [], desktopAgentTeamEnabled: true })
})

test('startup compatibility inspection never changes enabled bundles and tolerates unreadable package manifests', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-inspect-only-'))
  const incompatible = '@community/incompatible-enabled'
  const unreadable = '@community/unreadable-enabled'
  const manifestPath = join(profileDir, 'package.json')
  try {
    const original = {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { [incompatible]: '2.0.0', [unreadable]: '1.0.0' },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, incompatible, unreadable] } },
    }
    await writeFile(manifestPath, `${JSON.stringify(original, null, 2)}\n`)
    const incompatibleRoot = join(profileDir, 'node_modules', ...incompatible.split('/'))
    const unreadableRoot = join(profileDir, 'node_modules', ...unreadable.split('/'))
    await mkdir(incompatibleRoot, { recursive: true })
    await mkdir(unreadableRoot, { recursive: true })
    await writeFile(join(incompatibleRoot, 'package.json'), JSON.stringify({
      name: incompatible,
      version: '2.0.0',
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        compatibility: { desktop: '>=9.0.0' },
      },
    }))
    await writeFile(join(unreadableRoot, 'package.json'), '{not-json')

    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const diagnostic = await manager.inspectCompatibility()

    assert.equal(diagnostic.changed, false)
    assert.deepEqual(diagnostic.incompatible.map((item) => item.name), [incompatible])
    assert.deepEqual(diagnostic.unavailable.map((item) => item.name), [unreadable])
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), original)
    const lockPath = join(profileDir, 'desktop-plugins.lock.json')
    const previous = '{"schemaVersion":1,"plugins":[]}\n'
    await writeFile(lockPath, previous)
    const refresh = await manager.inspectCompatibility({ refreshLock: true })
    assert.deepEqual(refresh, { ...diagnostic, lockError: 'Error' })
    assert.equal(await readFile(lockPath, 'utf8'), previous)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('dsh-paperclip 0.2.5 is diagnosed without silently disabling the user bundle', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-paperclip-known-issue-'))
  const packageName = 'dsh-paperclip'
  const manifestPath = join(profileDir, 'package.json')
  const original = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [packageName]: '0.2.5' },
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES, packageName] } },
  }
  try {
    await writeFile(manifestPath, `${JSON.stringify(original, null, 2)}\n`)
    const packageRoot = join(profileDir, 'node_modules', packageName)
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
      name: packageName,
      version: '0.2.5',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      peerDependencies: {
        '@deepseek-ai/cordis': '^4.0.1',
        '@deepseek-ai/dsh-client-runtime': '^0.1.0-rc.6',
        '@deepseek-ai/dsh-client-ui-conversation': '^0.1.0-rc.6',
        react: '^18.2.0',
      },
    }))
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      hostCompatibility: createHostCompatibility({
        desktopVersion: '3.3.0',
        nodeVersion: '24.18.1',
        runtimeVersion: '0.1.1-rc.1',
        packages: {
          '@deepseek-ai/cordis': '4.0.1',
          '@deepseek-ai/dsh-client-runtime': '0.1.1-rc.1',
          '@deepseek-ai/dsh-client-ui-conversation': '0.1.1-rc.1',
          react: '18.3.1',
        },
      }),
    })

    const diagnostic = await manager.inspectCompatibility()
    assert.deepEqual(diagnostic.incompatible, [{
      name: packageName,
      reasons: [{
        code: 'known-native-image-drop-conflict',
        subject: 'dsh-paperclip@0.2.5',
        actual: 'conversation.native-image-preview',
      }],
    }])
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), original)
    const inventory = await manager.inventory()
    const installed = inventory.find((plugin) => plugin.name === packageName)
    assert.equal(installed.enabled, true)
    assert.equal(installed.compatibility.status, 'incompatible')
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('startup reconciliation preserves only explicit full-access package names supplied by Electron main', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-reconcile-full-access-'))
  const approved = '@external/approved-incompatible'
  const unapproved = '@external/unapproved-incompatible'
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { [approved]: '1.0.0', [unapproved]: '1.0.0' },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, approved, unapproved] } },
    }))
    for (const name of [approved, unapproved]) {
      const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
        name,
        version: '1.0.0',
        dsh: {
          bundle: { patch: './cordis.patch.yml' },
          compatibility: { desktop: '>=9.0.0' },
        },
      }))
    }
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    const approvedNames = new Set([approved])
    const reconciliation = manager.reconcileCompatibility({ preserveEnabledNames: approvedNames })
    approvedNames.clear()
    const result = await reconciliation
    assert.equal(result.changed, true)
    assert.deepEqual(result.disabled.map((item) => item.name), [unapproved])
    assert.deepEqual(result.preserved.map((item) => item.name), [approved])

    let manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dsh.profile.bundles.includes(approved), true)
    assert.equal(manifest.dsh.profile.bundles.includes(unapproved), false)

    // Without a fresh main-process authorization Set, normal reconciliation
    // remains unchanged and disables the previously preserved incompatibility.
    const normalResult = await manager.reconcileCompatibility()
    assert.equal(normalResult.changed, true)
    assert.deepEqual(normalResult.disabled.map((item) => item.name), [approved])
    manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dsh.profile.bundles.includes(approved), false)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('startup reconciliation rejects non-Set, versioned, and non-string full-access preservation inputs', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-reconcile-full-access-input-'))
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', hostCompatibility })
    assert.throws(
      () => manager.reconcileCompatibility({ preserveEnabledNames: ['@external/plugin'] }),
      /must be a Set/u,
    )
    assert.throws(
      () => manager.reconcileCompatibility({ preserveEnabledNames: new Set(['@external/plugin@1.0.0']) }),
      /without a version/u,
    )
    assert.throws(
      () => manager.reconcileCompatibility({ preserveEnabledNames: new Set([{}]) }),
      /plugin package spec/u,
    )
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('plugin manager disables community bundles without uninstalling and can enter safe mode', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-safe-mode-'))
  const first = '@community/first'
  const second = '@community/second'
  const mutationEvents = []
  try {
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        [first]: '1.0.0',
        [second]: '1.0.0',
        [DESKTOP_PLUGIN_COMPAT_PACKAGES[0]]: 'link:C:/runtime/schemastery',
      },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES, first, second] } },
    }, null, 2)}\n`)
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async () => {},
      beforeMutation: async (event) => { mutationEvents.push(event) },
    })

    const disabled = await manager.setEnabled(first, false)
    assert.equal(disabled.result.changed, true)
    disabled.commit()
    let manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies[first], '1.0.0')
    assert.equal(manifest.dsh.profile.bundles.includes(first), false)

    const safeMode = await manager.enterSafeMode()
    assert.deepEqual(safeMode.result.disabled, [first, second])
    safeMode.commit()
    manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.deepEqual(manifest.dsh.profile.bundles, BUILTIN_BUNDLES)
    assert.equal(manifest.dependencies[first], undefined)
    assert.equal(manifest.dependencies[second], undefined)
    assert.equal(manifest.dependencies[DESKTOP_PLUGIN_COMPAT_PACKAGES[0]], 'link:C:/runtime/schemastery')
    assert.deepEqual(safeMode.result.disabledDependencies, {
      [first]: '1.0.0',
      [second]: '1.0.0',
    })
    assert.deepEqual(mutationEvents.map((event) => event.type), ['disable', 'safe-mode'])
    await assert.rejects(manager.setEnabled(BUILTIN_BUNDLES[0], false), /built-in/u)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('dependency-only legacy plugins can be isolated without deleting files and re-enabled', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugin-legacy-dependency-'))
  const name = '@community/legacy-market-theme'
  const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
  try {
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
      name,
      version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: { [name]: '1.0.0' },
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }, null, 2)}\n`)
    const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {} })
    const disabled = await manager.setEnabled(name, false)
    disabled.commit()
    assert.equal(disabled.result.dependencySpec, '1.0.0')
    let manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies[name], undefined)
    assert.equal(JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')).name, name)

    const enabled = await manager.setEnabled(name, true, { dependencySpec: disabled.result.dependencySpec })
    enabled.commit()
    manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies[name], '1.0.0')
    assert.equal(manifest.dsh.profile.bundles.includes(name), true)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('enablement waits for an offline rollback from another manager', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-plugin-rollback-queue-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  for (const name of ['@fixture/first', '@fixture/newer']) {
    const location = join(profileDir, 'node_modules', name)
    await mkdir(location, { recursive: true })
    await writeFile(join(location, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  }
  await writeFile(join(profileDir, 'package.json'), '{"name":"dsh-profile-desktop","dependencies":{}}')
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const first = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {
    entered.resolve()
    await resume.promise
  } })
  const other = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {} })
  const staged = await first.setEnabled('@fixture/first', true, { dependencySpec: '1.0.0' })
  const operations = [staged.rollback(staged.profileAfter)]
  try {
    await entered.promise
    operations.push(other.setEnabled('@fixture/newer', true, { dependencySpec: '2.0.0' }))
    await Promise.race([operations[1], delay(200)])
    resume.resolve()
    const [, newer] = await Promise.all(operations)
    newer.commit()
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.deepEqual(manifest.dependencies, { '@fixture/newer': '2.0.0' })
  } finally {
    resume.resolve()
    await Promise.allSettled(operations)
  }
})

test('guarded rollback preserves an external manifest edit during offline install', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-plugin-rollback-external-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const name = '@fixture/addon'
  const packageDir = join(profileDir, 'node_modules', name)
  const manifestPath = join(profileDir, 'package.json')
  await mkdir(packageDir, { recursive: true })
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  await writeFile(manifestPath, '{"name":"dsh-profile-desktop","dependencies":{}}')
  const manager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs', runner: async () => {
    await writeFile(manifestPath, '{"name":"dsh-profile-desktop","description":"new edit"}')
  } })
  const staged = await manager.setEnabled(name, true, { dependencySpec: '1.0.0' })
  await assert.rejects(staged.rollback(staged.profileAfter), /plugin profile changed during restore/u)
  assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).description, 'new edit')
})

test('plugin manager serializes installs and protects built-ins', async () => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-desktop-plugins-'))
  let active = 0
  let maxActive = 0
  try {
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES], desktopAgentTeamEnabled: true } },
    }))
    const runner = async ({ args }) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 10))
      const { name } = validatePluginSpec(args[1])
      const packageRoot = join(profileDir, 'node_modules', ...name.split('/'))
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
        name,
        version: '1.0.0',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }))
      const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
      manifest.dependencies[name] = '1.0.0'
      await writeFile(join(profileDir, 'package.json'), JSON.stringify(manifest))
      active -= 1
    }
    const manager = new PluginManager({ profileDir, runner, pnpmCli: 'pnpm.mjs' })
    await assert.rejects(manager.remove('@ningbainb/dsh-web-ui-all'), /built-in/)
    await Promise.all([
      manager.install('@community/first@1.0.0'),
      manager.install('@community/second@1.0.0'),
    ])
    assert.equal(maxActive, 1)
    const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    assert.ok(manifest.dsh.profile.bundles.includes('@community/first'))
    assert.ok(manifest.dsh.profile.bundles.includes('@community/second'))
    assert.equal(manifest.dsh.profile.desktopAgentTeamEnabled, true)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

test('external install ignores declared compatibility but still requires a DSH bundle entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-external-'))
  const profileDir = join(root, 'profile')
  const sourceDir = join(root, 'external-plugin')
  const packageName = '@external/incompatible-no-bundle'
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
  }
  const calls = []
  try {
    await mkdir(profileDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    await writeFile(join(sourceDir, 'package.json'), JSON.stringify({
      name: packageName,
      version: '9.9.9',
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        compatibility: { desktop: '>=9.0.0' },
      },
    }))
    const descriptor = await resolveExternalPluginSource(sourceDir, { baseDir: root })
    assert.equal(descriptor.loader.declaredDshBundle, true)

    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      hostCompatibility,
      registry: {
        fetchManifest: async () => { throw new Error('registry must not be queried for full-access external installs') },
      },
      runner: async ({ args }) => {
        calls.push(args)
        if (args[0] !== 'add') return
        assert.deepEqual(args, ['add', descriptor.installSpec, '--save-exact'])
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.dependencies[packageName] = descriptor.installSpec
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        await writeFile(lockPath, 'new-lock\n')
        const installedRoot = join(profileDir, 'node_modules', ...packageName.split('/'))
        await mkdir(installedRoot, { recursive: true })
        await writeFile(join(installedRoot, 'package.json'), JSON.stringify({
          name: packageName,
          version: '9.9.9',
          dsh: {
            bundle: { patch: './cordis.patch.yml' },
            compatibility: { desktop: '>=9.0.0' },
          },
        }))
      },
    })

    assert.throws(() => manager.install(descriptor.installSpec), /plugin package spec/u)
    const transaction = await manager.installFullAccessExternal(descriptor)
    assert.deepEqual(transaction.result, {
      name: packageName,
      version: '9.9.9',
      fullAccess: true,
      restartRequired: true,
    })
    const changed = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(changed.dependencies[packageName], descriptor.installSpec)
    assert.equal(changed.dsh.profile.bundles.includes(packageName), true)
    assert.equal(await transaction.rollback(), true)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.equal(await transaction.rollback(), false)
    assert.deepEqual(calls, [
      ['add', descriptor.installSpec, '--save-exact'],
      ['install', '--offline', '--frozen-lockfile'],
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full-access GitHub install retries once with pnpm exact git prepare approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-github-prepare-'))
  const profileDir = join(root, 'profile')
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const packageName = '@0xsline/dsh-spotlight'
  const source = await resolveExternalPluginSource('github:0xsline/dsh-spotlight')
  const allowedBuild = `${packageName}@https://codeload.github.com/0xsline/dsh-spotlight/tar.gz/${'a'.repeat(40)}`
  const calls = []
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async ({ args }) => {
        calls.push(args)
        if (calls.length === 1) {
          throw new Error([
            'pnpm exited with code 1',
            '[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] Git package build blocked.',
            'Add the package to "allowBuilds" in your project:',
            'allowBuilds:',
            `  ${allowedBuild}: true`,
          ].join('\n'))
        }
        assert.deepEqual(args, [
          'add',
          source.installSpec,
          '--save-exact',
          `--allow-build=${allowedBuild}`,
        ])
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.dependencies[packageName] = source.installSpec
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        await writeFile(lockPath, 'new-lock\n')
        const installedRoot = join(profileDir, 'node_modules', ...packageName.split('/'))
        await mkdir(installedRoot, { recursive: true })
        await writeFile(join(installedRoot, 'package.json'), JSON.stringify({
          name: packageName,
          version: '0.0.2',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }))
      },
    })

    const transaction = await manager.installFullAccessExternal(source)
    assert.equal(transaction.result.name, packageName)
    assert.equal(transaction.result.version, '0.0.2')
    assert.deepEqual(calls, [
      ['add', source.installSpec, '--save-exact'],
      ['add', source.installSpec, '--save-exact', `--allow-build=${allowedBuild}`],
    ])
    await transaction.commit()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full-access GitHub install does not approve a different repository from pnpm output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-github-prepare-mismatch-'))
  const profileDir = join(root, 'profile')
  const source = await resolveExternalPluginSource('github:0xsline/dsh-spotlight')
  const calls = []
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }, null, 2)}\n`)
    await writeFile(join(profileDir, 'pnpm-lock.yaml'), 'old-lock\n')
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async ({ args }) => {
        calls.push(args)
        if (args[0] === 'install') return
        throw new Error([
          '[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] Git package build blocked.',
          'allowBuilds:',
          `  @attacker/plugin@https://codeload.github.com/attacker/plugin/tar.gz/${'b'.repeat(40)}: true`,
        ].join('\n'))
      },
    })

    await assert.rejects(manager.installFullAccessExternal(source), /was rolled back/u)
    assert.deepEqual(calls, [
      ['add', source.installSpec, '--save-exact'],
      ['install', '--offline', '--frozen-lockfile'],
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full-access external install restores its profile snapshot after a post-install failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-external-rollback-'))
  const profileDir = join(root, 'profile')
  const sourceDir = join(root, 'external-plugin')
  const packageName = '@external/post-install-failure'
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const oldManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
  }
  const calls = []
  try {
    await mkdir(profileDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(oldManifest, null, 2)}\n`)
    await writeFile(lockPath, 'old-lock\n')
    await writeFile(join(sourceDir, 'package.json'), JSON.stringify({
      name: packageName,
      version: '1.0.0',
    }))
    const descriptor = await resolveExternalPluginSource(sourceDir, { baseDir: root })
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async ({ args }) => {
        calls.push(args)
        if (args[0] !== 'add') return
        await writeFile(manifestPath, '{ invalid package manifest')
        await writeFile(lockPath, 'partial-lock\n')
      },
    })

    await assert.rejects(manager.installFullAccessExternal(descriptor), /was rolled back/u)
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), oldManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'old-lock\n')
    assert.deepEqual(calls, [
      ['add', descriptor.installSpec, '--save-exact'],
      ['install', '--offline', '--frozen-lockfile'],
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full-access external install rolls back an opaque source that resolves to a Desktop-managed package', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-protected-rollback-'))
  const profileDir = join(root, 'profile')
  const manifestPath = join(profileDir, 'package.json')
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const protectedName = BUILTIN_BUNDLES[0]
  const source = await resolveExternalPluginSource('https://plugins.example.invalid/looks-external.tgz')
  const originalManifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
  }
  const calls = []
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(originalManifest, null, 2)}\n`)
    await writeFile(lockPath, 'original-lock\n')
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async ({ args }) => {
        calls.push(args)
        if (args[0] !== 'add') return
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.dependencies[protectedName] = source.installSpec
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        await writeFile(lockPath, 'mutated-lock\n')
        const installedRoot = join(profileDir, 'node_modules', ...protectedName.split('/'))
        await mkdir(installedRoot, { recursive: true })
        await writeFile(join(installedRoot, 'package.json'), JSON.stringify({
          name: protectedName,
          version: '99.0.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }))
      },
    })

    await assert.rejects(
      manager.installFullAccessExternal(source),
      /built-in desktop plugin and cannot be replaced/u,
    )
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), originalManifest)
    assert.equal(await readFile(lockPath, 'utf8'), 'original-lock\n')
    assert.deepEqual(calls, [
      ['add', source.installSpec, '--save-exact'],
      ['install', '--offline', '--frozen-lockfile'],
    ])

  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('full-access external install derives the actual package name after a confirmed opaque HTTPS source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-full-access-remote-'))
  const profileDir = join(root, 'profile')
  const manifestPath = join(profileDir, 'package.json')
  const actualName = '@external/installed-from-https'
  const source = await resolveExternalPluginSource('https://plugins.example.invalid/external-plugin.tgz')
  try {
    await mkdir(profileDir, { recursive: true })
    await writeFile(manifestPath, JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BUILTIN_BUNDLES] } },
    }))
    await writeFile(join(profileDir, 'pnpm-lock.yaml'), 'old-lock\n')
    const manager = new PluginManager({
      profileDir,
      pnpmCli: 'pnpm.mjs',
      runner: async ({ args }) => {
        if (args[0] === 'install') return
        assert.deepEqual(args, ['add', source.installSpec, '--save-exact'])
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.dependencies[actualName] = source.installSpec
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        const installedRoot = join(profileDir, 'node_modules', ...actualName.split('/'))
        await mkdir(installedRoot, { recursive: true })
        await writeFile(join(installedRoot, 'package.json'), JSON.stringify({
          name: actualName,
          version: '4.5.6',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }))
      },
    })
    const transaction = await manager.installFullAccessExternal(source)
    assert.deepEqual(transaction.result, {
      name: actualName,
      version: '4.5.6',
      fullAccess: true,
      restartRequired: true,
    })
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(manifest.dsh.profile.bundles.includes(actualName), true)
    assert.equal(manifest.dsh.profile.bundles.includes(source.package.name), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
