import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyRuntimePrivacyPolicy, initializeRuntimePrivacyPolicy, mergePrivacyPolicy, readAppliedPrivacyPolicy, readPrivacyPolicy, readProjectedPrivacyPolicy, repairRuntimePrivacyApplication, storePrivacyPolicy } from '../src/runtime-privacy-policy.mjs'
import { createDesktopPrivacyService } from '../src/runtime-privacy-service.mjs'

const policyName = 'privacy-shield.json'
const applicationName = policyName + '.apply.json'

function startPrivacyWorker(options) {
  const child = fork(fileURLToPath(new URL('./fixtures/privacy-apply-worker.mjs', import.meta.url)), [JSON.stringify(options)], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exited = once(child, 'exit')
  const applying = Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(8_000) }),
    exited.then(() => { throw new Error('Runtime fixture exited before reload') }),
  ])
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
  return { applying, stop }
}

test('a real Runtime crash projects the prior policy while preserving later writes', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-interrupted-apply-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { network: { strictOfflineMode: true }, communityTelemetry: { enabled: false } }, true)
  const before = readPrivacyPolicy(home, true)
  const worker = startPrivacyWorker({
    home, change: { network: { strictOfflineMode: false }, communityTelemetry: { enabled: true },
      officialKernel: { blockSessionLogUpload: false }, ui: { showDockBadge: false } },
  })
  try {
    const [message] = await worker.applying
    assert.equal(message, 'applying')
    const pending = readPrivacyPolicy(home, true)
    assert.equal(pending.config.officialKernel.blockSessionLogUpload, false)
    await storePrivacyPolicy(home, { network: { strictOfflineMode: false }, dlp: { mode: 'warn-confirm' } }, true)
    const latest = readPrivacyPolicy(home, true)
    await worker.stop()

    const effective = await readAppliedPrivacyPolicy(home, true)
    assert.equal(effective.config.officialKernel.blockSessionLogUpload, true)
    assert.equal(effective.config.communityTelemetry.enabled, false)
    assert.equal(effective.config.ui.showDockBadge, true)
    assert.equal(effective.config.network.strictOfflineMode, false)
    assert.equal(effective.config.dlp.mode, 'warn-confirm')
    assert.equal(effective.revisions['network.strictOfflineMode'], latest.revisions['network.strictOfflineMode'])
    assert.equal(effective.revisions['communityTelemetry.enabled'], before.revisions['communityTelemetry.enabled'])
    assert.deepEqual(readProjectedPrivacyPolicy(home, true), effective)
    assert.equal(readPrivacyPolicy(home, true).config.officialKernel.blockSessionLogUpload, false)
    await lstat(join(home, applicationName))

    const restored = await initializeRuntimePrivacyPolicy(home, true)
    assert.deepEqual(restored.config, effective.config)
    assert.deepEqual(readPrivacyPolicy(home, true).revisions, effective.revisions)
    await assert.rejects(lstat(join(home, applicationName)), { code: 'ENOENT' })
    assert.deepEqual((await initializeRuntimePrivacyPolicy(home, true)).config, effective.config)
  } finally {
    await worker.stop()
  }
})

test('a write-ahead record cannot undo fields whose candidate was never saved', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-unpublished-apply-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: true } })
  const policy = join(home, policyName)
  const before = await readFile(policy, 'utf8')
  const { config: previous, revisions: previousRevisions } = readPrivacyPolicy(home)
  const config = mergePrivacyPolicy(previous, { officialKernel: { blockSessionLogUpload: false } })
  const journal = join(home, applicationName)
  await writeFile(journal, JSON.stringify({ version: 1, revision: randomUUID(), previous, previousRevisions, config }))
  assert.equal((await readAppliedPrivacyPolicy(home, false)).config.officialKernel.blockSessionLogUpload, true)
  await initializeRuntimePrivacyPolicy(home)
  assert.equal(await readFile(policy, 'utf8'), before)
  await assert.rejects(lstat(journal), { code: 'ENOENT' })
})

test('an unreadable application record leaves the saved policy intact and uses a protective projection', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-invalid-apply-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: false }, communityTelemetry: { enabled: true },
    dlp: { mode: 'warn-confirm' }, environment: { protectSensitivePaths: true, envFirewallMode: 'strict' } })
  const policy = join(home, policyName)
  const before = await readFile(policy, 'utf8')
  const journal = join(home, applicationName)
  await writeFile(journal, '{truncated')
  const opened = await initializeRuntimePrivacyPolicy(home, true)
  assert.equal(opened.recovered, true)
  assert.equal(opened.applicationRecoveryRequired, true)
  assert.equal(opened.config.network.strictOfflineMode, true)
  assert.equal(opened.config.communityTelemetry.enabled, false)
  assert.equal(opened.config.officialKernel.blockSessionLogUpload, true)
  assert.equal(opened.config.dlp.mode, 'warn-confirm')
  assert.equal(opened.config.environment.protectSensitivePaths, true)
  assert.equal(opened.config.environment.envFirewallMode, 'strict')
  assert.deepEqual(await readAppliedPrivacyPolicy(home, true), opened)
  assert.deepEqual(readProjectedPrivacyPolicy(home, true), opened)
  await assert.rejects(applyRuntimePrivacyPolicy(home, {}, true, () => assert.fail('apply'), () => assert.fail('rollback')), /invalid/u)
  assert.equal(await readFile(policy, 'utf8'), before)
  assert.equal(await readFile(journal, 'utf8'), '{truncated')

  await storePrivacyPolicy(home, {
    dlp: { mode: 'off', bypassForLoopbackModels: true, rules: { apiKeys: false, privateKeys: false, connectionStrings: false } },
    environment: { protectSensitivePaths: false, envFirewallMode: 'inherit' },
  })
  const unconfirmed = await readFile(policy, 'utf8')
  const guarded = (await readAppliedPrivacyPolicy(home, true)).config
  assert.equal(guarded.environment.protectSensitivePaths, true)
  assert.equal(guarded.environment.envFirewallMode, 'strict')
  assert.equal(guarded.dlp.mode, 'reversible-redact')
  assert.equal(guarded.dlp.bypassForLoopbackModels, false)
  assert.ok(Object.values(guarded.dlp.rules).every(Boolean))
  assert.equal(await readFile(policy, 'utf8'), unconfirmed)
})

test('a read-only startup can use defaults before Home is created', async t => {
  const root = await mkdtemp(join(tmpdir(), 'privacy-readonly-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'absent')
  const projected = readProjectedPrivacyPolicy(home)
  assert.equal(projected.missing, true)
  assert.equal(projected.config.officialKernel.blockSessionLogUpload, true)
  await assert.rejects(lstat(home), { code: 'ENOENT' })
})

test('Runtime clears the damaged-application notice on the next confirmed settings update', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-repaired-record-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, {})
  const journal = join(home, applicationName)
  await writeFile(journal, '{incomplete')
  const initial = await initializeRuntimePrivacyPolicy(home)
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const service = await createDesktopPrivacyService(home, initial, false, {}, () => undefined)
  t.after(async () => { try { await service.close() } finally { process.env = savedEnv } })
  assert.equal(service.api.state().recovered, true)
  assert.equal(service.api.state().applicationRecoveryRequired, true)

  // Simulate the owner repairing the file pair using the current safe policy.
  await storePrivacyPolicy(home, initial.config)
  await rm(journal)
  await service.api.update({ network: { strictOfflineMode: true } })
  assert.deepEqual(service.getConfig(), initial.config)
  assert.equal(service.api.state().recovered, false)
  assert.equal(service.api.state().applicationRecoveryRequired, false)
})

test('Runtime retries a failed live rollback before accepting an unrelated preference', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-reload-recovery-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const service = await createDesktopPrivacyService(home, await initializeRuntimePrivacyPolicy(home), false, {}, () => undefined)
  t.after(async () => { try { await service.close() } finally { process.env = savedEnv } })
  const failure = new Error('Could not restore official privacy settings')
  const reloads = []
  service.attach(() => undefined, async () => {
    reloads.push(service.getConfig().officialKernel.blockSessionLogUpload)
    if (reloads.length <= 2) throw failure
  })
  await assert.rejects(service.api.update({ officialKernel: { blockSessionLogUpload: false } }), failure)
  await lstat(join(home, applicationName))
  await service.api.update({ ui: { showDockBadge: false } })
  assert.deepEqual(reloads, [false, true, true])
  assert.equal(readPrivacyPolicy(home).config.ui.showDockBadge, false)
  await assert.rejects(lstat(join(home, applicationName)), { code: 'ENOENT' })
})

test('the owner can recover settings without activating unverified preferences or dropping a full blocklist', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-repair-owner-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const blockedHosts = Array.from({ length: 256 }, (_, index) => `private-${index}.invalid`)
  const policy = join(home, policyName)
  const journal = join(home, applicationName)
  await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: false }, network: { blockedHosts },
    communityTelemetry: { enabled: true } }, true)
  const savedBytes = await readFile(policy)
  const invalidBytes = Buffer.from([0x7b, 0xff, 0x00])
  await writeFile(journal, invalidBytes)
  const initial = await initializeRuntimePrivacyPolicy(home, true)
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const service = await createDesktopPrivacyService(home, initial, true, {}, () => undefined)
  t.after(async () => { try { await service.close() } finally { process.env = savedEnv } })

  await service.api.repairApplication()
  assert.equal(service.api.state().applicationRecoveryRequired, false)
  assert.deepEqual(service.getConfig(), initial.config)
  assert.equal(service.getConfig().officialKernel.blockSessionLogUpload, true)
  assert.equal(service.getConfig().communityTelemetry.enabled, false)
  assert.equal(service.getConfig().network.strictOfflineMode, true)
  assert.ok(blockedHosts.every(host => service.getConfig().network.blockedHosts.includes(host)))
  assert.deepEqual((await readAppliedPrivacyPolicy(home, true)).config, initial.config)
  assert.deepEqual((await initializeRuntimePrivacyPolicy(home, true)).config, initial.config)
  await assert.rejects(lstat(journal), { code: 'ENOENT' })

  const files = await readdir(home)
  const policyBackup = files.filter(file => file.startsWith(policyName + '.before-recovery.'))
  const journalBackup = files.filter(file => file.startsWith(applicationName + '.corrupt.'))
  assert.equal(policyBackup.length, 1)
  assert.equal(journalBackup.length, 1)
  assert.deepEqual(await readFile(join(home, policyBackup[0])), savedBytes)
  assert.deepEqual(await readFile(join(home, journalBackup[0])), invalidBytes)
  await service.api.repairApplication()
  assert.deepEqual(await readdir(home), files)
  await service.api.update({ network: { strictOfflineMode: false } })
  assert.equal((await readAppliedPrivacyPolicy(home, true)).config.network.strictOfflineMode, false)
})

test('repair after live corruption keeps the original journal until a failed Runtime reload can be retried', async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-repair-reload-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: false }, network: { blockedHosts: ['confirmed.invalid'] } })
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const service = await createDesktopPrivacyService(home, await initializeRuntimePrivacyPolicy(home), false, {}, () => undefined)
  t.after(async () => { try { await service.close() } finally { process.env = savedEnv } })
  const pending = join(home, applicationName)
  await writeFile(pending, '{incomplete')
  await storePrivacyPolicy(home, { network: { blockedHosts: ['unconfirmed.invalid'] } })
  await assert.rejects(service.api.update({ ui: { showDockBadge: false } }), { code: 'PRIVACY_APPLICATION_RECOVERY_REQUIRED' })
  assert.equal(service.api.state().applicationRecoveryRequired, true)
  const failure = new Error('Could not apply the repaired settings')
  let reloads = 0
  service.attach(() => undefined, async () => { if (++reloads === 1) throw failure })

  await assert.rejects(service.api.repairApplication(), failure)
  assert.equal(service.api.state().applicationRecoveryRequired, true)
  assert.equal(await readFile(pending, 'utf8'), '{incomplete')
  assert.equal(readPrivacyPolicy(home).config.officialKernel.blockSessionLogUpload, true)
  await service.api.repairApplication()
  await assert.rejects(lstat(pending), { code: 'ENOENT' })
  assert.equal(reloads, 2)
  assert.equal(service.api.state().applicationRecoveryRequired, false)
  assert.equal(service.getConfig().officialKernel.blockSessionLogUpload, true)
  assert.ok(service.getConfig().network.blockedHosts.includes('confirmed.invalid'))
  assert.ok(!service.getConfig().network.blockedHosts.includes('unconfirmed.invalid'))
  assert.equal((await readdir(home)).filter(file => file.startsWith(policyName + '.before-recovery.')).length, 1)
})

for (const change of ['policy', 'journal']) {
  test(`repair cannot retire the application record after a concurrent ${change} write`, async t => {
    const home = await mkdtemp(join(tmpdir(), 'privacy-repair-concurrent-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    await storePrivacyPolicy(home, {})
    const applied = readPrivacyPolicy(home).config
    const pending = join(home, applicationName)
    await writeFile(pending, '{incomplete')
    await assert.rejects(repairRuntimePrivacyApplication(home, false, () => applied, async () => {
      assert.equal(readPrivacyPolicy(home).config.network.strictOfflineMode, true)
      if (change === 'policy') await storePrivacyPolicy(home, { network: { strictOfflineMode: false } })
      else await writeFile(pending, '{different')
    }), /changed during repair/u)
    assert.equal(readPrivacyPolicy(home).config.network.strictOfflineMode, change === 'journal')
    assert.equal(await readFile(pending, 'utf8'), change === 'journal' ? '{different' : '{incomplete')
    assert.equal((await readAppliedPrivacyPolicy(home, false)).config.network.strictOfflineMode, true)
  })
}

test('a crash while applying a repair preserves the old record and allows a retry after restart', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-repair-crash-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: false } })
  const oldPolicy = await readFile(join(home, policyName))
  const pending = join(home, applicationName)
  await writeFile(pending, '{incomplete')

  const worker = startPrivacyWorker({ home, repair: true })
  try {
    const [message] = await worker.applying
    assert.equal(message, 'applying')
    assert.equal(readPrivacyPolicy(home).config.officialKernel.blockSessionLogUpload, true)
  } finally {
    await worker.stop()
  }

  assert.equal(await readFile(pending, 'utf8'), '{incomplete')
  const recovered = await initializeRuntimePrivacyPolicy(home)
  assert.equal(recovered.applicationRecoveryRequired, true)
  assert.equal(recovered.config.officialKernel.blockSessionLogUpload, true)
  assert.equal(await repairRuntimePrivacyApplication(home, false, () => recovered.config, async () => {}), true)
  await assert.rejects(lstat(pending), { code: 'ENOENT' })
  const backups = (await readdir(home)).filter(file => file.startsWith(policyName + '.before-recovery.'))
  assert.equal(backups.length, 1)
  assert.deepEqual(await readFile(join(home, backups[0])), oldPolicy)
})
