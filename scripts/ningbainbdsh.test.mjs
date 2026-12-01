import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { DESKTOP_PATCH_CONFIG, createDesktopProfileManifest, ensureDesktopProfile } from '../apps/dsh-desktop/src/profile.mjs'

const desktop = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { parse } = desktop('yaml')
const suite = '@ningbainb/ningbainbdsh'
const ids = patch => patch.flatMap(row => row.insert ?? []).map(row => row.id)
const read = path => readFileSync(desktop.resolve(suite + '/' + path), 'utf8')

test('every shipped feature, desktop service and compatibility entry has a localized product label and summary', () => {
  const { members } = JSON.parse(read('catalog.json'))
  for (const { name, displayName, description } of members) {
    for (const locale of ['zh', 'en']) {
      const title = displayName?.[locale]
      const summary = description?.[locale]
      assert.ok(title?.trim() && summary?.trim(), name + ' is missing ' + locale + ' copy')
      assert.doesNotMatch(title, /(?:@\w+\/|^dsh-)/iu, name)
      assert.match(summary, locale === 'zh' ? /\p{Script=Han}/u : /[a-z]{2}/iu, name)
      if (locale === 'en') assert.doesNotMatch(title + summary, /\p{Script=Han}/u, name)
      else if (title !== 'nbfast') assert.match(title, /\p{Script=Han}/u, name)
    }
  }
})

test('the standalone suite composes functional packages once without a skin or an Electron bootstrap', () => {
  const { integrationAuthor, members } = JSON.parse(read('catalog.json'))
  assert.equal(integrationAuthor, 'ningbainb')
  const patch = parse(read('cordis.patch.yml'))
  const mounts = ids(patch)
  assert.equal(new Set(mounts).size, mounts.length)
  assert.deepEqual(patch.flatMap(row => row.insert ?? []).filter(row => row.id === 'windows-mcp-bridge').map(row => row.disabled), [true])
  assert.ok(mounts.includes('ui-task-board') && mounts.includes('ssh') && mounts.includes('memory') && mounts.includes('usage'))
  const features = members.filter(member => member.role === 'feature')
  const dependencies = desktop(suite + '/package.json').dependencies
  assert.deepEqual(Object.keys(dependencies).sort(), features.map(member => member.name).sort())
  assert.ok(members.every(member => member.license && Array.isArray(member.desktopIds)))
  assert.ok(members.every(member => !member.sourceRepository || /^https?:\/\//u.test(member.sourceRepository)))
  assert.match(members.find(member => member.name === '@linxin666/dsh-update').sourceRepository, /^https:\/\/github\.com\//u)
  assert.deepEqual(members.find(member => member.name === '@linxin666/dsh-update').desktopIds, ['web-ui-update'])
  assert.ok(Object.keys(dependencies).every(name => !/skin|particle-theme|desktop-repair|pipe-webserver/u.test(name)))
})

test('Desktop applies the suite at the existing patch layer and removes duplicate top-level registrations', () => {
  const desktopPatch = read('desktop.patch.yml').trim()
  assert.ok(DESKTOP_PATCH_CONFIG.includes(desktopPatch))
  const mounted = ids(parse(DESKTOP_PATCH_CONFIG))
  for (const id of ids(parse(desktopPatch))) assert.equal(mounted.filter(other => other === id).length, 1)
  const existing = { dsh: { profile: { bundles: [suite, '@linxin666/dsh-web-ui-all', '@user/example'], desktopOptionalPlugins: { mine: true } } } }
  const upgraded = createDesktopProfileManifest(existing)
  assert.deepEqual(upgraded, createDesktopProfileManifest(upgraded))
  assert.ok(upgraded.dsh.profile.bundles.includes('@user/example'))
  assert.equal(upgraded.dsh.profile.bundles.includes(suite), false)
  assert.equal(upgraded.dsh.profile.desktopOptionalPlugins.mine, true)
  assert.ok(JSON.parse(read('catalog.json')).members.some(member => member.name === '@ningbainb/dsh-client-ui-mode-switcher' && member.desktopIds.includes('web-ui-mode-switcher')))
})

test('fresh Desktop profiles enable every shipped first-party feature at its own mount', async t => {
  const { loadProfileDirectory, loadOptionalPatches, composeEntries } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-app-boot')).href)
  const home = mkdtempSync(join(tmpdir(), 'dsh-suite-desktop-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  await ensureDesktopProfile({ dshHome: home })
  const profile = loadProfileDirectory('dsh', join(home, 'profiles', 'desktop'), desktop.resolve('@deepseek-ai/dsh/package.json'))
  assert.deepEqual(profile.skippedBundles, [])
  const entries = composeEntries([
    ...profile.layers.flatMap(layer => layer.patches),
    ...profile.patches,
    ...(loadOptionalPatches('dsh', join(home, 'cordis.patch.yml')) ?? []),
  ])
  const { members } = JSON.parse(read('catalog.json'))
  const features = members.filter(member => member.role === 'feature' && member.name.startsWith('@ningbainb/'))
  assert.ok(features.length > 0)
  for (const { name, desktopIds } of features) {
    // The upstream aggregate mounts some packages through a named module wrapper.
    const active = entries.filter(row => desktopIds.includes(row.id) && row.disabled !== true
      && (row.config?.plugin === name || row.name === name))
    assert.equal(active.length, 1, name + ' must have exactly one enabled Desktop entry')
  }
})

test('the SDK loads the suite as a single bundle and honors independent user overrides', async t => {
  const { loadProfileDirectory, composeEntries } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-app-boot')).href)
  const directory = mkdtempSync(join(tmpdir(), 'dsh-suite-profile-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [suite] } } }))
  writeFileSync(join(directory, 'cordis.patch.yml'), '- id: ssh\n  disabled: true\n')
  const profile = loadProfileDirectory('dsh', directory, desktop.resolve('./package.json'))
  assert.deepEqual(profile.skippedBundles, [])
  assert.deepEqual(profile.layers.map(layer => layer.packageName), [suite])
  const entries = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches])
  for (const id of ['ssh', 'windows-mcp-bridge']) assert.equal(entries.find(row => row.id === id)?.disabled, true)
  for (const id of ['memory', 'ui-task-board']) {
    const rows = entries.filter(row => row.id === id)
    assert.equal(rows.length, 1)
    assert.notEqual(rows[0].disabled, true)
  }
})
