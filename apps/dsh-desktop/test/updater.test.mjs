import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DesktopUpdateCheckStore } from '../src/update-check-state.mjs'
import { validUpdateDiagnostic } from '../src/update-diagnostics.mjs'
import { UpdateDownloadRouter } from '../src/update-mirrors.mjs'

import {
  DesktopUpdateController,
  UPDATE_INSTALL_LAUNCH_TIMEOUT_MS,
  UPDATE_INSTALL_PREPARATION_TIMEOUT_MS,
  formatUpdateDetails,
  loadElectronAutoUpdater,
  normalizeReleaseNotes,
  targetVolumeUpdaterCache,
} from '../src/updater.mjs'
import {
  beginDesktopStartup,
  describeDesktopProxyConfiguration,
  requestsDisableUpdates,
  resolveDesktopProxyConfiguration,
} from '../src/electron-app.mjs'

const tick = () => new Promise((resolve) => setImmediate(resolve))
const routedAsset = 'https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v1.1.0/DeepSeek-Harness-Desktop-Setup-1.1.0-x64.exe'
const routedMirror = { id: 'fast', label: 'Fast mirror', prefix: 'https://fast.example/' }

test('Windows updater retains the exact running install directory instead of falling back to C', () => {
  const updater = new EventEmitter()
  new DesktopUpdateController({ updater, installDirectory: "E:\\用户 软件\\DeepSeek Harness Desktop", enabled: false })
  assert.equal(updater.installDirectory, "E:\\用户 软件\\DeepSeek Harness Desktop")
  new DesktopUpdateController({ updater, enabled: false })
  assert.equal(updater.installDirectory, "E:\\用户 软件\\DeepSeek Harness Desktop")
})

test('Windows updater uses a plain existing sibling cache and rejects a redirected cache', { skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-updater-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const install = join(root, '程序 path')
  const cache = install + '.dsh-desktop-updates'
  assert.equal(await targetVolumeUpdaterCache(install), undefined)
  await mkdir(cache)
  assert.equal(await targetVolumeUpdaterCache(install), cache)
  await rm(cache, { recursive: true })
  await symlink(root, cache, 'junction')
  assert.equal(await targetVolumeUpdaterCache(install), undefined)
})

const current = { isUpdateAvailable: false }
const candidate = updateInfo => ({ isUpdateAvailable: true, updateInfo })

function checkCandidate(controller, updater, info, options) {
  updater.checkResult = candidate(info)
  return controller.check(options)
}

class FakeUpdater extends EventEmitter {
  checkResult = current
  checks = 0
  downloads = 0
  installs = 0

  async checkForUpdates() {
    this.checks += 1
    return this.checkResult
  }

  async downloadUpdate() {
    this.downloads += 1
    await once(this, 'update-downloaded')
    return ['fixture.exe']
  }

  quitAndInstall() {
    this.installs += 1
  }
}

function createHarness({
  updater = new FakeUpdater(),
  enabled = true,
  currentVersion = '1.0.0',
  updateChannel,
  beforeInstall,
  onInstallFailure,
  downloadRouter,
  scheduleStore,
  isOnline,
  log,
  getWindow,
  setTimeoutFn = () => ({ unref() {} }),
  clearTimeoutFn = () => {},
  installPreparationTimeoutMs = UPDATE_INSTALL_PREPARATION_TIMEOUT_MS,
} = {}) {
  const progress = []
  const logs = []
  const states = []
  let beforeInstallCalls = 0
  const controller = new DesktopUpdateController({
    updater,
    enabled,
    currentVersion,
    updateChannel,
    getWindow: getWindow ?? (() => ({
      isDestroyed: () => false,
      setProgressBar: (value) => progress.push(value),
    })),
    log: log ?? ((line) => logs.push(line)),
    beforeInstall: async () => {
      beforeInstallCalls += 1
      await beforeInstall?.()
    },
    onInstallFailure,
    downloadRouter,
    scheduleStore,
    isOnline,
    setTimeoutFn,
    installPreparationTimeoutMs,
    setIntervalFn: () => ({ unref() {} }),
    clearTimeoutFn,
    clearIntervalFn: () => {},
  })
  controller.on('status', (status) => states.push(status))
  controller.start()
  return { controller, updater, progress, logs, states, beforeInstallCalls: () => beforeInstallCalls }
}

test('a check error cannot expose a retry before the SDK releases the pending check', async () => {
  const { controller, updater } = createHarness()
  const first = Promise.withResolvers()
  updater.checkForUpdates = () => first.promise
  const checking = controller.check({ manual: true })
  updater.emit('error', new Error('offline'))
  updater.checkForUpdates = async () => current
  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(controller.getStatus().phase, 'checking')
  first.reject(new Error('offline'))
  assert.equal(await checking, false)
  assert.equal(controller.getStatus().phase, 'error')
  assert.equal(await controller.check({ manual: true }), true)
  assert.equal(controller.getStatus().phase, 'current')
  controller.dispose()
})

test('a download error waits for the SDK and late progress cannot undo a ready update', async () => {
  const { controller, updater, progress } = createHarness()
  const first = Promise.withResolvers()
  updater.downloadUpdate = () => first.promise
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  updater.emit('error', new Error('offline'))
  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(controller.getStatus().phase, 'downloading')
  first.reject(new Error('offline'))
  await tick()
  assert.equal(controller.getStatus().phase, 'error')
  updater.downloadUpdate = FakeUpdater.prototype.downloadUpdate
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  assert.equal(controller.getStatus().phase, 'downloading')
  updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  updater.emit('download-progress', { percent: 99 })
  assert.equal(controller.getStatus().phase, 'ready')
  assert.equal(progress.at(-1), -1)
  controller.dispose()
})

test('a late updater error cannot hide an already downloaded installer', async t => {
  const { controller, updater } = createHarness()
  t.after(() => controller.dispose())
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  updater.emit('error', Object.assign(new Error('late connection reset'), { code: 'ECONNRESET' }))
  assert.equal(controller.getStatus().phase, 'ready')
  assert.equal(controller.getStatus().version, '1.1.0')
  assert.equal(await controller.install(), true)
  assert.equal(updater.installs, 1)
})

test('switching channels during a check waits for the old feed and checks the new one', async () => {
  const successes = []
  const { controller, updater } = createHarness({
    scheduleStore: { recordSuccess: channel => successes.push(channel) },
  })
  const stable = Promise.withResolvers()
  const checked = []
  const oldFeedSettings = []
  updater.checkForUpdates = async () => {
    checked.push(updater.channel)
    if (updater.channel === 'latest') {
      await stable.promise
      oldFeedSettings.push([updater.channel, updater.allowPrerelease])
      return current
    }
    return candidate({ version: '1.1.0-beta.1' })
  }
  const checking = controller.check({ manual: true })
  controller.setUpdateChannel('beta')
  stable.resolve()
  await checking
  await tick()
  assert.deepEqual(successes, [])
  assert.deepEqual(oldFeedSettings, [['latest', false]])
  assert.deepEqual(checked, ['latest', 'beta'])
  assert.equal(controller.getStatus().phase, 'downloading')
  controller.dispose()
})

test('a stale feed error and its rejected promise trigger only one new check', async () => {
  const { controller, updater } = createHarness()
  const first = Promise.withResolvers()
  updater.checkForUpdates = () => first.promise
  const pending = controller.check({ manual: true })
  controller.setUpdateChannel('beta')
  updater.checkForUpdates = async () => { updater.checks++; return current }
  updater.emit('error', new Error('old feed unavailable'))
  first.reject(new Error('old feed unavailable'))
  await pending
  await tick()
  assert.equal(updater.checks, 1)
  assert.equal(controller.getStatus().phase, 'current')
  controller.dispose()
})

test('a synchronous old-feed event cannot start the new check before the SDK promise settles', async t => {
  const { controller, updater } = createHarness()
  t.after(() => controller.dispose())
  const oldFeed = Promise.withResolvers()
  const channels = []
  updater.checkForUpdates = () => {
    channels.push(updater.channel)
    if (updater.channel === 'latest') {
      controller.setUpdateChannel('beta')
      updater.emit('update-not-available')
      return oldFeed.promise
    }
    return Promise.resolve(current)
  }
  const check = controller.check({ manual: true })
  await tick()
  const channelsBeforeSettlement = [...channels]
  oldFeed.resolve(current)
  await check
  await tick()

  assert.deepEqual(channelsBeforeSettlement, ['latest'])
  assert.deepEqual(channels, ['latest', 'beta'])
  assert.equal(controller.getStatus().phase, 'current')
})

test('switching back before the pending check settles uses the original result', async t => {
  const { controller, updater } = createHarness()
  t.after(() => controller.dispose())
  const received = Promise.withResolvers()
  const reply = Promise.withResolvers()
  const settled = Promise.withResolvers()
  const channels = []
  updater.checkForUpdates = async () => {
    channels.push(updater.channel)
    if (channels.length === 1) await reply.promise
    updater.emit('update-not-available')
    received.resolve()
    if (channels.length === 1) await settled.promise
    return current
  }
  const original = controller.check({ manual: true })
  controller.setUpdateChannel('beta')
  reply.resolve()
  await received.promise
  controller.setUpdateChannel('stable')
  settled.resolve()
  await original
  await tick()

  assert.deepEqual(channels, ['latest'])
  assert.equal(controller.getStatus().phase, 'current')
})

test('an old feed abandoned after a channel switch does not leave six hours of cooldown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-updater-channel-switch-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DesktopUpdateCheckStore({ path: join(root, 'state.json') })
  const released = Promise.withResolvers()
  const replacementFinished = Promise.withResolvers()
  const { controller, updater } = createHarness({ scheduleStore: {
    recordAttempt: (...args) => store.recordAttempt(...args),
    async abandonAttempt(...args) {
      try { released.resolve(await store.abandonAttempt(...args)) } catch (error) { released.reject(error) }
    },
    async recordSuccess(...args) {
      try { replacementFinished.resolve(await store.recordSuccess(...args)) } catch (error) { replacementFinished.reject(error) }
    },
  } })
  t.after(() => controller.dispose())
  const stable = Promise.withResolvers()
  updater.checkForUpdates = async () => {
    if (updater.channel === 'latest') await stable.promise
    return current
  }
  const firstCheck = controller.check({ manual: true })
  controller.setUpdateChannel('beta')
  stable.resolve()
  await firstCheck
  const oldSchedule = await released.promise
  const newSchedule = await replacementFinished.promise

  assert.equal(oldSchedule.nextAutomaticCheckAt, 0)
  assert.equal(oldSchedule.consecutiveFailures, 0)
  assert.equal(await store.shouldCheck('stable'), true)
  assert.equal(await store.shouldCheck('beta'), false)
  assert.equal(newSchedule.channel, 'beta')
})

test('updater selects beta metadata only when the persisted channel is beta', () => {
  const stable = createHarness()
  assert.equal(stable.controller.getChannel(), 'stable')
  assert.equal(stable.updater.channel, 'latest')
  assert.equal(stable.updater.allowPrerelease, false)
  assert.equal(stable.updater.allowDowngrade, false)
  stable.controller.dispose()

  const beta = createHarness({ updateChannel: 'beta' })
  assert.equal(beta.controller.getChannel(), 'beta')
  assert.equal(beta.updater.channel, 'beta')
  assert.equal(beta.updater.allowPrerelease, true)
  assert.equal(beta.updater.allowDowngrade, false)
  beta.controller.dispose()
})
test('stable ignores beta metadata and never downloads a lower Stable release after beta', async () => {
  const stable = createHarness()
  await checkCandidate(stable.controller, stable.updater, { version: '1.1.0-beta.1', releaseNotes: 'Beta.' })
  await tick()
  assert.equal(stable.updater.downloads, 0)
  assert.ok(stable.logs.some((line) => line.includes('channel-mismatch')))
  stable.controller.dispose()

  const switched = createHarness({ currentVersion: '1.1.0-beta.2', updateChannel: 'stable' })
  await checkCandidate(switched.controller, switched.updater, { version: '1.0.0', releaseNotes: 'Stable.' })
  await tick()
  assert.equal(switched.updater.downloads, 0)
  assert.ok(switched.logs.some((line) => line.includes('downgrade')))
  switched.controller.dispose()
})
test('download failover publishes the active source and suppresses intermediate errors', async () => {
  let updater
  const downloadFinished = Promise.withResolvers()
  const downloadRouter = {
    async downloadUpdate(_info, { onSource, onRetry }) {
      onSource({ label: '国内镜像 fast.example' })
      const error = new Error('mirror connection reset')
      updater.emit('error', error)
      await tick()
      onRetry(error)
      onSource({ label: 'GitHub 官方' })
      return downloadFinished.promise
    },
  }
  const harness = createHarness({ downloadRouter })
  updater = harness.updater

  await checkCandidate(harness.controller, updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  await tick()

  assert.equal(harness.controller.getStatus().phase, 'downloading')
  assert.equal(harness.controller.getStatus().source, 'GitHub 官方')
  assert.equal(harness.states.some(({ phase }) => phase === 'error'), false)
  assert.ok(harness.logs.some((line) => line.includes('retrying another source')))
  downloadFinished.resolve(['downloaded.exe'])
  await tick()
  assert.equal(harness.controller.getStatus().phase, 'ready')
})

test('a routed download fails only after the provider is restored and then admits a manual retry', async t => {
  const failures = []
  const downloadStarted = Promise.withResolvers()
  const downloadFinished = Promise.withResolvers()
  const provider = {
    resolveFiles: () => [{ url: new URL(routedAsset) }],
  }
  const originalResolveFiles = provider.resolveFiles
  const updater = new FakeUpdater()
  const downloadRouter = new UpdateDownloadRouter({
    updater,
    mirrors: [routedMirror],
    probe: async () => ({ ok: true, elapsedMs: 1 }),
  })
  const { controller } = createHarness({
    updater,
    downloadRouter,
    scheduleStore: { recordFailure: (channel, category) => failures.push([channel, category]) },
  })
  t.after(() => controller.dispose())
  updater.updateInfoAndProvider = { provider }
  updater.downloadUpdate = () => {
    downloadStarted.resolve()
    return downloadFinished.promise
  }

  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  await downloadStarted.promise
  assert.notEqual(provider.resolveFiles, originalResolveFiles)
  const error = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
  updater.emit('error', error)
  const stateDuringDownload = controller.getStatus().phase
  const earlyRetry = await controller.check({ manual: true })
  downloadFinished.reject(error)
  await tick()

  assert.equal(stateDuringDownload, 'downloading')
  assert.equal(earlyRetry, false)
  assert.equal(controller.getStatus().phase, 'error')
  assert.equal(provider.resolveFiles, originalResolveFiles)
  assert.deepEqual(failures, [['stable', 'network']])
  assert.equal(await controller.check({ manual: true }), true)
  assert.equal(updater.checks, 2)
})

for (const outcome of ['success', 'failure']) {
  test(`the installer waits for the routed download to settle after the SDK event (${outcome})`, async t => {
    const updater = new FakeUpdater()
    const downloadStarted = Promise.withResolvers()
    const downloadFinished = Promise.withResolvers()
    const provider = { resolveFiles: () => [{ url: new URL(routedAsset) }] }
    const original = provider.resolveFiles
    const successes = []
    const downloadRouter = new UpdateDownloadRouter({ updater, mirrors: [routedMirror],
      probe: async () => ({ ok: true, elapsedMs: 1 }) })
    const { controller, states } = createHarness({ updater, downloadRouter,
      scheduleStore: { recordSuccess: channel => successes.push(channel) } })
    t.after(() => controller.dispose())
    updater.updateInfoAndProvider = { provider }
    updater.downloadUpdate = () => {
      downloadStarted.resolve()
      return downloadFinished.promise
    }

    await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
    await downloadStarted.promise
    assert.notEqual(provider.resolveFiles, original)
    try {
      updater.emit('update-downloaded', { version: '1.1.0' })
      assert.equal(controller.getStatus().phase, 'downloading')
      assert.equal(await controller.install(), false)
      assert.deepEqual(successes, [])
    } finally {
      if (outcome === 'success') downloadFinished.resolve(['fixture.exe'])
      else downloadFinished.reject(Object.assign(new Error('copy of update block map failed'), { code: 'EIO' }))
      await tick()
    }

    assert.equal(provider.resolveFiles, original)
    assert.equal(controller.getStatus().phase, outcome === 'success' ? 'ready' : 'error')
    assert.deepEqual(successes, outcome === 'success' ? ['stable'] : [])
    assert.equal(states.filter(state => state.phase === 'ready').length, outcome === 'success' ? 1 : 0)
  })
}

test('release notes are converted to safe readable text', () => {
  assert.equal(
    normalizeReleaseNotes('<h2>Highlights</h2><p>Fix &amp; polish</p><ul><li>Fast</li></ul>'),
    'Highlights\nFix & polish\n- Fast',
  )
  const details = formatUpdateDetails({
    version: '1.1.0',
    releaseName: 'Stable release',
    releaseDate: '2026-08-14T00:00:00.000Z',
    releaseNotes: [{ version: '1.1.0', note: '# Changes\n- Faster updates' }],
  }, '1.0.0')
  assert.match(details, /当前版本 \/ Current version: 1\.0\.0/)
  assert.match(details, /新版本 \/ New version: 1\.1\.0/)
  assert.match(details, /更新内容 \/ What's new/)
  assert.match(details, /版本 \/ Version 1\.1\.0\nChanges\n- Faster updates/)
})

test('available update starts downloading in the background without prompting', async () => {
  const harness = createHarness()
  await checkCandidate(harness.controller, harness.updater, {
    version: '1.1.0',
    releaseName: 'Taskbar icon and updater',
    releaseNotes: 'Complete release notes.',
  })
  await tick()
  assert.equal(harness.updater.downloads, 1)
  const diagnostic = harness.controller.getStatus().update
  assert.equal(validUpdateDiagnostic(diagnostic), true)
  assert.deepEqual(harness.controller.getStatus(), {
    phase: 'downloading',
    currentVersion: '1.0.0',
    version: '1.1.0',
    releaseName: 'Taskbar icon and updater',
    releaseNotes: 'Complete release notes.',
    percent: 0,
    visible: false,
    update: { attempt_id: diagnostic.attempt_id, timestamp: diagnostic.timestamp, stage: 'download', error_type: 'none', error_code: 'none', source_version: '1.0.0', target_version: '1.1.0', source: 'github', source_attempt: 0, update_channel: 'stable' },
  })
})

test('manual check during a background download reveals the current progress', async () => {
  const harness = createHarness()
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('download-progress', { percent: 42.5 })
  assert.equal(await harness.controller.check({ manual: true }), false)
  assert.equal(harness.updater.checks, 1)
  assert.equal(harness.controller.getStatus().visible, true)
  assert.equal(harness.controller.getStatus().percent, 42.5)
})

test('dismissing the update surface keeps the background download alive and hidden', async () => {
  const harness = createHarness()
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('download-progress', { percent: 21 })

  assert.equal(await harness.controller.check({ manual: true }), false)
  assert.equal(harness.controller.getStatus().visible, true)
  assert.equal(harness.controller.dismiss(), true)
  assert.equal(harness.controller.getStatus().visible, false)
  assert.equal(harness.controller.getStatus().phase, 'downloading')
  assert.equal(harness.updater.downloads, 1)

  harness.updater.emit('download-progress', { percent: 64 })
  assert.equal(harness.controller.getStatus().visible, false)
  assert.equal(harness.controller.getStatus().phase, 'downloading')
  assert.equal(harness.controller.getStatus().percent, 64)
  assert.equal(harness.controller.dismiss(), false)
})

test('downloaded update waits for an explicit renderer install action', async () => {
  const harness = createHarness()
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  assert.equal(harness.updater.downloads, 1)
  harness.updater.emit('download-progress', { percent: 42.5 })
  harness.updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  assert.ok(harness.progress.includes(0.425))
  assert.equal(harness.controller.getStatus().phase, 'ready')
  assert.equal(harness.controller.getStatus().visible, true)
  assert.equal(harness.beforeInstallCalls(), 0)
  assert.equal(harness.updater.installs, 0)

  assert.equal(await harness.controller.install(), true)
  assert.equal(harness.beforeInstallCalls(), 1)
  assert.equal(harness.updater.installs, 1)
  harness.controller.dispose()
})

test('an offline recheck preserves a downloaded update for explicit installation', async t => {
  const { controller, updater } = createHarness()
  t.after(() => controller.dispose())
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  controller.dismiss()
  let rechecks = 0
  updater.checkForUpdates = async () => { rechecks++; throw new Error('offline') }

  assert.equal(await controller.check(), false)
  assert.equal(controller.getStatus().phase, 'ready')
  assert.equal(controller.getStatus().visible, false)
  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(controller.getStatus().visible, true)
  assert.equal(controller.getStatus().version, '1.1.0')
  assert.equal(rechecks, 0)
  assert.equal(await controller.install(), true)
  assert.equal(updater.installs, 1)
})

test('taskbar progress failures cannot interrupt update downloads', async () => {
  const harness = createHarness({
    getWindow: () => ({
      isDestroyed: () => false,
      setProgressBar: () => { throw new Error('taskbar window closed') },
    }),
  })

  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()

  assert.equal(harness.updater.downloads, 1)
  assert.equal(harness.controller.getStatus().phase, 'downloading')
  assert.ok(harness.logs.some((line) => line.includes('taskbar progress failed: taskbar window closed')))
})

test('update observer failures cannot change controller results or block later observers', async () => {
  const harness = createHarness()
  const observed = []
  harness.controller.on('status', () => { throw new Error('renderer update send failed') })
  harness.controller.on('status', (status) => observed.push(status.phase))

  assert.equal(await harness.controller.check({ manual: true }), true)

  assert.equal(harness.controller.getStatus().phase, 'current')
  assert.deepEqual(observed, ['checking', 'current'])
  assert.ok(harness.logs.some((line) => line.includes('status observer failed: renderer update send failed')))
})

test('update diagnostics cannot take ownership of the update state machine', async () => {
  const harness = createHarness({
    log: () => { throw new Error('log destination unavailable') },
  })

  assert.equal(await harness.controller.check({ manual: true }), true)

  assert.equal(harness.controller.getStatus().phase, 'current')
  assert.equal(harness.controller.getStatus().visible, true)
})

test('asynchronous update observer rejections become diagnostics', async () => {
  const harness = createHarness()
  harness.controller.on('status', async () => {
    throw new Error('async renderer update send failed')
  })

  assert.equal(await harness.controller.check(), true)
  await tick()

  assert.equal(harness.controller.getStatus().phase, 'current')
  assert.ok(harness.logs.some((line) => line.includes('status observer failed: async renderer update send failed')))
})

test('concurrent install requests share one shutdown and installer launch', async () => {
  let releaseInstall
  const installBarrier = new Promise((resolve) => { releaseInstall = resolve })
  const harness = createHarness({ beforeInstall: () => installBarrier })
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()

  const first = harness.controller.install()
  const second = harness.controller.install()
  assert.equal(await second, false)
  assert.equal(harness.controller.getStatus().phase, 'installing')
  assert.equal(harness.beforeInstallCalls(), 1)

  releaseInstall()
  assert.equal(await first, true)
  assert.equal(harness.updater.installs, 1)
  harness.controller.dispose()
})

test('an updater error during install invokes runtime recovery exactly once', async () => {
  let recoveries = 0
  const harness = createHarness({
    onInstallFailure: async () => { recoveries += 1 },
  })
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()

  assert.equal(await harness.controller.install(), true)
  harness.updater.emit('error', new Error('installer launch failed'))
  await tick()
  harness.updater.emit('error', new Error('duplicate updater error'))
  await tick()

  assert.equal(recoveries, 1)
  assert.equal(harness.controller.getStatus().phase, 'error')
  assert.equal(harness.controller.getStatus().message, 'installer launch failed')
  assert.equal(harness.states.filter(({ phase }) => phase === 'error').length, 1)
  harness.controller.dispose()
})

test('an updater error settles install even if preparation never acknowledges cancellation', async t => {
  let releasePreparation
  let recoveries = 0
  const { controller, updater } = createHarness({
    beforeInstall: () => new Promise(resolve => { releasePreparation = resolve }),
    onInstallFailure: () => { recoveries++ },
  })
  t.after(() => controller.dispose())
  await checkCandidate(controller, updater, { version: '1.1.0' })
  updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  const install = controller.install()
  await tick()
  updater.emit('error', new Error('install preparation interrupted'))
  assert.equal(await Promise.race([install, tick().then(() => 'pending')]), false)
  releasePreparation()
  await tick()
  assert.equal(updater.installs, 0)
  assert.equal(recoveries, 1)
  assert.equal(controller.getStatus().phase, 'error')
})

test('installer launch timeout restores the runtime instead of leaving a stopped shell', async () => {
  const timers = []
  let recoveries = 0
  const harness = createHarness({
    onInstallFailure: async () => { recoveries += 1 },
    setTimeoutFn: (callback, delay) => {
      const timer = { callback, delay, unref() {} }
      timers.push(timer)
      return timer
    },
  })
  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  assert.equal(await harness.controller.install(), true)

  const launchTimer = timers.find((timer) => timer.delay === UPDATE_INSTALL_LAUNCH_TIMEOUT_MS)
  assert.ok(launchTimer)
  launchTimer.callback()
  await tick()

  assert.equal(recoveries, 1)
  assert.equal(harness.controller.getStatus().phase, 'error')
  assert.match(harness.controller.getStatus().message, /launch timeout/)
  assert.equal(harness.controller.getStatus().update.error_code, 'UPDATE_INSTALL_LAUNCH_TIMEOUT')
  harness.controller.dispose()
})

test('closing the updater while publishing installer launch prevents the SDK handoff', async () => {
  const { controller, updater } = createHarness()
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()
  let installingStates = 0
  controller.on('status', state => {
    if (state.phase === 'installing' && ++installingStates === 2) controller.dispose()
  })

  assert.equal(await controller.install(), false)
  assert.equal(installingStates, 2)
  assert.equal(updater.installs, 0)
})

test('a progress observer that closes the updater cannot restore the taskbar progress', async () => {
  const { controller, updater, progress } = createHarness()
  await checkCandidate(controller, updater, { version: '1.1.0' })
  controller.on('status', state => {
    if (state.phase === 'downloading' && state.percent === 50) controller.dispose()
  })

  updater.emit('download-progress', { percent: 50 })

  assert.deepEqual(progress, [0, -1])
})

test('manual no-update result is visible while automatic errors stay hidden', async () => {
  const harness = createHarness()
  await harness.controller.check({ manual: true })
  assert.equal(harness.controller.getStatus().phase, 'current')
  assert.equal(harness.controller.getStatus().visible, true)

  harness.updater.checkForUpdates = async () => { throw new Error('network unavailable') }
  assert.equal(await harness.controller.check(), false)
  assert.equal(harness.controller.getStatus().phase, 'error')
  assert.equal(harness.controller.getStatus().visible, false)
  assert.ok(harness.logs.some((line) => line.includes('network unavailable')))
})

test('persistent automatic cooldown skips background checks while manual checks remain available', async () => {
  const calls = []
  const scheduleStore = {
    shouldCheck: async channel => { calls.push(['shouldCheck', channel]); return false },
    recordAttempt: async channel => calls.push(['recordAttempt', channel]),
  }
  const harness = createHarness({ scheduleStore })

  assert.equal(await harness.controller.check(), false)
  assert.equal(harness.updater.checks, 0)
  assert.equal(await harness.controller.check({ manual: true }), true)
  assert.equal(harness.updater.checks, 1)
  assert.deepEqual(calls, [
    ['shouldCheck', 'stable'],
    ['recordAttempt', 'stable'],
  ])
})

test('manual checks do not wait for schedule persistence', async () => {
  let finishWrite
  const scheduleStore = {
    recordAttempt: () => new Promise(resolve => { finishWrite = resolve }),
  }
  const harness = createHarness({ scheduleStore })

  assert.equal(await harness.controller.check({ manual: true }), true)
  assert.equal(harness.updater.checks, 1)
  finishWrite()
})

test('a pending automatic cooldown read cannot supersede a manual check', async t => {
  let releaseRead
  const { controller, updater } = createHarness({
    scheduleStore: { shouldCheck: () => new Promise(resolve => { releaseRead = resolve }) },
  })
  t.after(() => controller.dispose())
  const automatic = controller.check()
  assert.equal(await controller.check({ manual: true }), true)
  releaseRead(true)
  assert.equal(await automatic, false)
  assert.equal(updater.checks, 1)
  assert.equal(controller.getStatus().phase, 'current')
  assert.equal(controller.getStatus().visible, true)
})

test('disposing the updater prevents a pending cooldown read from starting a check', async () => {
  const cooldown = Promise.withResolvers()
  const attempts = []
  const { controller, updater, states } = createHarness({ scheduleStore: {
    shouldCheck: () => cooldown.promise,
    recordAttempt: channel => attempts.push(channel),
  } })
  const pending = controller.check()
  controller.dispose()
  cooldown.resolve(true)

  assert.equal(await pending, false)
  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(updater.checks, 0)
  assert.deepEqual(states, [])
  assert.deepEqual(attempts, [])
})

test('disposing the updater during a routed probe prevents the SDK download from starting', async () => {
  const updater = new FakeUpdater()
  const probeStarted = Promise.withResolvers()
  const probeFinished = Promise.withResolvers()
  const provider = {
    resolveFiles: () => [{ url: new URL(routedAsset) }],
  }
  updater.updateInfoAndProvider = { provider }
  const originalResolveFiles = provider.resolveFiles
  const downloadRouter = new UpdateDownloadRouter({ updater, mirrors: [routedMirror], probe: () => {
    probeStarted.resolve()
    return probeFinished.promise
  } })
  const { controller, states } = createHarness({ updater, downloadRouter })
  await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
  await probeStarted.promise
  controller.dispose()
  const stateCount = states.length
  probeFinished.resolve({ ok: true, elapsedMs: 1 })
  await tick()

  assert.equal(updater.downloads, 0)
  assert.equal(provider.resolveFiles, originalResolveFiles)
  assert.equal(states.length, stateCount)
})

test('joining an automatic check manually keeps its terminal result visible', async t => {
  const { controller, updater } = createHarness()
  t.after(() => controller.dispose())
  const started = Promise.withResolvers()
  const result = Promise.withResolvers()
  updater.checkForUpdates = () => { updater.checks++; started.resolve(); return result.promise }
  const automatic = controller.check()
  await started.promise
  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(updater.checks, 1)
  result.reject(new Error('offline'))
  assert.equal(await automatic, false)
  assert.equal(controller.getStatus().phase, 'error')
  assert.equal(controller.getStatus().visible, true)
})

test('offline automatic checks are deferred without publishing an update failure', async () => {
  const calls = []
  const scheduleStore = {
    shouldCheck: async () => true,
    deferOffline: async channel => calls.push(['deferOffline', channel]),
    recordAttempt: async channel => calls.push(['recordAttempt', channel]),
  }
  const harness = createHarness({ scheduleStore, isOnline: () => false })

  assert.equal(await harness.controller.check(), false)
  assert.equal(harness.updater.checks, 0)
  assert.deepEqual(harness.states, [])
  assert.deepEqual(calls, [['deferOffline', 'stable']])
  assert.ok(harness.logs.some(line => line.includes('system is offline')))
})

test('terminal update errors persist only their bounded error category for backoff', async () => {
  const failures = []
  const scheduleStore = {
    shouldCheck: async () => true,
    recordAttempt: async () => {},
    recordFailure: async (channel, errorType) => failures.push({ channel, errorType }),
  }
  const harness = createHarness({ scheduleStore })
  const error = new Error('getaddrinfo ENOTFOUND private.example')
  error.code = 'ENOTFOUND'

  harness.updater.checkForUpdates = async () => { throw error }
  await harness.controller.check()

  assert.deepEqual(failures, [{ channel: 'stable', errorType: 'network' }])
})

for (const outcome of ['success', 'failure']) {
  test(`a Beta download retains its ${outcome} cadence after switching to Stable`, async t => {
    const calls = []
    const scheduleStore = {
      recordAttempt: channel => calls.push(['attempt', channel]),
      recordSuccess: channel => calls.push(['success', channel]),
      recordFailure: (channel, category) => calls.push(['failure', channel, category]),
    }
    const { updater, controller } = createHarness({ scheduleStore, updateChannel: 'beta' })
    t.after(() => controller.dispose())
    await checkCandidate(controller, updater, { version: '1.1.0-beta.1' }, { manual: true })
    assert.equal(controller.getStatus().phase, 'downloading')
    controller.setUpdateChannel('stable')
    if (outcome === 'success') updater.emit('update-downloaded', { version: '1.1.0-beta.1' })
    else updater.emit('error', Object.assign(new Error('interrupted transfer'), { code: 'ECONNRESET' }))
    await tick()
    assert.equal(controller.getStatus().phase, outcome === 'success' ? 'ready' : 'error')
    assert.equal(controller.getStatus().update.update_channel, 'beta')
    assert.deepEqual(calls, [
      ['attempt', 'beta'],
      outcome === 'success' ? ['success', 'beta'] : ['failure', 'beta', 'network'],
    ])
  })
}

test('install failure uses its original channel and only counts once', async t => {
  const failures = []
  const { updater, controller } = createHarness({ updateChannel: 'beta',
    scheduleStore: { recordFailure: (channel, category) => failures.push([channel, category]) },
  })
  t.after(() => controller.dispose())
  await checkCandidate(controller, updater, { version: '1.1.0-beta.1' }, { manual: true })
  updater.emit('update-downloaded', { version: '1.1.0-beta.1' })
  await tick()
  assert.equal(await controller.install(), true)
  controller.setUpdateChannel('stable')

  const error = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  updater.emit('error', error)
  updater.emit('error', error)
  assert.equal(controller.getStatus().phase, 'error')
  assert.equal(controller.getStatus().update.update_channel, 'beta')
  assert.deepEqual(failures, [['beta', 'permission']])
})

test('repeated interrupted downloads retain their failure count after restarting the app', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-interrupted-update-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'schedule.json')
  const now = 1_750_000_000_000
  for (let attempt = 1; attempt <= 2; attempt++) {
    const scheduleStore = new DesktopUpdateCheckStore({ path, now: () => now, random: () => 0 })
    const recordFailure = t.mock.method(scheduleStore, 'recordFailure')
    const { updater, controller } = createHarness({ scheduleStore })
    try {
      updater.downloadUpdate = async () => { throw Object.assign(new Error('interrupted transfer'), { code: 'ECONNRESET' }) }
      await checkCandidate(controller, updater, { version: '1.1.0' }, { manual: true })
      await tick()
      assert.equal(recordFailure.mock.callCount(), 1)
      await recordFailure.mock.calls[0].result
      assert.equal(controller.getStatus().phase, 'error')
      const state = await scheduleStore.load()
      assert.equal(state.consecutiveFailures, attempt)
      assert.equal(state.nextAutomaticCheckAt, now + (attempt === 1 ? 1 : 3) * 3_600_000)
    } finally { controller.dispose() }
  }
})

test('automatic DNS failure reaches a non-blocking terminal state after shell and runtime readiness', async () => {
  const startupEvents = []
  const startup = beginDesktopStartup({
    loadShell: async () => startupEvents.push('shell-ready'),
    startRuntime: async () => {
      startupEvents.push('runtime-ready')
      return 'http://127.0.0.1:43125/'
    },
  })
  await Promise.all([startup.shellPromise, startup.runtimePromise])

  const harness = createHarness()
  const dnsFailure = new Error('getaddrinfo ENOTFOUND updates.example.invalid')
  dnsFailure.code = 'ENOTFOUND'
  harness.updater.checkForUpdates = async () => { throw dnsFailure }
  await harness.controller.check()

  assert.deepEqual(startupEvents.toSorted(), ['runtime-ready', 'shell-ready'])
  const diagnostic = harness.controller.getStatus().update
  assert.equal(validUpdateDiagnostic(diagnostic), true)
  assert.deepEqual(harness.controller.getStatus(), {
    phase: 'error',
    currentVersion: '1.0.0',
    message: 'getaddrinfo ENOTFOUND updates.example.invalid',
    visible: false,
    update: { attempt_id: diagnostic.attempt_id, timestamp: diagnostic.timestamp, stage: 'check', error_type: 'network', error_code: 'ENOTFOUND', source_version: '1.0.0', target_version: 'unknown', source: 'github', source_attempt: 0, update_channel: 'stable' },
  })
  assert.ok(harness.logs.some((line) => line.includes('ENOTFOUND')))
  harness.controller.dispose()
})

test('manual update errors are visible and clear taskbar progress', async () => {
  const harness = createHarness()
  harness.updater.checkForUpdates = async () => { throw new Error('metadata missing') }
  await harness.controller.check({ manual: true })
  assert.equal(harness.controller.getStatus().phase, 'error')
  assert.equal(harness.controller.getStatus().visible, true)
  assert.match(harness.controller.getStatus().message, /metadata missing/)
  assert.equal(harness.progress.at(-1), -1)
})

test('manual checks explain when updates are unavailable in development', async () => {
  const harness = createHarness({ enabled: false })
  assert.equal(await harness.controller.check({ manual: true }), false)
  assert.deepEqual(harness.controller.getStatus(), {
    phase: 'unavailable',
    currentVersion: '1.0.0',
    visible: true,
  })
})

test('an inactive SDK clears the attempt without recording a successful check', async t => {
  const cadence = []
  const { controller, updater } = createHarness({ scheduleStore: {
    abandonAttempt: channel => cadence.push(['abandoned', channel]),
    recordSuccess: channel => cadence.push(['succeeded', channel]),
  } })
  t.after(() => controller.dispose())
  updater.checkForUpdates = async () => null

  assert.equal(await controller.check({ manual: true }), false)
  assert.equal(controller.getStatus().phase, 'unavailable')
  assert.equal(controller.getStatus().visible, true)
  assert.deepEqual(cadence, [['abandoned', 'stable']])

  updater.checkForUpdates = async () => current
  assert.equal(await controller.check({ manual: true }), true)
  assert.equal(controller.getStatus().phase, 'current')
})

test('a cached download can become ready without SDK progress or completion events', async t => {
  const { controller, updater, states } = createHarness()
  t.after(() => controller.dispose())
  updater.downloadUpdate = async () => ['cached.exe']

  await checkCandidate(controller, updater, { version: '1.1.0' })

  assert.deepEqual(states.map(({ phase }) => phase), ['checking', 'downloading', 'ready'])
  assert.equal(controller.getStatus().version, '1.1.0')
  assert.equal(updater.installs, 0)
})

test('hung install preparation exits with a bounded error and recovery callback', async () => {
  let recoveries = 0
  const harness = createHarness({
    beforeInstall: () => new Promise(() => {}),
    onInstallFailure: async () => { recoveries += 1 },
    installPreparationTimeoutMs: 10,
    setTimeoutFn: (callback, delay) => {
      const timer = { id: setTimeout(callback, delay), delay, unref() {} }
      return timer
    },
    clearTimeoutFn: (timer) => clearTimeout(timer.id),
  })

  await checkCandidate(harness.controller, harness.updater, { version: '1.1.0', releaseNotes: 'Ready.' })
  await tick()
  harness.updater.emit('update-downloaded', { version: '1.1.0' })
  await tick()

  assert.equal(await harness.controller.install(), false)
  assert.equal(harness.updater.installs, 0)
  assert.equal(recoveries, 1)
  assert.equal(harness.controller.getStatus().phase, 'error')
  assert.match(harness.controller.getStatus().message, /update preparation did not finish before the timeout \(10ms\)/u)
  assert.equal(harness.controller.getStatus().update.error_code, 'UPDATE_PREPARATION_TIMEOUT')
  harness.controller.dispose()
})

test('requestsDisableUpdates recognizes CLI flags and environment variables', () => {
  assert.equal(requestsDisableUpdates([], { DSH_DESKTOP_DISABLE_UPDATES: '1' }), true)
  assert.equal(requestsDisableUpdates(['--disable-updater']), true)
  assert.equal(requestsDisableUpdates(['--DISABLE-UPDATES']), true)
  assert.equal(requestsDisableUpdates(['--no-updater']), true)
  assert.equal(requestsDisableUpdates(['--no-update']), true)
  assert.equal(requestsDisableUpdates(['--other-flag']), false)
  assert.equal(requestsDisableUpdates([]), false)
})

test('resolveDesktopProxyConfiguration extracts proxy rules from argv and environment', () => {
  assert.deepEqual(resolveDesktopProxyConfiguration(['--proxy-server=http://127.0.0.1:7890']), {
    mode: 'fixed_servers',
    proxyRules: 'http://127.0.0.1:7890',
  })
  assert.deepEqual(resolveDesktopProxyConfiguration([], {
    HTTP_PROXY: 'http://proxy.corp:8080',
    NO_PROXY: 'localhost,127.0.0.1',
  }), {
    mode: 'fixed_servers',
    proxyRules: 'http=http://proxy.corp:8080;https=http://proxy.corp:8080',
    proxyBypassRules: 'localhost,127.0.0.1',
  })
  assert.deepEqual(resolveDesktopProxyConfiguration([
    '--proxy-bypass-list=localhost;127.0.0.1',
    '--proxy-pac-url=https://proxy.example/proxy.pac',
  ]), {
    mode: 'pac_script',
    pacScript: 'https://proxy.example/proxy.pac',
    proxyBypassRules: 'localhost;127.0.0.1',
  })
  assert.deepEqual(resolveDesktopProxyConfiguration([], {
    DSH_DESKTOP_PROXY_MODE: 'direct',
    HTTPS_PROXY: 'http://ignored.example:8080',
  }), { mode: 'direct' })
  assert.deepEqual(resolveDesktopProxyConfiguration([], {
    DSH_DESKTOP_PROXY_MODE: 'system',
  }), { mode: 'system' })
  assert.equal(resolveDesktopProxyConfiguration([], {}), undefined)
})

test('proxy diagnostics report only routing shape and never credentials or endpoints', () => {
  const secret = 'proxy-secret-password'
  const summary = describeDesktopProxyConfiguration({
    mode: 'fixed_servers',
    proxyRules: `http=http://alice:${secret}@proxy.corp:8080;https=socks5://private.example:1080`,
    proxyBypassRules: 'localhost,127.0.0.1',
  })
  assert.equal(summary, 'mode=fixed_servers rules=2 kinds=http,https bypass=2 pac=no')
  assert.doesNotMatch(summary, new RegExp(secret, 'u'))
  assert.doesNotMatch(summary, /alice|proxy\.corp|private\.example/u)
  assert.equal(
    describeDesktopProxyConfiguration({ mode: 'pac_script', pacScript: `https://alice:${secret}@proxy.example/proxy.pac` }),
    'mode=pac_script rules=0 kinds=none bypass=0 pac=yes',
  )
})

test('Windows packaged updater with volume cache initializes a usable httpExecutor', { skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-updater-exec-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const install = join(root, 'DeepSeek Harness Desktop')
  const cache = `${install}.dsh-desktop-updates`
  await mkdir(install, { recursive: true })
  await mkdir(cache, { recursive: true })
  const fakeApp = {
    isPackaged: true,
    getPath: name => (name === 'exe' ? join(install, 'DeepSeek Harness Desktop.exe') : join(root, name)),
    getVersion: () => '5.6.0',
    getName: () => 'DeepSeek Harness Desktop',
    whenReady: () => Promise.resolve(),
    quit: () => {},
    relaunch: () => {},
    once: () => {},
  }
  const updater = await loadElectronAutoUpdater(fakeApp)
  assert.equal(typeof updater.httpExecutor?.request, 'function')
  assert.equal(updater.createProviderRuntimeOptions().executor, updater.httpExecutor)

  const { AppUpdater } = await import('electron-updater')
  const updateProxy = { mode: 'fixed_servers', proxyRules: 'http://proxy.example:8080' }
  const proxyStarted = Promise.withResolvers()
  const proxyApplied = Promise.withResolvers()
  const setProxy = t.mock.fn(() => {
    proxyStarted.resolve()
    return proxyApplied.promise
  })
  t.mock.getter(AppUpdater.prototype, 'netSession', () => ({ setProxy }))
  let ready = false
  const configured = loadElectronAutoUpdater(fakeApp, { updateProxy }).then(result => {
    ready = true
    return result
  })
  t.after(() => proxyApplied.resolve())
  await Promise.race([configured, proxyStarted.promise])
  assert.equal(setProxy.mock.callCount(), 1)
  assert.deepEqual(setProxy.mock.calls[0].arguments, [updateProxy])
  assert.equal(ready, false)
  proxyApplied.resolve()
  await configured
})
