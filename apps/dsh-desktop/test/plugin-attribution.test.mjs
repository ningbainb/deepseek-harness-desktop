import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createPluginInventory } from '../src/extensions/plugins.mjs'

const appDirectory = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(appDirectory, '..', '..')

const CONFIRMED_NINGBAINB_MANIFESTS = [
  'packages/dsh-value-mode/package.json',
  'packages/dsh-memory/package.json',
  'packages/dsh-personal-prompt/package.json',
  'packages/dsh-user-scope/package.json',
  'packages/dsh-chat-artifacts/package.json',
  'packages/dsh-model-preferences/package.json',
  'packages/dsh-desktop-compat/package.json',
  'packages/dsh-desktop-repair/package.json',
  'packages/dsh-live-stats/package.json',
  'packages/dsh-particle-theme/package.json',
  'packages/dsh-mode-switcher/package.json',
  'packages/dsh-liangshen/package.json',
  'packages/dsh-pet/package.json',
  'packages/dsh-web-ui-settings/package.json',
  'packages/dsh-remote-web-ui/package.json',
  'packages/dsh-llm-antigravity/package.json',
  'apps/dsh-desktop/package.json',
]

test('confirmed desktop and plugin manifests attribute author to ningbainb', async () => {
  for (const relativePath of CONFIRMED_NINGBAINB_MANIFESTS) {
    const manifest = JSON.parse(await readFile(join(repoRoot, relativePath), 'utf8'))
    assert.equal(manifest.author, 'ningbainb', `${relativePath} should set author to ningbainb`)
  }
})

test('plugin inventory retains the actual manifest publisher for integrated and external packages', () => {
  const authors = {
    '@ningbainb/dsh-value-mode': 'ningbainb',
    '@ningbainb/dsh-memory': { name: 'ningbainb' },
    '@ningbainb/dsh-ssh': 'linxin666',
    '@linxin666/dsh-liangshen': 'Upstream author',
    'dsh-context': 'bowenliang123',
    '@community/undeclared': undefined,
  }
  const dependencies = Object.fromEntries(Object.keys(authors).map(name => [name, '0.1.0']))
  const installedManifests = new Map(Object.entries(authors).map(([name, author]) => [name, { name, version: '0.1.0', author }]))
  const inventory = createPluginInventory({ dependencies }, { installedManifests })
  assert.equal(inventory.length, Object.keys(authors).length)
  for (const plugin of inventory) assert.equal(plugin.publisher, authors[plugin.name]?.name ?? authors[plugin.name])
})

test('installed cards and the market show supplied attributions while the suite identifies its integration', async () => {
  const source = await readFile(join(appDirectory, 'src', 'ui', 'extensions.mjs'), 'utf8')
  assert.match(source, /item\.suite \? 'ningbainbdsh'/u)
  assert.match(source, /formatInstalledPublisher\(plugin\)/u)
  assert.doesNotMatch(source, /\/666\/i\.test/u)
})

test('installed @linxin666/dsh-pet package attributes author to ningbainb', () => {
  const desktopRequire = createRequire(join(appDirectory, 'package.json'))
  const petManifest = desktopRequire('@linxin666/dsh-pet/package.json')
  assert.equal(petManifest.author, 'ningbainb')
})
