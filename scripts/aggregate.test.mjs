import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { collectPatchBlocks, parseManifest } from './aggregate-manifest.mjs'

test('generated aggregate activates its own compatibility plugin before child plugins', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./aggregate.mjs', import.meta.url)), '--check'], { stdio: 'pipe' })
  const patch = readFileSync(new URL('../packages/dsh-web-ui-all/cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /# from self\r?\n- insert:\r?\n    - id: ui-web-ui-compat\r?\n      name: '@linxin666\/dsh-web-ui-all'/u)
  assert.equal((patch.match(/id: ui-web-ui-compat/gu) ?? []).length, 1)
  assert.ok(patch.indexOf('id: ui-web-ui-compat') < patch.indexOf('id: ui-web-ui-settings'))
})

test('real nested skin and remote startup entries retain their source directory and Cordis role', () => {
  const directory = fileURLToPath(new URL('../packages/dsh-web-ui-all', import.meta.url))
  const manifest = parseManifest(join(directory, 'aggregate.yml'))
  const errors = []
  const blocks = collectPatchBlocks(directory, manifest, errors)
  assert.deepEqual(errors, [])
  assert.equal(manifest.self, 'ui-web-ui-compat')
  const skin = blocks.find(block => block.directory === join(directory, '..', 'skins', 'skin-center'))
  assert.deepEqual(skin.via, ['../dsh-skins'])
  assert.equal(skin.entry, '../skins/skin-center')
  assert.ok(skin.rows.some(row => row.operation === 'insert' && row.id === 'ui-skin-center'))
  const remote = blocks.find(block => block.entry === '../dsh-remote-web-ui')
  assert.deepEqual(remote.rows.find(row => row.id === 'web-startup'),
    { operation: 'override', id: 'web-startup', name: '@linxin666/dsh-remote-web-ui/startup' })
})
