import assert from 'node:assert/strict'
import test from 'node:test'
import { adaptDesktopRemoteWebPatches, composeEntries } from '../src/runtime-remote-web-patches.mjs'
import { createDesktopConfigurationGuard } from '../src/runtime-config-identity.mjs'

const id = 'web-ui-remote-web-ui'
const wrapper = '@linxin666/dsh-web-all/remote-web-ui'
const family = '@ningbainb/dsh-remote-web-ui'
const base = { insert: [{ id, name: wrapper, config: { plugin: family } }, { id: 'updates', name: 'updater' }] }
test('Desktop mounts one complete Remote Web plugin on its original row and respects named config guards', () => {
  const patches = [base, { id, name: wrapper, config: { plugin: family, embeddedUpdateRoutes: false } }]
  const composed = composeEntries(adaptDesktopRemoteWebPatches(patches, 'desktop'))
  assert.equal(composed.length, 2)
  assert.equal(composed[1].name, 'updater')
  assert.deepEqual(composed[0], { id, name: family, config: { plugin: family, embeddedUpdateRoutes: false } })
  assert.equal(base.insert[0].name, wrapper)
  const disabled = composeEntries(adaptDesktopRemoteWebPatches([...patches, { id, disabled: true }], 'desktop'))
  assert.equal(disabled[0].disabled, true)
  const oldSettings = composeEntries(adaptDesktopRemoteWebPatches([...patches, { id, name: wrapper, config: { plugin: family, enabled: false } }], 'desktop'))
  assert.equal(oldSettings[0].name, family)
  assert.equal(oldSettings[0].config.enabled, false)
  const guard = createDesktopConfigurationGuard()
  guard.record(patches, adaptDesktopRemoteWebPatches(patches, 'desktop'))
  assert.equal(guard.nameFor({ options: { id, name: family } }), wrapper, 'settings writes continue to identify the original profile row')
})
test('standalone profiles, user replacement plugins and existing direct mounts retain their composition', () => {
  const custom = [base, { id, config: { plugin: '@user/alternative' } }]
  assert.equal(adaptDesktopRemoteWebPatches(custom, 'desktop'), custom)
  const direct = [base, { insert: [{ id: 'custom-remote', name: family }] }]
  assert.equal(adaptDesktopRemoteWebPatches(direct, 'desktop'), direct)
  const web = [base]
  assert.equal(adaptDesktopRemoteWebPatches(web, 'web'), web)
})
