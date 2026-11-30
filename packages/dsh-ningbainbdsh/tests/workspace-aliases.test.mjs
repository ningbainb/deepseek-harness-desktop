import assert from 'node:assert/strict'
import { readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const desktop = createRequire(new URL('../../../apps/dsh-desktop/package.json', import.meta.url))
const aliases = desktop('@ningbainb/ningbainbdsh/workspace-aliases.json')
const desktopDeps = desktop('./package.json').dependencies
const externalDesktopPins = new Set(['@linxin666/dsh-pet', '@linxin666/dsh-liangshen'])

test('every workspace alias names a real package and only one workspace owns its canonical name', () => {
  const packages = new URL('../../', import.meta.url)
  const workspaceNames = []
  for (const folder of readdirSync(packages, { withFileTypes: true })) {
    if (!folder.isDirectory() || folder.name === 'skins') continue
    const load = createRequire(new URL(folder.name + '/package.json', packages))
    workspaceNames.push(load('./package.json').name)
  }
  for (const [legacy, canonical] of Object.entries(aliases)) {
    assert.deepEqual(workspaceNames.filter(name => name === canonical), [canonical], legacy)
    assert.equal(workspaceNames.includes(legacy), false, legacy)
  }
  assert.equal(new Set(Object.values(aliases)).size, Object.keys(aliases).length)
})

test('the installed desktop resolves both names and their public exports to the same files', () => {
  for (const [legacy, canonical] of Object.entries(aliases)) {
    if (externalDesktopPins.has(legacy)) continue
    assert.equal(desktopDeps[legacy], 'workspace:' + canonical + '@*', legacy)
    assert.equal(desktopDeps[canonical], 'workspace:*', canonical)
    const manifest = desktop(canonical + '/package.json')
    assert.equal(manifest.name, canonical)
    const exports = Object.keys(manifest.exports ?? { '.': manifest.main })
    for (const entry of new Set(['./package.json', ...exports.filter(entry => !entry.includes('*'))])) {
      const suffix = entry.slice(1)
      assert.equal(realpathSync(desktop.resolve(legacy + suffix)), realpathSync(desktop.resolve(canonical + suffix)), legacy + suffix)
    }
  }
})

test('the desktop and upstream aggregate keep their pinned external packages and old imports', () => {
  const upstream = createRequire(desktop.resolve('@linxin666/dsh-web-all/package.json'))
  for (const legacy of externalDesktopPins) {
    const installed = desktop(legacy + '/package.json')
    assert.equal(installed.name, legacy)
    assert.equal(installed.version, desktopDeps[legacy])
    assert.equal(upstream(legacy + '/package.json').name, legacy)
  }
  for (const legacy of Object.keys(upstream('./package.json').dependencies)) {
    if (!Object.hasOwn(aliases, legacy) || externalDesktopPins.has(legacy)) continue
    assert.equal(upstream(legacy + '/package.json').name, aliases[legacy], legacy)
  }
})
