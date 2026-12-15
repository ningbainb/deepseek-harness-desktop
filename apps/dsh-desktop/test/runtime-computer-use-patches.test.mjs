import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { boot, composeEntries, loadOverlayPatches, loadProfileDirectory, prepareProfilePatches, recomposeProfile } from '@deepseek-ai/dsh-app-boot'
import { parse } from 'yaml'

import { ensureDesktopProfile, renderControlCenterPatch } from '../src/profile.mjs'
import { installDesktopProfileComposition } from '../src/runtime-profile-composition.mjs'
import { adaptComputerUseEntries, installComputerUseHandoff } from '../src/runtime-computer-use-patches.mjs'

const require = createRequire(import.meta.url)
const retired = '@deepseek-ai/dsh-cua-bundle'
const anchor = require.resolve('@deepseek-ai/dsh/package.json')
const web = loadOverlayPatches('test', require.resolve('@deepseek-ai/dsh-web-app/cua.patch.yml'))
const desktop = (enabled, provider = 'cua-native') => parse(renderControlCenterPatch({
  computer: { enabled, provider, command: 'fixture' },
}))
const row = (entries, id) => entries.find(entry => entry.id === id)
const registry = entries => row(row(entries, 'cua-runtime').config, 'cua-provider-registry')
const nativeSupported = ['win32', 'darwin'].includes(process.platform)

test('the new web bundle and Desktop share one registry without enabling either provider by default', () => {
  const source = composeEntries([web, desktop(false)])
  const previous = structuredClone(source)
  const result = adaptComputerUseEntries(source)
  assert.deepEqual(source, previous)
  assert.equal(registry(result).disabled, true)
  assert.equal(row(result, 'desktop-computer-use').disabled, undefined)
  assert.equal(row(result, 'desktop-computer-provider').disabled, true)
  assert.equal(row(result, 'ui-cua').config?.enabled, undefined)
  assert.deepEqual(row(result, 'cua-runtime').config.filter(child => child.id !== 'cua-provider-registry'),
    row(source, 'cua-runtime').config.filter(child => child.id !== 'cua-provider-registry'))
  const old = composeEntries(desktop(true))
  assert.equal(adaptComputerUseEntries(old), old)
  const officialOnly = composeEntries(web)
  assert.equal(adaptComputerUseEntries(officialOnly), officialOnly)
})

for (const provider of ['cua-native', 'cua-mcp']) {
  test('official preference takes precedence and live changes retain Desktop selection ' + provider, () => {
    const common = [web, desktop(true, provider)]
    const messages = []
    for (const enabled of [false, true, false]) {
      const source = composeEntries([...common, [{ id: 'ui-cua', config: { enabled, blockSystemInput: true } }]])
      const result = adaptComputerUseEntries(source, message => messages.push(message))
      const driver = row(result, 'desktop-computer-provider')
      assert.equal(driver.disabled, nativeSupported && enabled)
      assert.equal(driver.name, row(source, 'desktop-computer-provider').name)
      assert.deepEqual(driver.config, row(source, 'desktop-computer-provider').config)
      assert.equal(row(source, 'desktop-computer-provider').disabled, false)
      assert.deepEqual(row(result, 'ui-cua').config, { enabled, blockSystemInput: true })
      assert.equal(registry(result).disabled, true)
    }
    assert.equal(messages.length, nativeSupported ? 1 : 0)
    for (const id of ['cua-runtime', 'ui-cua']) {
      const source = composeEntries([...common, [{ id: 'ui-cua', config: { enabled: true } }, { id, disabled: true }]])
      assert.equal(row(adaptComputerUseEntries(source), 'desktop-computer-provider').disabled, false)
    }
  })
}

for (const [selected, preference, expected] of [
  [false, undefined, undefined],
  [true, undefined, true],
  [true, false, false],
  [true, true, true],
]) {
  test('official SDK migrates missing RC1 CUA link, selected=' + selected + ', preference=' + preference, async t => {
    const home = await mkdtemp(join(tmpdir(), 'desktop-cua-upgrade-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const dir = join(home, 'profiles', 'desktop')
    await mkdir(dir, { recursive: true })
    const oldPath = join(home, 'removed', 'resources', 'app.asar.unpacked', 'node_modules', retired)
    const manifest = {
      name: 'dsh-profile-desktop',
      dependencies: { [retired]: 'link:' + oldPath.replaceAll('\\', '/') },
      dsh: { profile: { bundles: selected ? [retired] : [] } },
    }
    await writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
    const preferences = preference === undefined ? '[]' : '- id: ui-cua\n  config:\n    enabled: ' + preference + '\n    blockSystemInput: true\n'
    await writeFile(join(dir, 'cordis.patch.yml'), preferences)
    const options = { dshHome: home, packageRoots: new Map() }
    const prepared = await ensureDesktopProfile(options)
    assert.equal(Object.hasOwn(prepared.manifest.dependencies, retired), false)
    assert.equal(prepared.manifest.dsh.profile.bundles.includes(retired), selected)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await ensureDesktopProfile(options)
      const profile = loadProfileDirectory('test', dir, anchor)
      const entries = composeEntries([web, profile.patches])
      const ui = row(entries, 'ui-cua')
      assert.equal(ui.config?.enabled, expected)
      if (preference !== undefined) assert.equal(ui.config.blockSystemInput, true)
      const saved = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
      assert.equal(saved.dsh.profile.bundles.includes(retired), false)
      assert.equal(Object.hasOwn(saved.dependencies, retired), false)
    }
  })
}

test('real RC2 group releases the previous computer driver before repeated live handoffs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-cua-handoff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const scope = join(dir, 'node_modules', '@deepseek-ai')
  const webRequire = createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
  await mkdir(scope, { recursive: true })
  for (const name of ['dsh-cua', 'dsh-computer-use']) {
    await symlink(dirname(webRequire.resolve('@deepseek-ai/' + name + '/package.json')), join(scope, name),
      process.platform === 'win32' ? 'junction' : 'dir')
  }
  const root = join(dir, 'cordis.yml')
  const rootUrl = pathToFileURL(root).href
  await writeFile(root, '[]\n')
  const platform = process.platform === 'darwin' ? 'macos' : 'windows'
  // Exercise the real SDK preference, group and exclusive registration.
  // Stub only the drivers, retaining their asynchronous shutdown contract.
  for (const [name, label] of [
    ['dsh-cua-' + platform, 'native'],
    ['dsh-experimental-computer-use-cua-driver-native', 'desktop'],
  ]) {
    const folder = join(scope, name)
    await mkdir(folder)
    await writeFile(join(folder, 'package.json'), JSON.stringify({
      name: '@deepseek-ai/' + name, type: 'module', version: '1.0.0', main: 'index.js',
    }))
    await writeFile(join(folder, 'index.js'), [
      "export const inject = ['computerUse']",
      'export function apply(ctx) {',
      '  ctx.effect(function* () {',
      "    yield ctx.computerUse.register('" + label + "')",
      '    yield async () => new Promise(resolve => setTimeout(resolve, 35))',
      '  })',
      '}',
    ].join('\n'))
  }
  function make(enabled) {
    const entries = composeEntries([web, desktop(true), [{ id: 'ui-cua', config: { enabled } }]])
    const group = row(entries, 'cua-runtime')
    group.config = group.config.filter(child => ['cua-provider-registry', 'cua-' + platform].includes(child.id))
    return [{ insert: entries.filter(entry => !entry.id.startsWith('desktop-browser')) }]
  }
  const adapt = patches => patches.map(patch => ({ insert: adaptComputerUseEntries(patch.insert, () => {}) }))
  let current = make(false)
  const ctx = await boot('test', root, current, host => {
    host.provide('profileContext', { dir })
    installDesktopProfileComposition(host, {
      rootUrl,
      compose: () => current,
      acceptPreparedBoot: adapt,
      prepare: patches => adapt(prepareProfilePatches(host, patches, pathToFileURL(dir).href + '/')),
    })
    installComputerUseHandoff(host, rootUrl)
  })
  t.after(() => ctx.fiber.dispose())
  assert.equal(ctx.get('computerUse')?.providerName, 'desktop')
  for (const enabled of [true, false, true, false]) {
    current = make(enabled)
    const previous = structuredClone(current)
    const result = await recomposeProfile(ctx, current, 'test')
    assert.deepEqual(result.warnings, [])
    assert.equal(ctx.get('computerUse')?.providerName, enabled && nativeSupported ? 'native' : 'desktop')
    assert.deepEqual(current, previous)
    assert.equal(await readFile(root, 'utf8'), '[]\n')
  }
})
