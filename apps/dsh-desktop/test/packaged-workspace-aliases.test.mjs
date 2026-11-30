import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { materializeWorkspaceAliases } from '../scripts/packaged-workspace-aliases.mjs'

const resolver = new URL('../src/packaged-workspace-resolution.mjs', import.meta.url)
const legacy = '@linxin666/dsh-example'
const canonical = '@ningbainb/dsh-example'

test('workspace aliases survive relocation, share Host state and keep raw resources and external profiles independent', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-moved-alias-'))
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
