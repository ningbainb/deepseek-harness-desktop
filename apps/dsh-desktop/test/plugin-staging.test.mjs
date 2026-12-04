import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import fsPromises from 'node:fs/promises'
import { lstat, mkdir, mkdtemp, readFile, readlink, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { parse as parseYaml } from 'yaml'

import { PluginStagingManager } from '../src/extensions/plugin-staging.mjs'
import { ensureDesktopProfile, setAgentTeamProfileEnabled } from '../src/profile.mjs'
import { USER_PLUGIN_ARCHIVE_RECOVERY_CODES, UserPluginArchive } from '../src/user-plugin-archive.mjs'

async function fixture({ onPhase, onLockCleanupError } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-staging-'))
  const profileDir = join(root, 'profiles', 'desktop')
  const transactionRoot = join(root, 'profiles', '.plugin-transactions')
  const archiveDir = join(root, 'plugin-archives', 'desktop')
  await mkdir(join(profileDir, 'node_modules', 'community-plugin'), { recursive: true })
  await writeFile(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'profile',
    private: true,
    dependencies: { 'community-plugin': '1.0.0' },
  }, null, 2)}\n`)
  await writeFile(join(profileDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  await writeFile(join(profileDir, 'node_modules', 'community-plugin', 'package.json'), JSON.stringify({
    name: 'community-plugin',
    version: '1.0.0',
  }))
  const profileArchive = new UserPluginArchive({ profileDir, archiveDir })
  const manager = new PluginStagingManager({ profileDir, transactionRoot, onPhase, onLockCleanupError })
  return { root, profileDir, transactionRoot, archiveDir, profileArchive, manager }
}

async function prepareChangedStage(value, { version = '2.0.0' } = {}) {
  const staged = await value.manager.begin({ operation: 'plugin-install', pluginIds: ['community-plugin'] })
  const stagePackageRoot = join(staged.stageDir, 'node_modules', 'community-plugin')
  await mkdir(stagePackageRoot, { recursive: true })
  await writeFile(join(staged.stageDir, 'package.json'), `${JSON.stringify({
    name: 'profile',
    private: true,
    dependencies: { 'community-plugin': version },
  }, null, 2)}\n`)
  await writeFile(join(staged.stageDir, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'\n# ${version}\n`)
  await writeFile(join(stagePackageRoot, 'package.json'), JSON.stringify({
    name: 'community-plugin',
    version,
  }))
  await staged.markDependenciesResolved()
  await staged.markGraphValidated()
  return staged
}

test('dependency resolution happens in staging without changing the live profile', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'package.json'), 'utf8')).dependencies['community-plugin'], '1.0.0')
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
    assert.equal((await value.manager.list())[0].phase, 'GRAPH_VALIDATED')
    await staged.cancel()
    assert.deepEqual(await value.manager.list(), [])
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

for (const changedFile of ['package.json', 'pnpm-lock.yaml']) {
  test(`staged activation preserves a newer ${changedFile} in the live profile`, async () => {
    const value = await fixture()
    try {
      const staged = await prepareChangedStage(value)
      const path = join(value.profileDir, changedFile)
      if (changedFile === 'package.json') {
        await setAgentTeamProfileEnabled({ profileDir: value.profileDir, enabled: true })
      } else {
        await writeFile(path, "lockfileVersion: '9.0'\n# newer resolution\n")
      }
      const current = await readFile(path, 'utf8')

      await assert.rejects(staged.activate(), /plugin profile changed while.*prepared/u)

      assert.equal(await readFile(path, 'utf8'), current)
      assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
      await assert.rejects(lstat(value.manager.backupDirectory(staged.transactionId)), { code: 'ENOENT' })
      assert.deepEqual(await value.manager.list(), [])
      assert.equal(await staged.cancel(), false)
      const retry = await value.manager.begin({ operation: 'plugin-install', pluginIds: ['community-plugin'] })
      assert.equal(await readFile(join(retry.stageDir, changedFile), 'utf8'), current)
      await retry.cancel()
    } finally {
      await rm(value.root, { recursive: true, force: true })
    }
  })
}

test('failed activation preflight clears staging even when the live lockfile stops being a regular file', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const path = join(value.profileDir, 'pnpm-lock.yaml')
    await rm(path)
    await mkdir(path)

    await assert.rejects(staged.activate(), /activation input must be a regular file/u)

    assert.equal((await lstat(path)).isDirectory(), true)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
    assert.deepEqual(await value.manager.list(), [])
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('local lockfile dependencies resolve against the live profile while staged', async () => {
  const value = await fixture()
  try {
    const lockPath = join(value.profileDir, 'pnpm-lock.yaml')
    const local = "../../local plugins/author's plugin"
    const packageId = `local-plugin@file:${local}`
    const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      local-plugin:
        specifier: "file:${local}"
        version: "file:${local}(patch_hash=abc)"
packages:
  "${packageId}":
    resolution: {directory: "${local}", type: directory}
  remote@1.0.0:
    resolution: {integrity: sha512-example}
snapshots:
  "${packageId}(patch_hash=abc)": {}
`
    await writeFile(lockPath, lock)
    await writeFile(join(value.profileDir, 'package.json'), JSON.stringify({
      dependencies: { 'local-plugin': `file:${local}` },
    }))
    const staged = await value.manager.begin({ operation: 'plugin-install', pluginIds: ['community-plugin'] })
    const absolute = join(value.root, "local plugins/author's plugin").replaceAll('\\', '/')
    const parsed = parseYaml(await readFile(join(staged.stageDir, 'pnpm-lock.yaml'), 'utf8'))
    assert.deepEqual(parsed.importers['.'].dependencies['local-plugin'], {
      specifier: `file:${absolute}`,
      version: `file:${absolute}(patch_hash=abc)`,
    })
    assert.equal(parsed.packages[`local-plugin@file:${absolute}`].resolution.directory, absolute)
    assert.equal(parsed.packages['remote@1.0.0'].resolution.integrity, 'sha512-example')
    assert.ok(Object.hasOwn(parsed.snapshots, `local-plugin@file:${absolute}(patch_hash=abc)`))
    const manifest = JSON.parse(await readFile(join(staged.stageDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies['local-plugin'], `file:${absolute}`)
    assert.equal(await readFile(lockPath, 'utf8'), lock)

    // Simulate pnpm rewriting the locator relative to its current directory.
    const stageRelative = '../../../../local plugins/author\'s plugin'
    await writeFile(join(staged.stageDir, 'pnpm-lock.yaml'), lock.replaceAll(local, stageRelative))
    await mkdir(join(staged.stageDir, 'node_modules'), { recursive: true })
    await staged.markDependenciesResolved()
    await staged.markGraphValidated()
    const activated = await staged.activate()
    const live = parseYaml(await readFile(lockPath, 'utf8'))
    assert.equal(live.packages[`local-plugin@file:${absolute}`].resolution.directory, absolute)
    await activated.rollback()
    assert.equal(await readFile(lockPath, 'utf8'), lock)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('staged activation retains the rollback handle if the manifest lock cannot be removed', async t => {
  let cleanupFaultInstalled = false
  const cleanupErrors = []
  const value = await fixture({
    onLockCleanupError: error => cleanupErrors.push(error),
    onPhase(event) {
      if (event.phase !== 'NEW_ENV_ACTIVATED') return
      const lockPath = join(value.profileDir, 'package.json.lock')
      rmSync(lockPath)
      mkdirSync(lockPath)
      cleanupFaultInstalled = true
    },
  })
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const manifestPath = join(value.profileDir, 'package.json')
  const previousManifest = await readFile(manifestPath)
  const staged = await prepareChangedStage(value)
  const transaction = await staged.activate()

  assert.equal(cleanupFaultInstalled, true)
  assert.deepEqual(cleanupErrors.map(error => error.code), ['ERR_FS_EISDIR'])
  assert.equal((await value.manager.list())[0].phase, 'NEW_ENV_ACTIVATED')
  assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).dependencies['community-plugin'], '2.0.0')
  await rm(join(value.profileDir, 'package.json.lock'), { recursive: true })

  assert.equal(await transaction.rollback(), true)
  assert.deepEqual(await readFile(manifestPath), previousManifest)
  assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
  assert.deepEqual(await value.manager.list(), [])
})

for (const mode of ['explicit rollback', 'startup recovery']) {
  test(`staged ${mode} preserves settings outside the files it publishes`, async t => {
    const value = await fixture()
    t.after(() => rm(value.root, { recursive: true, force: true }))
    const patchPath = join(value.profileDir, 'cordis.patch.yml')
    const npmrc = join(value.profileDir, '.npmrc')
    const manifest = join(value.profileDir, 'package.json')
    const original = await readFile(manifest)
    await writeFile(patchPath, '- id: original\n')
    const transaction = await (await prepareChangedStage(value)).activate()
    await writeFile(patchPath, '- id: saved-after-activation\n')
    await writeFile(npmrc, '# created after activation\n')

    if (mode === 'explicit rollback') assert.equal(await transaction.rollback(), true)
    else assert.equal((await new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot }).recover()).outcome, 'rolled-back')

    assert.deepEqual(await readFile(manifest), original)
    assert.equal(await readFile(patchPath, 'utf8'), '- id: saved-after-activation\n')
    assert.equal(await readFile(npmrc, 'utf8'), '# created after activation\n')
  })
}

for (const changedFile of ['package.json', 'pnpm-lock.yaml']) {
  test(`staged rollback does not overwrite a later ${changedFile} edit`, async t => {
    const value = await fixture()
    t.after(() => rm(value.root, { recursive: true, force: true }))
    const transaction = await (await prepareChangedStage(value)).activate()
    const path = join(value.profileDir, changedFile)
    const current = await readFile(path, 'utf8')
    const newer = changedFile === 'package.json'
      ? JSON.stringify({ ...JSON.parse(current), custom: 'saved-after-activation' })
      : current + '# saved after activation\n'
    await writeFile(path, newer)

    await assert.rejects(transaction.rollback(), /plugin profile changed after activation/u)
    const reopened = new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot })
    const result = await reopened.recover()
    assert.equal(result.blocked, true)
    assert.equal(result.code, 'PLUGIN_STAGED_CONFIGURATION_CHANGED')
    assert.equal(await readFile(path, 'utf8'), newer)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '2.0.0')
  })
}

test('startup recovery accepts a manifest written by recorded Desktop preparation', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const path = join(value.profileDir, 'package.json')
  const original = await readFile(path, 'utf8')
  const transaction = await (await prepareChangedStage(value)).activate()
  const published = await readFile(path, 'utf8')

  await ensureDesktopProfile({
    dshHome: value.root,
    packageRoots: new Map(),
    beforeManifestWrite: transaction.recordManifestPublication,
  })
  assert.notEqual(await readFile(path, 'utf8'), published)

  const reopened = new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot })
  const recovery = await reopened.recover()
  assert.equal(recovery.outcome, 'rolled-back')
  assert.equal(await readFile(path, 'utf8'), original)
})

test('a rollback conflict after health remains a rollback decision on restart', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const transaction = await (await prepareChangedStage(value)).activate()
  await transaction.validateActivated()
  await transaction.markRuntimeStarting()
  await transaction.markRuntimeHealthy()
  const path = join(value.profileDir, 'package.json')
  const protectedEdit = '{"changedAfterHealth":true}\n'
  await writeFile(path, protectedEdit)
  await assert.rejects(transaction.rollback(), /plugin profile changed after activation/u)

  const reopened = new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot })
  assert.equal((await reopened.list())[0].phase, 'ROLLING_BACK')
  await assert.rejects(reopened.advance(transaction.transactionId, 'FAILED'), /cannot advance/u)
  await assert.rejects(reopened.cancel(transaction.transactionId), /must be rolled back/u)
  assert.equal((await reopened.recover()).blocked, true)
  assert.equal(await readFile(path, 'utf8'), protectedEdit)
  await assert.doesNotReject(lstat(reopened.backupDirectory(transaction.transactionId)))
})

test('staged rollback replaces its manifest without first moving the live file away', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const path = join(value.profileDir, 'package.json')
  const original = await readFile(path)
  const transaction = await (await prepareChangedStage(value)).activate()
  const rename = fsPromises.rename
  const fault = t.mock.method(fsPromises, 'rename', async (from, to) => {
    assert.notEqual(from, path, 'the current manifest must remain visible until replacement')
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await transaction.rollback(), true)
    assert.deepEqual(await readFile(path), original)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
})

test('staged activation commits only after post-activation validation and health', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const validations = []
    const transaction = await staged.activate({
      profileArchive: value.profileArchive,
      validateActivated: async (profileDir) => { validations.push(profileDir) },
      result: Object.freeze({ name: 'community-plugin', version: '2.0.0' }),
    })
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'package.json'), 'utf8')).dependencies['community-plugin'], '2.0.0')
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '2.0.0')
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    assert.deepEqual(validations, [value.profileDir])
    assert.equal((await value.manager.list())[0].phase, 'RUNTIME_HEALTHY')
    await assert.doesNotReject(lstat(value.manager.backupDirectory(staged.transactionId)))
    assert.equal(await transaction.commit(), true)
    assert.deepEqual(await value.manager.list(), [])
    await assert.rejects(lstat(value.manager.backupDirectory(staged.transactionId)), { code: 'ENOENT' })
    assert.equal((await value.profileArchive.getState()).active, undefined)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('staged rollback keeps the restored result when the nested archive marker cannot be removed', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const manifest = join(value.profileDir, 'package.json')
  const original = await readFile(manifest)
  const transaction = await (await prepareChangedStage(value)).activate()
  const archive = new UserPluginArchive({
    profileDir: value.profileDir,
    archiveDir: value.manager.backupDirectory(transaction.transactionId),
  })
  const remove = fsPromises.rm
  let cleanupFailed = false
  const fault = t.mock.method(fsPromises, 'rm', async (path, options) => {
    if (path === archive.activeJournalPath) {
      cleanupFailed = true
      throw new Error('synthetic nested archive marker cleanup failure')
    }
    return remove(path, options)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await transaction.rollback(), true)
    assert.equal(cleanupFailed, true)
    assert.deepEqual(await readFile(manifest), original)
    assert.equal(await transaction.rollback(), false)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a durable staged rollback survives cleanup failure and startup resumes that cleanup', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const manifestPath = join(value.profileDir, 'package.json')
  const previous = await readFile(manifestPath)
  const staged = await prepareChangedStage(value)
  const transaction = await staged.activate()
  const rename = fsPromises.rename
  const fault = t.mock.method(fsPromises, 'rename', async (source, target) => {
    if (source === value.manager.activePath) throw new Error('synthetic active marker cleanup failure')
    return rename(source, target)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await transaction.rollback(), true)
    assert.equal(await transaction.rollback(), false)
    assert.equal(await transaction.commit(), false)
    assert.equal((await value.manager.list())[0].phase, 'ROLLED_BACK')
    assert.deepEqual(await readFile(manifestPath), previous)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }

  const reopened = new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot })
  assert.deepEqual(await reopened.recover(), {
    recovered: true, transactionId: transaction.transactionId, previousPhase: 'ROLLED_BACK', outcome: 'rolled-back',
  })
  assert.deepEqual(await reopened.list(), [])
  assert.deepEqual(await reopened.recover(), { recovered: false })
  assert.deepEqual(await readFile(manifestPath), previous)
})

test('startup retries retired plugin cleanup after partially removing the transaction directory', async t => {
  const value = await fixture()
  t.after(() => rm(value.root, { recursive: true, force: true }))
  const manifestPath = join(value.profileDir, 'package.json')
  const original = await readFile(manifestPath)
  const staged = await prepareChangedStage(value)
  const transaction = await staged.activate()
  const retained = value.manager.transactionDirectory(transaction.transactionId)
  const remove = fsPromises.rm
  const fault = t.mock.method(fsPromises, 'rm', async (path, options) => {
    if (path === retained) {
      await remove(value.manager.journalPath(transaction.transactionId))
      throw new Error('synthetic partial transaction directory removal')
    }
    return remove(path, options)
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await transaction.rollback(), true)
    await assert.rejects(lstat(value.manager.activePath), { code: 'ENOENT' })
    await assert.doesNotReject(lstat(retained))
    assert.deepEqual(await readFile(manifestPath), original)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }

  const userEdit = Buffer.concat([original, Buffer.from('\n')])
  await writeFile(manifestPath, userEdit)
  const reopened = new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: value.transactionRoot })
  assert.deepEqual(await reopened.recover(), { recovered: false })
  await assert.rejects(lstat(retained), { code: 'ENOENT' })
  assert.deepEqual(await reopened.list(), [])
  assert.deepEqual(await readFile(manifestPath), userEdit)
})

test('activation rollback restores the exact manifest, lockfile, and dependency tree', async () => {
  const value = await fixture()
  try {
    const originalManifest = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const originalLock = await readFile(join(value.profileDir, 'pnpm-lock.yaml'), 'utf8')
    const staged = await prepareChangedStage(value)
    const transaction = await staged.activate({ profileArchive: value.profileArchive })
    assert.equal(await transaction.rollback(), true)
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), originalManifest)
    assert.equal(await readFile(join(value.profileDir, 'pnpm-lock.yaml'), 'utf8'), originalLock)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
    await assert.rejects(lstat(value.manager.backupDirectory(staged.transactionId)), { code: 'ENOENT' })
    assert.equal((await value.profileArchive.getState()).active, undefined)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('activation relocates absolute pnpm package and transitive links before removing staging', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const modules = join(staged.stageDir, 'node_modules')
    const store = join(modules, '.pnpm', 'linked-plugin@1.0.0', 'node_modules')
    const packageRoot = join(store, 'linked-plugin')
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: 'linked-plugin', version: '1.0.0' }))
    await symlink(packageRoot, join(modules, 'linked-plugin'), 'junction')
    await symlink(join(modules, 'community-plugin'), join(store, 'community-plugin'), 'junction')
    const external = join(value.root, 'external-sdk')
    await mkdir(external)
    await writeFile(join(external, 'unchanged.txt'), 'external data')
    await symlink(external, join(modules, 'external-sdk'), 'junction')
    const externalLink = await readlink(join(modules, 'external-sdk'))
    const transaction = await staged.activate()
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    await transaction.commit()
    const live = join(value.profileDir, 'node_modules')
    assert.equal(JSON.parse(await readFile(join(live, 'linked-plugin', 'package.json'), 'utf8')).name, 'linked-plugin')
    assert.equal(JSON.parse(await readFile(join(live, '.pnpm', 'linked-plugin@1.0.0', 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '2.0.0')
    assert.equal(await readlink(join(live, 'external-sdk')), externalLink)
    assert.equal(await readFile(join(external, 'unchanged.txt'), 'utf8'), 'external data')
    await assert.rejects(lstat(staged.stageDir), { code: 'ENOENT' })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('relocated plugin links remain inside the transaction rollback boundary', async () => {
  const value = await fixture()
  try {
    const originalManifest = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const staged = await prepareChangedStage(value)
    await symlink(join(staged.stageDir, 'node_modules', 'community-plugin'), join(staged.stageDir, 'node_modules', 'linked-plugin'), 'junction')
    const transaction = await staged.activate()
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'linked-plugin', 'package.json'), 'utf8')).version, '2.0.0')
    await transaction.rollback()
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), originalManifest)
    await assert.rejects(lstat(join(value.profileDir, 'node_modules', 'linked-plugin')), { code: 'ENOENT' })
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('activation rejects an unresolved internal package link and restores the previous environment', async () => {
  const value = await fixture()
  try {
    const originalManifest = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const originalLock = await readFile(join(value.profileDir, 'pnpm-lock.yaml'), 'utf8')
    const staged = await prepareChangedStage(value)
    await symlink(join(staged.stageDir, 'node_modules', '.pnpm', 'missing-package'), join(staged.stageDir, 'node_modules', 'missing-package'), 'junction')
    await assert.rejects(staged.activate(), { code: 'ENOENT' })
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), originalManifest)
    assert.equal(await readFile(join(value.profileDir, 'pnpm-lock.yaml'), 'utf8'), originalLock)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
    assert.equal((await value.manager.list())[0].phase, 'ROLLED_BACK')
    await assert.rejects(lstat(join(value.profileDir, 'node_modules', 'missing-package')), { code: 'ENOENT' })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('commit is rejected until Runtime health is durable and rollback remains available', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const transaction = await staged.activate({ profileArchive: value.profileArchive })
    await assert.rejects(transaction.commit(), /cannot commit from NEW_ENV_ACTIVATED/u)
    await assert.doesNotReject(lstat(value.manager.backupDirectory(staged.transactionId)))
    assert.equal(await transaction.rollback(), true)
    assert.equal(
      JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version,
      '1.0.0',
    )
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('one persistent writer lock rejects concurrent mutations and stale staging is recoverable', async () => {
  const value = await fixture()
  try {
    const staged = await value.manager.begin({ operation: 'plugin-install', pluginIds: ['first'] })
    const secondManager = new PluginStagingManager({
      profileDir: value.profileDir,
      transactionRoot: value.transactionRoot,
    })
    await assert.rejects(
      secondManager.begin({ operation: 'plugin-remove', pluginIds: ['second'] }),
      { code: 'PLUGIN_MUTATION_BUSY' },
    )
    const recovery = await secondManager.recover({ profileArchive: value.profileArchive })
    assert.equal(recovery.recovered, true)
    assert.equal(recovery.transactionId, staged.transactionId)
    assert.equal((await secondManager.list()).length, 0)
    assert.equal(dirname(value.transactionRoot), dirname(value.profileDir))
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

for (const phase of ['RUNTIME_STOPPING', 'OLD_ENV_ARCHIVED']) {
  test(`cancellation at ${phase} preserves the archived profile for restart recovery`, async () => {
    const value = await fixture()
    try {
      const originalManifest = await readFile(join(value.profileDir, 'package.json'), 'utf8')
      const staged = await prepareChangedStage(value)
      const transactionArchive = new UserPluginArchive({
        profileDir: value.profileDir,
        archiveDir: value.manager.backupDirectory(staged.transactionId),
      })
      await value.manager.advance(staged.transactionId, 'RUNTIME_STOPPING')
      await transactionArchive.begin({ operation: 'plugin-install', nodeModulesTransfer: 'move' })
      if (phase === 'OLD_ENV_ARCHIVED') await value.manager.advance(staged.transactionId, phase)
      await assert.rejects(staged.cancel(), /must be rolled back/u)
      assert.equal((await transactionArchive.getState()).active?.phase, 'archived')
      const recoveredManager = new PluginStagingManager({
        profileDir: value.profileDir,
        transactionRoot: value.transactionRoot,
      })
      const stagingResult = await recoveredManager.recover({ profileArchive: value.profileArchive })
      assert.equal(stagingResult.previousPhase, phase)
      assert.equal(stagingResult.outcome, 'rolled-back')
      assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), originalManifest)
      assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
    } finally {
      await rm(value.root, { recursive: true, force: true })
    }
  })
}

test('restart recovery reports a damaged staged archive without clearing either transaction', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const backupDirectory = value.manager.backupDirectory(staged.transactionId)
    const transactionArchive = new UserPluginArchive({
      profileDir: value.profileDir,
      archiveDir: backupDirectory,
    })
    await transactionArchive.begin({ operation: 'plugin-install', nodeModulesTransfer: 'move' })
    await value.manager.advance(staged.transactionId, 'RUNTIME_STOPPING')
    await value.manager.advance(staged.transactionId, 'OLD_ENV_ARCHIVED')
    const archivedManifest = join(backupDirectory, 'snapshots', (await transactionArchive.getState()).active.snapshotId, 'node_modules', 'community-plugin', 'package.json')
    await writeFile(archivedManifest, JSON.stringify({ name: 'community-plugin', version: 'damaged' }))

    const recoveredManager = new PluginStagingManager({
      profileDir: value.profileDir,
      transactionRoot: value.transactionRoot,
    })
    const recovery = await recoveredManager.recover({ profileArchive: value.profileArchive })

    assert.deepEqual(recovery, {
      recovered: false,
      blocked: true,
      code: USER_PLUGIN_ARCHIVE_RECOVERY_CODES.INVENTORY_MISMATCH,
      phase: 'archived',
      source: 'staged-plugin-transaction',
    })
    await assert.rejects(lstat(join(value.profileDir, 'node_modules')), { code: 'ENOENT' })
    assert.equal((await transactionArchive.getState()).active?.phase, 'archived')
    assert.equal((await recoveredManager.list())[0]?.phase, 'OLD_ENV_ARCHIVED')

    assert.deepEqual(await recoveredManager.quarantineBlockedRecovery(), {
      quarantined: true,
      nestedQuarantined: true,
    })
    assert.equal((await transactionArchive.getState()).active, undefined)
    assert.equal((await readdir(value.transactionRoot)).some((name) => name.startsWith('blocked-active-')), true)
    assert.deepEqual(await recoveredManager.recover({ profileArchive: value.profileArchive }), { recovered: false })
    assert.equal((await recoveredManager.list())[0]?.phase, 'OLD_ENV_ARCHIVED')
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('restart recovery rolls back an activated environment that was never healthy', async () => {
  const value = await fixture()
  try {
    const originalManifest = await readFile(join(value.profileDir, 'package.json'), 'utf8')
    const staged = await prepareChangedStage(value)
    await staged.activate({ profileArchive: value.profileArchive })
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '2.0.0')

    const recoveredManager = new PluginStagingManager({
      profileDir: value.profileDir,
      transactionRoot: value.transactionRoot,
    })
    const stagingResult = await recoveredManager.recover({ profileArchive: value.profileArchive })
    assert.equal(stagingResult.previousPhase, 'NEW_ENV_ACTIVATED')
    assert.equal(stagingResult.outcome, 'rolled-back')
    assert.equal(await readFile(join(value.profileDir, 'package.json'), 'utf8'), originalManifest)
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '1.0.0')
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('restart recovery commits an environment already proven Runtime healthy', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const transaction = await staged.activate({ profileArchive: value.profileArchive })
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()

    const recoveredManager = new PluginStagingManager({
      profileDir: value.profileDir,
      transactionRoot: value.transactionRoot,
    })
    const result = await recoveredManager.recover({ profileArchive: value.profileArchive })
    assert.equal(result.previousPhase, 'RUNTIME_HEALTHY')
    assert.equal(result.outcome, 'committed')
    assert.equal(JSON.parse(await readFile(join(value.profileDir, 'node_modules', 'community-plugin', 'package.json'), 'utf8')).version, '2.0.0')
    await assert.rejects(lstat(value.manager.backupDirectory(staged.transactionId)), { code: 'ENOENT' })
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('restart recovery finishes archive cleanup after a durable commit decision', async () => {
  const value = await fixture()
  try {
    const staged = await prepareChangedStage(value)
    const transaction = await staged.activate({ profileArchive: value.profileArchive })
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    await value.manager.advance(staged.transactionId, 'COMMITTED')

    const recovered = await value.manager.recover({ profileArchive: value.profileArchive })
    assert.equal(recovered.recovered, true)
    assert.equal(recovered.previousPhase, 'COMMITTED')
    assert.equal(recovered.outcome, 'committed')
    assert.equal((await value.profileArchive.getState()).active, undefined)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})

test('transaction journal phases are ordered and share one diagnostic transaction id', async () => {
  const events = []
  const value = await fixture({ onPhase: (event) => events.push(event) })
  try {
    const staged = await prepareChangedStage(value)
    const transaction = await staged.activate({ profileArchive: value.profileArchive })
    await transaction.validateActivated()
    await transaction.markRuntimeStarting()
    await transaction.markRuntimeHealthy()
    await transaction.commit()
    assert.deepEqual(events.map((event) => event.phase), [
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
    assert.equal(new Set(events.map((event) => event.transactionId)).size, 1)
    assert.equal(events[0].transactionId, staged.transactionId)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
})
for (const kind of ['archive', 'upgrade']) {
  test(`restart recovers user files after the ${kind} process exits while replacing its journal`, async () => {
    const value = await fixture()
    try {
      const originalManifest = await readFile(join(value.profileDir, 'package.json'))
      const local = join(value.profileDir, 'node_modules', 'community-plugin', 'user-edits.bin')
      const bytes = Buffer.from([0, 17, 255])
      await writeFile(local, bytes)
      let id, root
      if (kind === 'upgrade') {
        const stage = await prepareChangedStage(value)
        await stage.activate()
        id = stage.transactionId
        root = value.transactionRoot
      } else {
        const transaction = await value.profileArchive.begin({ operation: 'repair', nodeModulesTransfer: 'move' })
        id = transaction.transactionId
        root = value.archiveDir
        await writeFile(join(value.profileDir, 'package.json'), '{}')
      }
      const child = spawnSync(process.execPath, [fileURLToPath(new URL('./fixtures/plugin-journal-interruption.mjs', import.meta.url)), kind, value.profileDir, root, id], {
        encoding: 'utf8', windowsHide: true, timeout: 15_000,
      })
      assert.equal(child.status, 73, child.stderr || child.error?.message)
      const restarted = kind === 'upgrade'
        ? new PluginStagingManager({ profileDir: value.profileDir, transactionRoot: root })
        : new UserPluginArchive({ profileDir: value.profileDir, archiveDir: root })
      assert.equal((await restarted.recover()).recovered, true)
      assert.deepEqual(await readFile(join(value.profileDir, 'package.json')), originalManifest)
      assert.deepEqual(await readFile(local), bytes)
      assert.equal((await restarted.recover()).recovered, false)
    } finally {
      await rm(value.root, { recursive: true, force: true })
    }
  })
}
