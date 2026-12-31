import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { Context } from '@deepseek-ai/cordis'
import {
  boot, composeEntries, evaluatePluginCompatibility, getDshRuntimeVersion, prepareProfilePatches, recomposeProfile,
} from '@deepseek-ai/dsh-app-boot'
import { mergeDesktopPatch, resolvePackageRoot, resolveRuntimePackages } from '../src/profile.mjs'
import { adaptDesktopClientHmrPatches } from '../src/runtime-client-hmr.mjs'
import { adaptRuntimeOptionalContextSafety } from '../src/runtime-optional-context-safety.mjs'

const composition = () => import('../src/runtime-profile-composition.mjs')
const rootUrl = 'file:///E:/isolated-profile/cordis.yml'
const official = '@deepseek-ai/dsh-client-hmr'
const desktop = '@ningbainb/dsh-desktop-client-hmr'
const patchesFor = (pollIntervalMs, disabled = true) => [
  { insert: [{ id: 'client-hmr', name: official }] },
  { id: 'client-hmr', name: desktop, disabled, config: { pollIntervalMs } },
]

test('the official boot preflight accepts every installed Desktop plugin without exemptions', async () => {
  const appDir = join(import.meta.dirname, '..')
  const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
  const appManifest = join(appDir, 'package.json')
  const version = (await readJson(appManifest)).dependencies['@deepseek-ai/dsh']
  const { plugins, runtimeVersion } = await readJson(join(appDir, 'runtime-support/builtin-plugin-adaptation.json'))
  const roots = resolveRuntimePackages()
  assert.equal(getDshRuntimeVersion(), version)
  assert.equal(runtimeVersion, version)
  assert.ok(plugins.length > 0)
  for (const { name } of plugins) {
    const directory = roots.get(name) ?? resolvePackageRoot(name, [appManifest])
    assert.ok(directory, `Missing installed plugin ${name}`)
    const manifest = await readJson(join(directory, 'package.json'))
    assert.equal(evaluatePluginCompatibility(manifest), undefined, `${name} rejected by DSH ${version}`)
  }
})

test('installed ConfigEditor persists candidates and rollbacks before reconciling the Root Include', async () => {
  const require = createRequire(import.meta.url)
  const sdkRequire = createRequire(require.resolve('@deepseek-ai/dsh/package.json'))
  const source = await readFile(sdkRequire.resolve('@deepseek-ai/dsh-config-editor'), 'utf8')
  if (['0.3.0-rc.1', '0.3.0-rc.2', '0.4.0-alpha.1', '0.4.0-rc.2'].includes(sdkRequire('@deepseek-ai/dsh/package.json').version)) {
    // DSH 0.3 RC and 0.4 split validation, locking and both reloads across three shared
    // methods. Check the call path, not just the presence of each operation.
    const replace = source.indexOf('async replaceConfig(entry, change, requireActive)')
    const exclusive = source.indexOf('await this.exclusive(async () =>', replace)
    const synchronize = source.indexOf('await this.synchronize(entry)', exclusive)
    const validate = source.indexOf('fiber.resolveConfig(next)', synchronize)
    const commit = source.indexOf('await this.commit(beforePatches, new Map([[id, next]])', validate)
    assert.ok(replace >= 0 && replace < exclusive && exclusive < synchronize && synchronize < validate && validate < commit)
    assert.match(source, /await this\.replaceConfig\(entry, change, true\)/u)
    assert.match(source, /await this\.replaceConfig\(entry, change, false\)/u)
    assert.match(source, /withFileLock\(join\(this\.ownerContext\.profileContext\.dir, "package\.json"\), \(\) => withFileLock\(this\.homePatchPath, run\)\)/u)
    assert.match(source, /hmr\.runExclusive\(locked\)/u)
    assert.match(source, /await reconcileProfilePatches\(this\.ownerContext\[Context\.root\], patches, "dsh", requiredIds\)/u)
    const transaction = source.indexOf('async commit(beforePatches, expected, rewrite, home)')
    const serialize = source.indexOf('const text = String(document)', transaction)
    const composed = source.indexOf('const effective = flatten(composeEntries([patches]))', serialize)
    const check = source.indexOf('throw overridden(id)', composed)
    const persist = source.indexOf('await writeFileAtomic(path, text,', check)
    const reconcile = source.indexOf('await this.reconcile(patches, [...expected.keys()])', persist)
    const restore = source.indexOf('await writeFileAtomic(path, before,', reconcile)
    const rollback = source.indexOf('await this.reconcile(beforePatches)', restore)
    assert.ok(transaction > commit && serialize > transaction && composed > serialize && check > composed)
    assert.ok(validate >= 0 && check < persist && persist < reconcile)
    assert.ok(reconcile < restore && restore < rollback)
    assert.ok(source.indexOf('throw error;', rollback) > rollback)
    return
  }
  const validate = source.indexOf('fiber.resolveConfig(next)')
  const persist = source.indexOf('await writeFileAtomic(path, String(document)')
  const reconcile = source.indexOf('await reconcileProfilePatches(this.ownerContext[Context.root], patches,', persist)
  const restore = source.indexOf('await writeFileAtomic(path, before,', reconcile)
  const rollback = source.indexOf('await reconcileProfilePatches(this.ownerContext[Context.root], beforePatches,', restore)
  assert.ok(validate >= 0 && validate < persist && persist < reconcile)
  assert.ok(reconcile < restore && restore < rollback)
  assert.match(source, /hmr\.runExclusive\(run\)/u)
})

test('the real Cordis waterfall replaces only root patches before continuing exactly once', async () => {
  const { installDesktopProfileComposition } = await composition()
  const ctx = new Context()
  const original = { path: rootUrl, patches: ['original'], initial: [], enableLogs: false, extra: { retained: true } }
  const entry = { options: { id: 'root', name: 'cordis:include', config: original },
    update: () => { assert.fail('the waterfall must not invoke entry.update') } }
  const order = []
  const source = patchesFor(750)
  const prepared = [{ insert: [{ id: 'prepared', disabled: true }] }]
  installDesktopProfileComposition(ctx, { rootUrl,
    compose: () => { order.push('compose'); return source },
    prepare: patches => { order.push('prepare'); assert.equal(patches, source); return prepared },
  })
  try {
    let continued = 0
    ctx.waterfall('loader/patch-context', entry, () => {
      continued++
      order.push('next')
      assert.equal(entry.options.config.patches, prepared)
    })
    assert.equal(continued, 1)
    assert.deepEqual(order, ['compose', 'prepare', 'next'])
    assert.deepEqual(entry.options, { id: 'root', name: 'cordis:include', config: { ...original, patches: prepared } })
    assert.equal(entry.options.config.extra, original.extra)
    assert.deepEqual(original.patches, ['original'])
  } finally { await ctx.fiber.dispose() }
})

test('non-root names and non-exact paths continue untouched and disposal removes the hook', async () => {
  const { installDesktopProfileComposition } = await composition()
  const ctx = new Context()
  const stop = installDesktopProfileComposition(ctx, { rootUrl,
    compose: () => { assert.fail('non-root entries must not compose') },
    prepare: () => { assert.fail('non-root entries must not prepare') },
  })
  try {
    for (const options of [
      { name: 'cordis:group', config: { path: rootUrl } },
      { name: 'cordis:include', config: { path: `${rootUrl}?other` } },
      { name: 'cordis:include', config: { path: rootUrl.replace('cordis.yml', 'nested.yml') } },
      { name: 'cordis:include' },
    ]) {
      const before = structuredClone(options)
      let continued = 0
      ctx.waterfall('loader/patch-context', { options }, () => { continued++ })
      assert.equal(continued, 1)
      assert.deepEqual(options, before)
    }
    stop()
    const entry = { options: { name: 'cordis:include', config: { path: rootUrl, patches: ['unchanged'] } } }
    let continued = 0
    ctx.waterfall('loader/patch-context', entry, () => { continued++ })
    assert.equal(continued, 1)
    assert.deepEqual(entry.options.config.patches, ['unchanged'])
  } finally { await ctx.fiber.dispose() }
})

for (const stage of ['compose', 'prepare']) {
  test(`${stage} errors fail closed without changing root config or continuing`, async () => {
    const { installDesktopProfileComposition } = await composition()
    const ctx = new Context()
    const original = { path: rootUrl, patches: ['original'], enableLogs: false }
    const entry = { options: { name: 'cordis:include', config: original } }
    const failure = new Error(`${stage} failed`)
    installDesktopProfileComposition(ctx, { rootUrl,
      compose: () => { if (stage === 'compose') throw failure; return [] },
      prepare: () => { throw failure },
    })
    try {
      let continued = 0
      assert.throws(() => ctx.waterfall('loader/patch-context', entry, () => { continued++ }), error => error === failure)
      assert.equal(continued, 0)
      assert.equal(entry.options.config, original)
    } finally { await ctx.fiber.dispose() }
  })
}

for (const stage of ['compose', 'prepare']) {
  for (const invalid of [undefined, {}, Promise.resolve([])]) {
    test(`${stage} must return a synchronous array, not ${invalid === undefined ? 'undefined' : invalid.constructor.name}`, async () => {
      const { installDesktopProfileComposition } = await composition()
      const ctx = new Context()
      const original = { path: rootUrl, patches: [] }
      const entry = { options: { name: 'cordis:include', config: original } }
      installDesktopProfileComposition(ctx, { rootUrl,
        compose: () => stage === 'compose' ? invalid : [],
        prepare: () => invalid,
      })
      try {
        assert.throws(() => ctx.waterfall('loader/patch-context', entry, () => { assert.fail('invalid patches cannot continue') }), TypeError)
        assert.equal(entry.options.config, original)
      } finally { await ctx.fiber.dispose() }
    })
  }
}

test('a real SDK Root Include uses transaction patches at boot and fresh caller inputs on every recomposition', async () => {
  const { installDesktopProfileComposition } = await composition()
  const directory = await mkdtemp(join(tmpdir(), 'dsh-profile-composition-'))
  const configPath = join(directory, 'cordis.yml')
  const url = pathToFileURL(configPath).href
  const parentUrl = pathToFileURL(directory).href + '/'
  await writeFile(configPath, '[]\n')
  const transaction = patchesFor(750)
  let committed = false
  let live = patchesFor(1250)
  let calls = 0
  let ctx
  const compose = () => {
    calls++
    return adaptDesktopClientHmrPatches(committed ? live : transaction, { enabled: true })
  }
  try {
    ctx = await boot('profile-composition-test', configPath, [{ insert: [{ id: 'client-hmr', name: official, disabled: true }] }], host => {
      installDesktopProfileComposition(host, { rootUrl: url, compose,
        prepare: patches => prepareProfilePatches(host, patches, parentUrl, 'profile-composition-test'),
      })
    })
    const current = () => [...ctx.loader.entries()].filter(entry => entry.options.id === 'client-hmr')
    assert.equal(current().length, 1)
    assert.deepEqual(current()[0].options, { id: 'client-hmr', name: desktop, disabled: true, config: { pollIntervalMs: 750 } })
    assert.equal(calls, 1)
    const root = [...ctx.loader.entries()].find(entry => entry.options.name === 'cordis:include' && entry.options.config.path === url)
    const rootConfig = { ...root.options.config }
    committed = true
    for (const pollIntervalMs of [1250, 2000]) {
      live = patchesFor(pollIntervalMs)
      const raw = [{ insert: [{ id: 'client-hmr', name: official, disabled: true }] }]
      await recomposeProfile(ctx, raw, 'profile-composition-test')
      assert.equal(current().length, 1)
      assert.equal(current()[0].options.name, desktop)
      assert.equal(current()[0].options.disabled, true)
      assert.deepEqual(current()[0].options.config, { pollIntervalMs })
      const { patches, ...rest } = root.options.config
      const { patches: previous, ...expected } = rootConfig
      assert.deepEqual(rest, expected)
      assert.equal(composeEntries(patches)[0].name, desktop)
    }
    assert.equal(calls, 3)
    assert.equal(await readFile(configPath, 'utf8'), '[]\n')
  } finally {
    await ctx?.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test('the first real SDK Include retains both compatibility denials and Desktop policy, and reload reads fresh patches', async (t) => {
  const { installDesktopProfileComposition } = await composition()
  const directory = await mkdtemp(join(tmpdir(), 'dsh-profile-boot-preflight-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const name = 'future-version-plugin'
  const rooted = join(directory, 'node_modules', name)
  await mkdir(rooted, { recursive: true })
  await writeFile(join(rooted, 'package.json'), JSON.stringify({ name, version: '1.0.0', engines: { dsh: '>=99' } }))
  const config = join(directory, 'cordis.yml')
  await writeFile(config, '[]\n')
  const rows = [{ insert: [{ id: 'future', name }, { id: 'memory', name: 'dsh-context-memory' }] }]
  let bootReads = 0
  let liveReads = 0
  const ctx = await boot('boot-preflight-test', config, rows, host => {
    host.provide('profileContext', { dir: directory })
    const protect = patches => adaptRuntimeOptionalContextSafety(patches, { onBlocked() {} })
    installDesktopProfileComposition(host, {
      rootUrl: pathToFileURL(config).href,
      acceptPreparedBoot(patches) { bootReads++; return protect(patches) },
      compose() { liveReads++; return rows },
      prepare: patches => protect(prepareProfilePatches(host, patches, pathToFileURL(directory).href + '/')),
    })
  })
  t.after(() => ctx.fiber.dispose())
  const disabled = () => [...ctx.loader.entries()].filter(row => ['future', 'memory'].includes(row.options.id))
    .map(row => [row.options.id, row.options.disabled])
  assert.deepEqual(disabled(), [['future', true], ['memory', true]])
  assert.deepEqual([bootReads, liveReads], [1, 0])
  await recomposeProfile(ctx, rows, 'boot-preflight-test')
  assert.deepEqual(disabled(), [['future', true], ['memory', true]])
  assert.deepEqual([bootReads, liveReads], [1, 1])
})

test('nbfast migration keeps shared YAML settings before plugins that reference them', () => {
  const saved = `- insert:
    - id: before
      name: before-plugin
    - id: personal-fast
      name: '@ningbainb/dsh-fast-ops'
      config: &shared { maxCachedRefs: 19 }
    - id: companion
      name: other-plugin
      config: *shared
- id: personal-fast
  disabled: true
`
  const before = composeEntries(parse(saved))
  const migrated = mergeDesktopPatch(saved)
  const after = composeEntries(parse(migrated))
  const fast = after.filter(row => row.name === '@ningbainb/nbfast')
  assert.equal(fast.length, 1)
  assert.deepEqual(fast[0].config, before.find(row => row.id === 'personal-fast').config)
  assert.equal(fast[0].disabled, true)
  assert.deepEqual(after.find(row => row.id === 'companion'), before.find(row => row.id === 'companion'))
  assert.equal(mergeDesktopPatch(migrated), migrated)
})

test('nbfast migrates aliased package names while preserving scalar values shared with other plugins', () => {
  const legacy = '@ningbainb/dsh-fast-ops'
  for (const definition of ['name', 'config']) {
    const rows = definition === 'name'
      ? `[{id: local, name: &pkg '${legacy}'}, {id: other, name: other-plugin, config: {label: *pkg, original: *pkg}}]`
      : `[{id: other, name: other-plugin, config: {label: &pkg '${legacy}', original: *pkg}}, {id: local, name: *pkg}]`
    const source = `- insert: ${rows}\n- id: local\n  disabled: true\n`
    const merged = mergeDesktopPatch(source)
    const all = composeEntries(parse(merged))
    assert.deepEqual(all.find(row => row.id === 'other').config, { label: legacy, original: legacy })
    assert.equal(all.filter(row => [legacy, '@ningbainb/nbfast'].includes(row.name)).length, 1)
    assert.equal(all.find(row => row.id === 'fast-ops').disabled, true)
    assert.equal(mergeDesktopPatch(merged), merged)
  }
})
