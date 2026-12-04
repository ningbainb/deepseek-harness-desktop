import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyRuntimePrivacyPolicy, initializeRuntimePrivacyPolicy, mergePrivacyPolicy, readAppliedPrivacyPolicy, readPrivacyPolicy, readProjectedPrivacyPolicy, storePrivacyPolicy } from '../src/runtime-privacy-policy.mjs'
import { createDesktopPrivacyService } from '../src/runtime-privacy-service.mjs'

const policyName = 'privacy-shield.json'
const applicationName = policyName + '.apply.json'

test('a real Runtime crash projects the prior policy while preserving later writes', { timeout: 10_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-interrupted-apply-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await storePrivacyPolicy(home, { network: { strictOfflineMode: true }, communityTelemetry: { enabled: false } }, true)
  const before = readPrivacyPolicy(home, true)
  const child = fork(fileURLToPath(new URL('./fixtures/privacy-apply-worker.mjs', import.meta.url)), [JSON.stringify({
    home, change: { network: { strictOfflineMode: false }, communityTelemetry: { enabled: true },
      officialKernel: { blockSessionLogUpload: false }, ui: { showDockBadge: false } },
  })], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  try {
    const [message] = await Promise.race([once(child, 'message'), exited.then(() => { throw new Error('Runtime fixture exited before reload') })])
    assert.equal(message, 'applying')
    const pending = readPrivacyPolicy(home, true)
    assert.equal(pending.config.officialKernel.blockSessionLogUpload, false)
    await storePrivacyPolicy(home, { network: { strictOfflineMode: false }, dlp: { mode: 'warn-confirm' } }, true)
    const latest = readPrivacyPolicy(home, true)
    child.kill('SIGKILL')
    await exited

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
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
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
