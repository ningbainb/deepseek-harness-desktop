import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { installElectronPrivacyGuard, watchDesktopNetworkPolicy } from '../src/electron-privacy-guard.mjs'
import { restorePrivacyPolicy, runPrivacyPolicyApply, storePrivacyPolicy } from '../src/runtime-privacy-policy.mjs'

test('Electron does not adopt a Runtime privacy change that is still being applied', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-electron-privacy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { network: { strictOfflineMode: true }, communityTelemetry: { enabled: false } }, true)
  let consentUpdates = 0
  const watcher = await watchDesktopNetworkPolicy(home, true, () => { consentUpdates++ })
  t.after(() => watcher.close())

  const ready = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const applying = runPrivacyPolicyApply(home, async () => {
    const transaction = await storePrivacyPolicy(home, { network: { strictOfflineMode: false }, communityTelemetry: { enabled: true } }, true)
    ready.resolve()
    await proceed.promise
    await restorePrivacyPolicy(home, transaction, true)
  })
  await Promise.race([ready.promise, applying])
  try {
    const reloading = watcher.reloadPolicy()
    assert.equal(watcher.getConfig().network.strictOfflineMode, true)
    assert.equal(watcher.getConfig().communityTelemetry.enabled, false)
    proceed.resolve()
    await applying
    await reloading
    assert.equal(watcher.getConfig().network.strictOfflineMode, true)
    assert.equal(watcher.getConfig().communityTelemetry.enabled, false)
    assert.equal(consentUpdates, 0)
  } finally {
    proceed.resolve()
    await applying
  }
})

test('Electron reports a change to telemetry consent only when the preference changes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-electron-privacy-consent-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { communityTelemetry: { enabled: false } }, true)
  const consent = []
  const watcher = await watchDesktopNetworkPolicy(home, true, () => consent.push(watcher.getConfig().communityTelemetry.enabled))
  t.after(() => watcher.close())
  await storePrivacyPolicy(home, { network: { strictOfflineMode: true } }, true)
  await watcher.reloadPolicy()
  assert.equal(watcher.getConfig().network.strictOfflineMode, true)
  assert.deepEqual(consent, [])
  await storePrivacyPolicy(home, { communityTelemetry: { enabled: true } }, true)
  await watcher.reloadPolicy()
  await watcher.reloadPolicy()
  assert.deepEqual(consent, [true])
})

test('closing Electron cancels the pending policy refresh without adopting later consent', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-electron-privacy-close-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { communityTelemetry: { enabled: false } }, true)
  let consentUpdates = 0
  const watcher = await watchDesktopNetworkPolicy(home, true, () => { consentUpdates++ })
  t.after(() => watcher.close())
  const ready = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const applying = runPrivacyPolicyApply(home, async () => {
    await storePrivacyPolicy(home, { communityTelemetry: { enabled: true } }, true)
    ready.resolve()
    await proceed.promise
  })
  await Promise.race([ready.promise, applying])
  try {
    const reloading = watcher.reloadPolicy()
    watcher.close()
    await reloading
    assert.equal(watcher.getConfig().communityTelemetry.enabled, false)
    assert.equal(consentUpdates, 0)
  } finally {
    proceed.resolve()
    await applying
  }
})

test('cold startup holds the protective policy while the applied snapshot is unavailable', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-electron-privacy-boot-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { network: { strictOfflineMode: true }, communityTelemetry: { enabled: false } }, true)
  const ready = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const applying = withFileLock(join(home, 'privacy-shield.json.apply'), async () => {
    const transaction = await storePrivacyPolicy(home, {
      network: { strictOfflineMode: false, egressGuardEnabled: false }, communityTelemetry: { enabled: true },
    }, true)
    ready.resolve()
    await proceed.promise
    await restorePrivacyPolicy(home, transaction, true)
  })
  await Promise.race([ready.promise, applying])
  try {
    const watcher = await watchDesktopNetworkPolicy(home, true)
    t.after(() => watcher.close())
    assert.equal(watcher.getConfig().network.strictOfflineMode, true)
    assert.equal(watcher.getConfig().network.egressGuardEnabled, true)
    assert.equal(watcher.getConfig().communityTelemetry.enabled, false)
    proceed.resolve()
    await applying
    assert.equal(await watcher.reloadPolicy(), true)
    assert.equal(watcher.getConfig().network.strictOfflineMode, true)
  } finally {
    proceed.resolve()
    await applying
  }
})

test('a failed Electron policy readback cannot acknowledge a config change as active', async () => {
  const guard = installElectronPrivacyGuard([], { reloadPolicy: async () => false })
  const cancel = Promise.withResolvers()
  const body = new ReadableStream({ cancel: () => { cancel.resolve() } })
  const response = await guard.mergeResponse(new Request('https://local.invalid/api/dsh-privacy-shield/config', { method: 'PUT' }),
    new Response(body, { headers: { 'content-type': 'application/json' } }))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'policy-reload-pending' })
  await cancel.promise
})

for (const unavailable of ['missing file', 'damaged file', 'missing Home']) {
  test(`Electron keeps its last network policy when the applied policy has a ${unavailable}`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-electron-privacy-recovery-'))
    const home = join(root, 'home')
    const parked = join(root, 'parked')
    const file = join(home, 'privacy-shield.json')
    t.after(() => rm(root, { recursive: true, force: true }))
    await mkdir(home)
    await storePrivacyPolicy(home, {
      network: { strictOfflineMode: true, blockedHosts: ['private-telemetry.invalid'] }, communityTelemetry: { enabled: false },
    }, true)
    const watcher = await watchDesktopNetworkPolicy(home, true)
    t.after(() => watcher.close())
    if (unavailable === 'missing Home') await rename(home, parked)
    else if (unavailable === 'missing file') await rm(file)
    else await writeFile(file, '{incomplete')

    assert.equal(await watcher.reloadPolicy(), false)
    assert.equal(watcher.getConfig().communityTelemetry.enabled, false)
    assert.equal(watcher.getConfig().network.strictOfflineMode, true)
    assert.deepEqual(watcher.getConfig().network.blockedHosts, ['private-telemetry.invalid'])
    if (unavailable === 'missing Home') await rename(parked, home)
    else await storePrivacyPolicy(home, { communityTelemetry: { enabled: false } }, true)
    assert.equal(await watcher.reloadPolicy(), true)
  })
}
