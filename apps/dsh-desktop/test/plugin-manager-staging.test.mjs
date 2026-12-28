import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { evaluatePluginCompatibility } from '../src/skill-market-sdk-adapter.mjs'
import { resolveExternalPluginSource } from '../src/external-plugin-source.mjs'
import { createHostCompatibility } from '../src/extensions/plugin-compatibility.mjs'
import { PluginStagingManager } from '../src/extensions/plugin-staging.mjs'
import { PluginManager } from '../src/extensions/plugins.mjs'
import { UserPluginArchive } from '../src/user-plugin-archive.mjs'
import { createRuntimeBaseline } from '../src/runtime-baseline.mjs'
import { createRuntimePackagePolicy } from '../src/runtime-package-policy.mjs'
import { validateProtectedRuntimeGraph } from '../src/runtime-graph-validator.mjs'

const hostCompatibility = createHostCompatibility({
  desktopVersion: '3.5.0',
  nodeVersion: '24.19.0',
  runtimeVersion: '0.1.5-rc.1',
  packages: { '@deepseek-ai/cordis': '4.0.1' },
})

async function fixture({ runner, registry, runtimeGraphValidator } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-manager-staging-'))
  const profileDir = join(root, 'profiles', 'desktop')
  await mkdir(join(profileDir, 'node_modules'), { recursive: true })
  await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'profile',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [] } },
  }, null, 2)}\n`)
  const profileArchive = new UserPluginArchive({
    profileDir,
    archiveDir: join(root, 'plugin-archives', 'desktop'),
  })
  const stagingManager = new PluginStagingManager({ profileDir })
  const graphChecks = []
  const manager = new PluginManager({
    profileDir,
    pnpmCli: 'pnpm.mjs',
    hostCompatibility,
    profileArchive,
    stagingManager,
    runtimeGraphValidator: runtimeGraphValidator ?? (async (directory) => { graphChecks.push(directory) }),
    registry,
    runner,
  })
  return { root, profileDir, profileArchive, stagingManager, graphChecks, manager }
}

function candidate(name, version, integrity = 'sha512-c3RhZ2Vk') {
  return {
    name,
    version,
    dist: { integrity },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    peerDependencies: { '@deepseek-ai/cordis': '^4.0.0' },
  }
}

async function materializePackage(profileDir, packageManifest) {
  const packageRoot = join(profileDir, 'node_modules', ...packageManifest.name.split('/'))
  await mkdir(packageRoot, { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify(packageManifest))
  const manifestPath = join(profileDir, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.dependencies[packageManifest.name] = packageManifest.version
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  const lockPath = join(profileDir, 'pnpm-lock.yaml')
  const lock = parseYaml(await readFile(lockPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })) ?? { lockfileVersion: '9.0' }
  lock.packages ??= {}
  lock.packages[`${packageManifest.name}@${packageManifest.version}`] = { resolution: { integrity: packageManifest.dist.integrity } }
  await writeFile(lockPath, stringifyYaml(lock))
}

test('PluginManager resolves offline in staging and atomically activates after validation', async () => {
  const name = '@community/staged'
  const packageManifest = candidate(name, '2.0.0')
  const calls = []
  let value
  try {
    value = await fixture({
      registry: { fetchManifest: async () => packageManifest },
      runner: async ({ args, profileDir }) => {
        calls.push({ args, profileDir })
        if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
      },
    })
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const prepared = await value.manager.prepare(`${name}@2.0.0`)
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    assert.equal(calls[0].profileDir, value.profileDir)
    assert.deepEqual(calls[0].args, ['store', 'add', `${name}@2.0.0`])
    assert.notEqual(calls[1].profileDir, value.profileDir)
    assert.deepEqual(calls[1].args, ['add', `${name}@2.0.0`, '--save-exact', '--offline'])
    assert.deepEqual(value.graphChecks, [prepared.staging.stageDir])

    const transaction = await value.manager.applyPrepared(prepared)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'package.json'), 'utf8')).dependencies[name], '2.0.0')
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    await transaction.commit()
    assert.deepEqual(value.graphChecks, [prepared.staging.stageDir, value.profileDir])
    assert.equal((await value.stagingManager.list()).length, 0)
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('a cold transitive dependency cache is resolved in staging before runtime downtime', async () => {
  const packageManifest = candidate('@community/cold-cache', '1.0.0')
  const calls = []
  const value = await fixture({
    registry: { fetchManifest: async () => packageManifest },
    runner: async ({ args, profileDir }) => {
      calls.push({ args, profileDir })
      if (args.includes('--offline')) throw new Error('pnpm exited with code 1\n[ERR_PNPM_NO_OFFLINE_META] missing transitive dependency')
      if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
    },
  })
  try {
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const spec = `${packageManifest.name}@${packageManifest.version}`
    const prepared = await value.manager.prepare(spec)
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    assert.deepEqual(calls, [
      { args: ['store', 'add', spec], profileDir: value.profileDir },
      { args: ['add', spec, '--save-exact', '--offline'], profileDir: prepared.staging.stageDir },
      { args: ['add', spec, '--save-exact', '--prefer-offline'], profileDir: prepared.staging.stageDir },
    ])
    assert.deepEqual(value.graphChecks, [prepared.staging.stageDir])
    await prepared.staging.cancel()
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

for (const caseName of ['unrelated package', 'different version', 'conflicting peer record', 'unclosed peer record']) {
  test(`staging rejects registry integrity evidence from ${caseName}`, async t => {
    const packageManifest = candidate('@community/verified', '2.0.0')
    const spec = `${packageManifest.name}@${packageManifest.version}`
    const integrity = packageManifest.dist.integrity
    const otherIntegrity = 'sha512-ZGlmZmVyZW50'
    const value = await fixture({
      registry: { fetchManifest: async () => packageManifest },
      runner: async ({ args, profileDir }) => {
        if (args[0] !== 'add') return
        await materializePackage(profileDir, packageManifest)
        const entries = {
          'unrelated package': { '@community/other@2.0.0': integrity },
          'different version': { [`${packageManifest.name}@1.0.0`]: integrity },
          'conflicting peer record': { [spec]: integrity, [`${spec}(peer@1.0.0)`]: otherIntegrity },
          'unclosed peer record': { [`${spec}(peer@1.0.0`]: integrity },
        }[caseName]
        const packages = Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, { resolution: { integrity: value } }]))
        await writeFile(join(profileDir, 'pnpm-lock.yaml'), stringifyYaml({ lockfileVersion: '9.0', packages }))
      },
    })
    t.after(() => rm(value.root, { recursive: true, force: true }))
    const manifestPath = join(value.profileDir, 'package.json')
    const before = await readFile(manifestPath, 'utf8')
    await assert.rejects(value.manager.prepare(spec), /installed lockfile integrity does not match/u)
    assert.equal(await readFile(manifestPath, 'utf8'), before)
    await assert.rejects(readFile(join(value.profileDir, 'pnpm-lock.yaml')), { code: 'ENOENT' })
    assert.deepEqual(await value.stagingManager.list(), [])
  })
}

test('single-package staging keeps a matching legacy registry digest', async t => {
  const packageManifest = candidate('@community/legacy-integrity', '1.0.0', 'sha1-bGVnYWN5')
  const value = await fixture({
    registry: { fetchManifest: async () => packageManifest },
    runner: async ({ args, profileDir }) => {
      if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
    },
  })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const prepared = await value.manager.prepare(`${packageManifest.name}@${packageManifest.version}`)
  await prepared.staging.cancel()
})

test('the pinned prebuilt IM Connect registry install skips install scripts on a warm cache', async () => {
  const packageManifest = candidate('@michengai/dsh-im-connect', '1.0.53')
  const value = await fixture({
    registry: { fetchManifest: async () => packageManifest },
    runner: async ({ args, profileDir }) => {
      if (args[0] !== 'add') return
      assert.ok(args.includes('--offline'))
      assert.ok(args.includes('--ignore-scripts'))
      await materializePackage(profileDir, packageManifest)
    },
  })
  try {
    const prepared = await value.manager.prepare(`${packageManifest.name}@${packageManifest.version}`)
    assert.equal(prepared.version, '1.0.53')
    await prepared.staging.cancel()
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('risk admission bypasses only the declared version mismatch and keeps the staged Runtime graph gate', async () => {
  const name = '@community/risk-admitted'
  const packageManifest = {
    ...candidate(name, '2.0.0'),
    dsh: {
      bundle: { patch: './cordis.patch.yml' },
      compatibility: { desktop: '>=99.0.0' },
    },
  }
  let value
  try {
    value = await fixture({
      registry: { fetchManifest: async () => packageManifest },
      runner: async ({ args, profileDir }) => {
        if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
      },
      runtimeGraphValidator: async () => { throw new Error('protected Runtime graph conflict') },
    })
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    await assert.rejects(
      value.manager.prepare(`${name}@2.0.0`, { allowIncompatible: true }),
      /protected Runtime graph conflict/u,
    )
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    assert.equal((await value.stagingManager.list()).length, 0)
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('a failed staged batch leaves the live profile byte-for-byte unchanged', async () => {
  const first = candidate('@community/first', '1.0.0', 'sha512-Zmlyc3Q=')
  const second = candidate('@community/second', '1.0.0', 'sha512-c2Vjb25k')
  let value
  try {
    value = await fixture({
      registry: {
        fetchManifest: async (name) => name === first.name ? first : second,
      },
      runner: async ({ args, profileDir }) => {
        if (args[0] === 'store') return
        await materializePackage(profileDir, first)
        throw new Error('simulated staged pnpm failure')
      },
    })
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    await assert.rejects(
      value.manager.prepareMany([`${first.name}@1.0.0`, `${second.name}@1.0.0`]),
      /simulated staged pnpm failure/u,
    )
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    assert.equal((await value.stagingManager.list()).length, 0)
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('legacy batch staging preserves enabled and disabled plugin state', async () => {
  const enabled = candidate('@community/enabled', '1.0.0', 'sha512-ZW5hYmxlZA==')
  const disabled = candidate('@community/disabled', '1.0.0', 'sha512-ZGlzYWJsZWQ=')
  let value
  try {
    value = await fixture({
      registry: { fetchManifest: async (name) => name === enabled.name ? enabled : disabled },
      runner: async ({ args, profileDir }) => {
        if (args[0] !== 'add') return
        await materializePackage(profileDir, enabled)
        await materializePackage(profileDir, disabled)
      },
    })
    const prepared = await value.manager.prepareMany([
      `${enabled.name}@1.0.0`,
      `${disabled.name}@1.0.0`,
    ], { enabledNames: [enabled.name] })
    const staged = JSON.parse(await readFile(join(prepared.staging.stageDir, 'package.json'), 'utf8'))
    assert.equal(staged.dsh.profile.bundles.includes(enabled.name), true)
    assert.equal(staged.dsh.profile.bundles.includes(disabled.name), false)
    await prepared.staging.cancel()
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('plugin removal is fully resolved in staging before activation', async () => {
  const installed = candidate('@community/removable', '1.0.0')
  let value
  try {
    value = await fixture({
      runner: async ({ args, profileDir }) => {
        if (args[0] !== 'remove') return
        const manifestPath = join(profileDir, 'package.json')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        delete manifest.dependencies[installed.name]
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        await rm(join(profileDir, 'node_modules', ...installed.name.split('/')), {
          recursive: true,
          force: true,
        })
        await writeFile(join(profileDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
      },
    })
    await materializePackage(value.profileDir, installed)
    const liveManifestPath = join(value.profileDir, 'package.json')
    const liveManifest = JSON.parse(await readFile(liveManifestPath, 'utf8'))
    liveManifest.dsh.profile.bundles.push(installed.name)
    await writeFile(liveManifestPath, `${JSON.stringify(liveManifest, null, 2)}\n`)
    const pluginData = '- id: community-removable-settings\n  config:\n    retained: true\n'
    await writeFile(join(value.profileDir, 'cordis.patch.yml'), pluginData)

    const prepared = await value.manager.prepareRemoval(installed.name)
    assert.equal(JSON.parse(await readFile(liveManifestPath, 'utf8')).dependencies[installed.name], '1.0.0')
    assert.equal(await readFile(join(value.profileDir, 'node_modules', ...installed.name.split('/'), 'package.json'), 'utf8') !== '', true)

    const transaction = await value.manager.applyPreparedRemoval(prepared)
    const activated = JSON.parse(await readFile(liveManifestPath, 'utf8'))
    assert.equal(activated.dependencies[installed.name], undefined)
    assert.equal(activated.dsh.profile.bundles.includes(installed.name), false)
    assert.equal(await readFile(join(value.profileDir, 'cordis.patch.yml'), 'utf8'), pluginData)
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    await transaction.commit()
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('a bundle the kernel would skip cannot be reported as enabled', async t => {
  const name = 'dsh-free-search'
  const legacy = { ...candidate(name, '1.2.2'), engines: { dsh: '>=0.2.1-rc.2 <0.4.0-0' } }
  const value = await fixture({
    registry: { fetchManifest: async () => legacy },
    runner: async ({ args, profileDir }) => {
      if (args[0] === 'add') await materializePackage(profileDir, legacy)
    },
  })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const spec = name + '@' + legacy.version
  const descriptor = await resolveExternalPluginSource(spec)
  const manifest = join(value.profileDir, 'package.json')
  const original = await readFile(manifest, 'utf8')
  const incompatible = { code: 'PLUGIN_RUNTIME_INCOMPATIBLE', message: /dsh-free-search.*1\.2\.2.*内核/u }
  await assert.rejects(value.manager.prepareFullAccessExternal(descriptor), incompatible)
  await assert.rejects(value.manager.prepare(spec, { allowIncompatible: true }), incompatible)
  assert.equal(await readFile(manifest, 'utf8'), original)
  assert.equal((await value.stagingManager.list()).length, 0)

  const disabled = await value.manager.prepareFullAccessExternal(descriptor, { enabled: false })
  const transaction = await value.manager.applyPreparedFullAccessExternal(disabled)
  await transaction.validateActivated()
  await transaction.markRuntimeStarting()
  await transaction.markRuntimeHealthy()
  await transaction.commit()
  const saved = await readFile(manifest, 'utf8')
  assert.ok(!JSON.parse(saved).dsh.profile.bundles.includes(name))
  await assert.rejects(value.manager.setEnabled(name, true), incompatible)
  assert.equal(await readFile(manifest, 'utf8'), saved)

  // Only an existing exact SDK exemption for this profile permits activation.
  const runtime = evaluatePluginCompatibility(legacy).runtimeVersion
  const policy = join(value.profileDir, 'compatibility.json')
  await writeFile(policy, JSON.stringify({ [name + '@1.2.1']: [runtime] }))
  await assert.rejects(value.manager.setEnabled(name, true), incompatible)
  await writeFile(policy, JSON.stringify({ [spec]: [runtime] }))
  const admitted = await value.manager.setEnabled(name, true)
  assert.equal(admitted.result.enabled, true)
  await admitted.rollback()
})

test('full-access local plugins materialize and validate in staging before Runtime downtime', async () => {
  const name = '@external/local-plugin'
  const packageManifest = candidate(name, '1.0.0')
  let value
  try {
    value = await fixture({
      runner: async ({ args, profileDir }) => {
        if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
      },
    })
    const sourceDir = join(value.root, 'external-source')
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'package.json'), JSON.stringify({
      name,
      version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(sourceDir, 'cordis.patch.yml'), 'patch: []\n')
    const descriptor = await resolveExternalPluginSource(sourceDir)
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')

    const prepared = await value.manager.prepareFullAccessExternal(descriptor)
    assert.equal(prepared.name, name)
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    const transaction = await value.manager.applyPreparedFullAccessExternal(prepared)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'package.json'), 'utf8')).dependencies[name], '1.0.0')
    assert.equal(await transaction.rollback(), true)
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

for (const alreadyInstalled of [false, true]) {
  test(`a named external source rejects an unrelated dependency with the target ${alreadyInstalled ? 'installed' : 'absent'}`, async t => {
    const name = '@external/requested'
    const packageManifest = candidate('@external/unrelated', '1.0.0')
    const requested = candidate(name, '1.0.0')
    let addUnrelated = true
    const value = await fixture({
      runner: async ({ args, profileDir }) => {
        if (args[0] !== 'add') return
        if (alreadyInstalled) await materializePackage(profileDir, requested)
        if (addUnrelated) await materializePackage(profileDir, packageManifest)
      },
    })
    t.after(() => rm(value.root, { recursive: true, force: true }))
    if (alreadyInstalled) await materializePackage(value.profileDir, requested)
    const manifestPath = join(value.profileDir, 'package.json')
    const before = await readFile(manifestPath, 'utf8')
    const descriptor = await resolveExternalPluginSource(`npm:${name}@1.0.0`)

    await assert.rejects(value.manager.prepareFullAccessExternal(descriptor), /did not materialize @external\/requested/u)
    assert.equal(await readFile(manifestPath, 'utf8'), before)
    assert.deepEqual(await value.stagingManager.list(), [])
    if (alreadyInstalled) {
      addUnrelated = false
      const reinstall = await value.manager.prepareFullAccessExternal(descriptor)
      assert.equal(reinstall.name, name)
      await reinstall.staging.cancel()
    }
  })
}

test('external npm aliases keep their dependency key and verify the target package name', async t => {
  const alias = 'desktop-alias'
  const target = '@external/aliased-plugin'
  const descriptor = await resolveExternalPluginSource(`${alias}@npm:${target}@^1.0.0`)
  let actualName = target
  const value = await fixture({
    runner: async ({ args, profileDir }) => {
      if (args[0] !== 'add') return
      const packageManifest = candidate(alias, '1.0.0')
      await materializePackage(profileDir, packageManifest)
      await writeFile(join(profileDir, 'node_modules', alias, 'package.json'), JSON.stringify({ ...packageManifest, name: actualName }))
    },
  })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const prepared = await value.manager.prepareFullAccessExternal(descriptor)
  const staged = JSON.parse(await readFile(join(prepared.staging.stageDir, 'package.json'), 'utf8'))
  assert.equal(prepared.name, alias)
  assert.deepEqual(staged.dsh.profile.bundles, [alias])
  await prepared.staging.cancel()

  actualName = '@external/unrelated'
  await assert.rejects(value.manager.prepareFullAccessExternal(descriptor), /external plugin identity changed/u)
  assert.deepEqual(await value.stagingManager.list(), [])
})

test('an alias of a Desktop-managed package is refused before staging', async t => {
  const value = await fixture({ runner: assert.fail })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const descriptor = await resolveExternalPluginSource('desktop-fixture@npm:@deepseek-ai/dsh-base@1.0.0')
  assert.throws(() => value.manager.prepareFullAccessExternal(descriptor), /built-in desktop plugin/u)
  assert.deepEqual(await value.stagingManager.list(), [])
})

test('legacy Git staging binds the expected package identity and disabled state', async () => {
  const name = '@external/legacy-plugin'
  const packageManifest = candidate(name, '1.0.0')
  let value
  try {
    value = await fixture({
      runner: async ({ args, profileDir }) => {
        if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
      },
    })
    const sourceDir = join(value.root, 'legacy-source')
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'package.json'), JSON.stringify(packageManifest))
    await writeFile(join(sourceDir, 'cordis.patch.yml'), 'patch: []\n')
    const descriptor = await resolveExternalPluginSource(sourceDir)

    await assert.rejects(
      value.manager.prepareFullAccessExternal(descriptor, { expectedName: '@external/changed' }),
      /external plugin identity changed/u,
    )
    const prepared = await value.manager.prepareFullAccessExternal(descriptor, { expectedName: name, enabled: false })
    const staged = JSON.parse(await readFile(join(prepared.staging.stageDir, 'package.json'), 'utf8'))
    assert.equal(staged.dsh.profile.bundles.includes(name), false)
    await prepared.staging.cancel()
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('full-access protected graph conflict is rejected while Live Profile stays unchanged', async () => {
  const name = '@external/conflicting-plugin'
  const packageManifest = candidate(name, '1.0.0')
  let value
  try {
    value = await fixture({
      runtimeGraphValidator: async () => {
        const error = new Error('protected Runtime conflict')
        error.code = 'PROTECTED_TRANSITIVE_VERSION_CONFLICT'
        throw error
      },
      runner: async ({ args, profileDir }) => {
        if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
      },
    })
    const sourceDir = join(value.root, 'conflicting-source')
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'package.json'), JSON.stringify({
      name,
      version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(sourceDir, 'cordis.patch.yml'), 'patch: []\n')
    const descriptor = await resolveExternalPluginSource(sourceDir)
    const original = await readFile(join(value.profileDir, 'package.json'), 'utf8')

    await assert.rejects(
      value.manager.prepareFullAccessExternal(descriptor),
      { code: 'PROTECTED_TRANSITIVE_VERSION_CONFLICT' },
    )
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), original)
    assert.equal((await value.stagingManager.list()).length, 0)
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('a production manager cannot fall back to direct Live Profile mutation', async () => {
  let value
  let runnerCalls = 0
  try {
    value = await fixture({
      runner: async () => { runnerCalls += 1 },
    })
    for (const operation of [
      () => value.manager.install('@community/unsafe@1.0.0'),
      () => value.manager.remove('@community/unsafe'),
      () => value.manager.applyPrepared({
        name: '@community/unsafe',
        version: '1.0.0',
        spec: '@community/unsafe@1.0.0',
      }),
      () => value.manager.applyPreparedBatch({
        items: [{
          name: '@community/unsafe',
          version: '1.0.0',
          spec: '@community/unsafe@1.0.0',
          integrity: 'sha512-dW5zYWZl',
        }],
      }),
    ]) {
      await assert.rejects(operation(), { code: 'PLUGIN_STAGING_REQUIRED' })
    }
    assert.equal(runnerCalls, 0)
    assert.deepEqual(JSON.parse(await readFile(join(value.profileDir, 'package.json'), 'utf8')).dependencies, {})
  } finally {
    if (value) await rm(value.root, { recursive: true, force: true })
  }
})

test('registry plugin staging restores a missing protected link before activating the verified graph', async t => {
  const packageManifest = candidate('@community/market-plugin', '1.0.0')
  const name = 'protected-runtime'
  const policy = createRuntimePackagePolicy({ desktopRuntime: [name] })
  let baseline
  const value = await fixture({
    registry: { fetchManifest: async () => packageManifest },
    async runner({ args, profileDir }) {
      if (args[0] === 'add') await materializePackage(profileDir, packageManifest)
    },
    runtimeGraphValidator: (profileDir, options) => validateProtectedRuntimeGraph({
      profileDir, baseline, policy, ...options,
    }),
  })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const source = join(value.root, 'application-runtime')
  const target = join(value.profileDir, 'node_modules', name)
  const profileManifest = join(value.profileDir, 'package.json')
  await mkdir(source)
  await writeFile(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  const profile = JSON.parse(await readFile(profileManifest, 'utf8'))
  profile.dependencies[name] = 'link:' + source.split(sep).join('/')
  await writeFile(profileManifest, JSON.stringify(profile))
  baseline = await createRuntimeBaseline({
    desktopVersion: '6.2.2',
    runtimeVersion: '0.2.3-alpha.2',
    packageRoots: new Map([[name, source]]),
    policy,
  })

  const prepared = await value.manager.prepare(packageManifest.name)
  assert.equal(await realpath(join(prepared.staging.stageDir, 'node_modules', name)), await realpath(source))
  assert.deepEqual(JSON.parse(await readFile(profileManifest, 'utf8')), profile)

  const transaction = await value.manager.applyPrepared(prepared)
  await transaction.validateActivated()
  await transaction.markRuntimeStarting()
  await transaction.markRuntimeHealthy()
  await transaction.commit()

  assert.equal(await realpath(target), await realpath(source))
  const installed = JSON.parse(await readFile(profileManifest, 'utf8'))
  assert.equal(installed.dependencies[packageManifest.name], packageManifest.version)
})