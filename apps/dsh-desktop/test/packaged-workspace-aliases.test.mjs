import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rename, rm, stat, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { verifyInstallerReuseInputs } from '../scripts/installer-reuse-verification.mjs'
import beforePack, { materializeWorkspaceAliases } from '../scripts/packaged-workspace-aliases.mjs'
import { desktopPackageAliases } from '../src/desktop-package-identity.mjs'
import { verifyPackagedWorkspaceAliases } from '../scripts/verify-packaged-workspace-aliases.mjs'

const resolver = new URL('../src/packaged-workspace-resolution.mjs', import.meta.url)
const legacy = '@linxin666/dsh-example'
const canonical = '@ningbainb/dsh-example'

test('electron-builder archives all workspace implementations and aliases even when its pnpm collector omits link entries', async t => {
  const app = createRequire(import.meta.url)
  const appDir = dirname(app.resolve('../package.json'))
  const builder = createRequire(app.resolve('electron-builder/package.json'))
  const { getNodeModuleFileMatcher, getFileMatchers, getMainFileMatchers } = builder('app-builder-lib/out/fileMatcher')
  const { computeFileSets } = builder('app-builder-lib/out/util/appFileCopier')
  const { AsarPackager } = builder('app-builder-lib/out/asar/asarUtil')
  const { getConfig } = builder('app-builder-lib/out/util/config/config')
  // beforePack sees normalized FileSets, unlike the strings in the YAML.
  const config = await getConfig(appDir, join(appDir, 'electron-builder.yml'), null)
  const packager = { config, info: {
    appDir, projectDir: appDir, buildResourcesDir: 'build', config, debugLogger: { isEnabled: false }, getWorkspaceRoot: () => appDir,
  } }
  await beforePack({ packager })
  const stage = config.files.at(-1)
  const expand = value => value
  const collector = getNodeModuleFileMatcher(appDir, appDir, expand, {}, { config, debugLogger: { isEnabled: false } }).createFilter()
  const unpack = getFileMatchers(config, 'asarUnpack', appDir, {
    customBuildOptions: {}, macroExpander: expand, defaultSrc: appDir, globalOutDir: join(appDir, 'dist'),
  })[0].createFilter()
  for (const [old, current] of Object.entries(desktopPackageAliases)) {
    const m = JSON.parse(await readFile(join(stage.from, old, 'package.json'), 'utf8'))
    for (const [entry, branch] of Object.entries(m.exports)) {
      if (entry.includes('*')) continue
      const target = typeof branch === 'string' ? branch : branch.default
      const generated = join(stage.from, old, target)
      const info = await stat(generated)
      assert.equal(unpack(generated, info), true, generated)
      const original = join(appDir, 'node_modules', current, target)
      assert.deepEqual(await readFile(join(stage.from, current, target)), await readFile(original))
      info.moduleFullFilePath = join('node_modules', old, target)
      assert.equal(collector(original, info), false, old + target)
      info.moduleFullFilePath = join('node_modules', current, target)
      assert.equal(collector(original, info), true, current + target)
      if (entry === './client' || entry === './package.json') assert.deepEqual(await readFile(generated), await readFile(original))
      else assert.match(await readFile(generated, 'utf8'), /^(export \* from|module\.exports = require\()/, old + target)
    }
  }
  const resources = await mkdtemp(join(await realpath(tmpdir()), 'dsh-workspace-archive-'))
  t.after(() => rm(resources, { recursive: true, force: true }))
  const destination = join(resources, 'app')
  const matchers = getMainFileMatchers(appDir, destination, expand, {}, packager, join(appDir, 'dist'), false)
  // Deliberately omit pnpm's node-module sets. Production has seen 13 of 18
  // canonical workspace links omitted by the collector after hoisting aliases.
  const sets = await computeFileSets(matchers, null, packager, false)
  await new AsarPackager(packager, { resourcePath: resources, defaultDestination: destination,
    options: { smartUnpack: false }, unpackPattern: unpack }).pack(sets)
  const archived = builder('@electron/asar')
  const archive = join(resources, 'app.asar')
  const rootFiles = archived.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''))
    .filter(name => !name.startsWith('node_modules/') && !archived.statFile(archive, join(...name.split('/'))).files)
  for (const required of ['package.json', 'src/main.mjs', 'runtime-support/browser-component.json']) assert.ok(rootFiles.includes(required), required)
  const unexpected = rootFiles.filter(name => name !== 'package.json' && !name.startsWith('src/') && !name.startsWith('runtime-support/'))
  assert.deepEqual(unexpected.slice(0, 5), [], 'App-root test files, build scripts and preview images must stay outside the archive')
  for (const current of Object.values(desktopPackageAliases)) {
    const root = join(stage.from, current)
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const target = relative(root, join(entry.parentPath, entry.name))
      assert.deepEqual(archived.extractFile(archive, join('node_modules', current, target)),
        await readFile(join(appDir, 'node_modules', current, target)), current + '/' + target)
    }
  }
  for (const [name, file] of [
    ['dsh-client-ui-task-board', 'scripts/dsh-task-board.js'], ['dsh-client-ui-web-ui-settings', 'community.json'],
    ['dsh-release-plugin-adapter', 'compat/prompt-pilot/README.md'], ['dsh-web-ui-all', 'aggregate.yml'],
  ]) {
    for (const scope of ['@ningbainb', '@linxin666']) assert.equal(archived.statFile(archive, join('node_modules', scope, name, file)).unpacked, true)
  }
  assert.ok(await verifyPackagedWorkspaceAliases(resources) > Object.keys(desktopPackageAliases).length)

  await t.test('installer reuse audits canonical bytes and rejects changed forwarders or unknown aliases', async () => {
    const legacyName = '@linxin666/dsh-client-ui-aionui-panel'
    const canonicalName = '@ningbainb/dsh-client-ui-aionui-panel'
    const unknownName = '@linxin666/dsh-unregistered'
    const app = join(resources, 'reuse-source')
    const modules = join(app, 'node_modules')
    const unpacked = join(resources, 'app.asar.unpacked')
    const expectedRoot = await realpath(join(appDir, 'node_modules', canonicalName))
    await cp(join(unpacked, 'src'), join(app, 'src'), { recursive: true })
    for (const name of [legacyName, canonicalName, unknownName]) {
      await mkdir(dirname(join(modules, name)), { recursive: true })
      await symlink(expectedRoot, join(modules, name), 'junction')
    }
    const appManifest = join(app, 'package.json')
    const declareAlias = name => writeFile(appManifest, JSON.stringify({
      dependencies: { [canonicalName]: 'workspace:*', [name]: `workspace:${canonicalName}@*` },
    }))
    const verifyReuse = () => verifyInstallerReuseInputs(app, resources)
    await declareAlias(legacyName)
    assert.equal((await verifyReuse()).checkedPackages, 2)

    const canonicalEntry = join(unpacked, 'node_modules', canonicalName, 'lib/index.js')
    const canonicalBytes = await readFile(canonicalEntry)
    const replaceEntry = async (file, bytes) => {
      await writeFile(file + '.test', bytes)
      await rename(file + '.test', file)
    }
    await replaceEntry(canonicalEntry, 'export const changed = true')
    await assert.rejects(verifyReuse(), /Current runtime source integrity mismatch/u)
    await replaceEntry(canonicalEntry, canonicalBytes)

    const unknownPackage = join(unpacked, 'node_modules', unknownName)
    await mkdir(unknownPackage)
    await cp(join(unpacked, 'node_modules', legacyName, 'package.json'), join(unknownPackage, 'package.json'))
    await declareAlias(unknownName)
    await assert.rejects(verifyReuse(), /Workspace package source identity mismatch/u)
    await declareAlias(legacyName)

    const forwarder = join(unpacked, 'node_modules', legacyName, 'lib/index.js')
    const changed = await readFile(forwarder)
    changed[changed.length - 1] ^= 1
    await replaceEntry(forwarder, changed)
    await assert.rejects(verifyReuse(), /Alias checksum/u)
  })
})

test('workspace aliases survive relocation, share Host state and keep raw resources and external profiles independent', async t => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'dsh-moved-alias-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const image = join(temp, 'stage', 'app.asar.unpacked')
  const modules = join(image, 'node_modules')
  const pkg = join(modules, canonical)
  const manifest = { name: canonical, type: 'module', exports: {
    '.': './lib/index.js', './cjs': './lib/legacy.cjs', './client': './lib/client.js', './presets/*': './presets/*',
    './invariant': './lib/invariant.js', './package.json': './package.json',
  }, dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } } }
  async function put(file, contents) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  await put(join(pkg, 'package.json'), JSON.stringify(manifest))
  await put(join(pkg, 'lib/index.js'), 'export const state = {}; export default state')
  await put(join(pkg, 'lib/invariant.js'), 'export const invariant = {};')
  await put(join(pkg, 'lib/legacy.cjs'), 'module.exports = { shared: {} }')
  await put(join(pkg, 'lib/client.js'), 'window.__ModuleLoader__.load({id:"fixture",factory:()=>({})})')
  await put(join(pkg, 'cordis.patch.yml'), '- { id: sample, name: "' + canonical + '" }')
  await put(join(pkg, 'presets/compact.yml'), 'compact: true')
  await put(join(image, 'package.json'), JSON.stringify({ dependencies: { [legacy]: 'workspace:' + canonical + '@*', [canonical]: 'workspace:*' } }))
  await put(join(image, 'external/node_modules', legacy, 'package.json'), JSON.stringify({ name: legacy, main: 'index.cjs' }))
  await put(join(image, 'external/node_modules', legacy, 'index.cjs'), 'module.exports = { external: true }')
  // electron-builder can either omit an alias or emit an independent material copy.
  await put(join(modules, legacy, 'package.json'), JSON.stringify(manifest))
  await put(join(modules, legacy, 'lib/index.js'), 'throw Error("second Host instance")')
  await materializeWorkspaceAliases(modules, { [legacy]: canonical })
  await materializeWorkspaceAliases(modules, { [legacy]: canonical })
  const moved = join(temp, 'moved folder')
  await rename(dirname(image), moved)
  const root = join(moved, 'app.asar.unpacked')
  const probe = join(root, 'verify.mjs')
  await put(probe, `
    import assert from 'node:assert/strict'
    import { createRequire } from 'node:module'
    import { join } from 'node:path'
    import { readFileSync } from 'node:fs'
    import { pathToFileURL } from 'node:url'
    import { installPackagedWorkspaceResolution } from ${JSON.stringify(resolver.href)}
    const req = createRequire(import.meta.url)
    const old = ${JSON.stringify(legacy)}, current = ${JSON.stringify(canonical)}
    const resources = ['lib/client.js','cordis.patch.yml','presets/compact.yml','package.json']
    for (const file of resources) assert.deepEqual(readFileSync(join('node_modules',old,file)), readFileSync(join('node_modules',current,file)))
    assert.equal(req(old+'/cjs'), req(current+'/cjs'))
    assert.equal((await import(old)).default, (await import(current)).state)
    assert.deepEqual(Object.keys(await import(old+'/invariant')), ['invariant'])
    const hooks = installPackagedWorkspaceResolution(join(process.cwd(),'node_modules'), { [old]: current })
    try {
      for (const suffix of ['', '/invariant', '/cjs', '/package.json', '/client', '/presets/compact.yml']) {
        assert.equal(req.resolve(old+suffix), req.resolve(current+suffix))
        assert.equal(import.meta.resolve(old+suffix), import.meta.resolve(current+suffix))
      }
      assert.equal(await import(old), await import(current))
      assert.equal(await import(old+'/invariant'), await import(current+'/invariant'))
      assert.equal(await import(pathToFileURL(join(process.cwd(),'node_modules',old,'lib/index.js'))), await import(current))
      const external = createRequire(join(process.cwd(),'external/profile.cjs'))
      assert.equal(external(old).external, true)
      assert.throws(() => req.resolve(old+'/private'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
    } finally { hooks.deregister() }
  `)
  execFileSync(process.execPath, [probe], { cwd: root, stdio: 'pipe' })
  const wrapper = await readFile(join(root, 'node_modules', legacy, 'lib/index.js'), 'utf8')
  assert.ok(!wrapper.includes('second Host instance') && !wrapper.includes(temp))
})
