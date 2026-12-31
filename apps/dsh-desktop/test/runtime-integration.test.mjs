import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { chromium } from 'playwright'
import afterPack from '../scripts/after-pack.cjs'
import { dismissRuntimeOnboarding } from '../scripts/dismiss-onboarding-fixture.mjs'
import { useOriginalPetForTest } from '../scripts/original-pet-preference-fixture.mjs'

import { BoundedLogStore, sanitizeLogLine } from '../src/log-store.mjs'
import {
  SECONDARY_WINDOW_PARTITION,
  beginDesktopStartup,
  createSerializedStartupSurfaceLoader,
  revealMainWindowOnStartup,
  desktopLocalSurfaceUrl,
  createDesktopShutdownLifecycle,
  prepareDesktopRuntimeStop,
  completeDesktopQuit,
  prepareDesktopRuntimeInputs,
  requestsUpdateShutdown,
  runtimeStatusNeedsStartupSurface,
  secondaryWindowWebPreferences,
  desktopDeepLinkFrom,
} from '../src/electron-app.mjs'
import {
  BUILTIN_SKIN_IDS,
  WEB_UI_SETTINGS_NAMESPACES,
  ensureDesktopProfile,
  resolveDshCliPath,
} from '../src/profile.mjs'
import { DshRuntimeController } from '../src/runtime-controller.mjs'
import { parseUpdateShutdownRequest } from '../src/update-shutdown-receipt.mjs'
import { createRuntimePresentationGuard } from '../src/runtime-presentation.mjs'

async function availableLoopbackPort(excludedPort) {
  for (;;) {
    const server = createServer()
    const port = await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        resolve(typeof address === 'object' && address !== null ? address.port : 0)
      })
    })
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    if (port !== 0 && port !== excludedPort) return port
  }
}

function legacySkinPatch(skinId) {
  return `# --- dsh-skin managed (auto-generated; do not edit) ---
- insert:
    - id: ui-skin-${skinId}
      name: '@linxin666/dsh-client-ui-skin-${skinId}'
# --- end dsh-skin managed ---
`
}

async function readJsonIfPresent(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

async function createAuthenticatedRuntimeFetch(launchUrl) {
  const exchange = await fetch(launchUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5_000),
  }).catch(error => { throw new Error('Runtime launch-token exchange failed', { cause: error }) })
  let cookie
  if (exchange.status === 303) {
    assert.equal(new URL(exchange.headers.get('location'), launchUrl).pathname, '/')
    const setCookie = exchange.headers.getSetCookie?.()[0] ?? exchange.headers.get('set-cookie')
    assert.equal(typeof setCookie, 'string', 'runtime launch-token exchange omitted its session cookie')
    cookie = setCookie.split(';', 1)[0]
  } else {
    assert.equal(exchange.ok, true, `runtime launch-token exchange returned HTTP ${exchange.status}`)
  }
  const baseUrl = new URL('/', launchUrl)
  return async (path = '/', init = {}) => {
    const headers = new Headers(init.headers)
    if (cookie !== undefined) headers.set('cookie', cookie)
    const url = new URL(path, baseUrl)
    return fetch(url, { ...init, headers }).catch(error => {
      throw new Error(`Runtime ${init.method ?? 'GET'} ${url.pathname} failed: ${error.message}`, { cause: error })
    })
  }
}

test('installer shutdown requests work through command line and single-instance data', () => {
  assert.equal(requestsUpdateShutdown(['desktop.exe']), false)
  assert.equal(requestsUpdateShutdown(['desktop.exe', '--shutdown-for-update']), true)
  assert.equal(requestsUpdateShutdown(['desktop.exe'], { shutdownForUpdate: true }), true)
  const token = 'a'.repeat(64)
  assert.deepEqual(
    parseUpdateShutdownRequest(['desktop.exe'], { shutdownForUpdate: true, shutdownToken: token }),
    { requested: true, token },
  )
})

test('desktop deep links accept only the configured bounded scheme', () => {
  assert.equal(desktopDeepLinkFrom(['desktop.exe', 'dsh://task/review-1']), 'dsh://task/review-1')
  assert.equal(desktopDeepLinkFrom(['desktop.exe', 'dsh://workspace/open?id=1']), undefined)
  assert.equal(desktopDeepLinkFrom(['desktop.exe', 'https://example.com']), undefined)
  assert.equal(desktopDeepLinkFrom(['desktop.exe', `dsh://${'a'.repeat(4_100)}`]), undefined)
})

test('independent desktop startup inputs begin concurrently', async () => {
  const started = []
  const resolvers = new Map()
  const operation = (name, value) => () => new Promise((resolve) => {
    started.push(name)
    resolvers.set(name, () => resolve(value))
  })

  const preparing = prepareDesktopRuntimeInputs({
    prepareProfile: operation('profile', { profileDir: 'profile' }),
    migrateSettings: operation('settings', { changed: false }),
    loadCredentials: operation('credentials', { appId: 'id', appSecret: 'secret' }),
    onCredentialError: async () => { throw new Error('unexpected credential error') },
  })
  await Promise.resolve()
  assert.deepEqual(started.toSorted(), ['credentials', 'profile', 'settings'])
  for (const resolve of resolvers.values()) resolve()
  assert.deepEqual(await preparing, {
    profile: { profileDir: 'profile' },
    credentials: { appId: 'id', appSecret: 'secret' },
  })
})

test('credential load failure does not block profile preparation', async () => {
  const failures = []
  const result = await prepareDesktopRuntimeInputs({
    prepareProfile: async () => ({ profileDir: 'profile' }),
    migrateSettings: async () => ({ changed: false }),
    loadCredentials: async () => { throw new Error('decrypt failed') },
    onCredentialError: async (error) => failures.push(error.message),
  })
  assert.deepEqual(result, { profile: { profileDir: 'profile' }, credentials: undefined })
  assert.deepEqual(failures, ['decrypt failed'])
})

test('direct startup keeps full profile materialization inside the coordinator-owned provider', async () => {
  const source = await readFile(new URL('../src/electron-app.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /prepared\s*=\s*await\s+prepareDesktopRuntimeInputs/u)
  assert.doesNotMatch(source, /prepareProfile:\s*\(\)\s*=>\s*ensureDesktopProfile/u)
  assert.match(source, /const ensureProfile = options => ensureProfileForMode\('full', options\)/u)
  assert.match(source, /const fullRuntimeProvider = new DshRuntimeProvider\(\{\s*controller: rawRuntimeController,\s*ensureProfile,/u)
})

test('runtime transport telemetry shares the Electron startup scope', async () => {
  const source = await readFile(new URL('../src/electron-app.mjs', import.meta.url), 'utf8')
  assert.match(source, /^  const runtimeTransport = desktopRuntimeHost === undefined \? 'pipe' : 'http'$/mu)
  assert.match(source, /^  const createPrimaryRuntimeController = \(profileName\) => /mu)
  assert.match(source, /productMetrics\.observeRuntimeStatus\(status, runtimeTransport\)/u)
})

test('runtime boot begins while the startup shell is still loading', async () => {
  const started = []
  let finishShell
  let finishRuntime
  const { shellPromise, runtimePromise } = beginDesktopStartup({
    loadShell: () => new Promise((resolve) => {
      started.push('shell')
      finishShell = resolve
    }),
    startRuntime: () => new Promise((resolve) => {
      started.push('runtime')
      finishRuntime = resolve
    }),
  })

  await Promise.resolve()
  assert.deepEqual(started, ['shell', 'runtime'])
  finishShell()
  await shellPromise
  finishRuntime('http://127.0.0.1:43125/')
  assert.equal(await runtimePromise, 'http://127.0.0.1:43125/')

  const held = beginDesktopStartup({
    loadShell: async () => started.push('held-shell'),
    startRuntime: async () => started.push('unexpected-runtime'),
    holdRuntime: true,
  })
  await held.shellPromise
  assert.equal(held.runtimePromise, undefined)
  assert.equal(started.includes('unexpected-runtime'), false)
})

function startupWindow() {
  const window = new EventEmitter()
  window.webContents = new EventEmitter()
  window.isDestroyed = () => false
  window.isVisible = () => false
  window.isMinimized = () => false
  window.shows = 0
  window.show = () => { window.shows++; window.emit('show') }
  return window
}

test('main window opens on first paint or recovers once after a missed paint', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const normal = startupWindow()
  revealMainWindowOnStartup(normal, () => true)
  normal.emit('ready-to-show')
  assert.equal(normal.shows, 1)
  normal.webContents.emit('did-finish-load')
  const delayed = startupWindow()
  revealMainWindowOnStartup(delayed, () => true)
  t.mock.timers.tick(5_000)
  assert.equal(delayed.shows, 0, 'never display an unloaded window')
  delayed.webContents.emit('did-finish-load')
  t.mock.timers.tick(1_000)
  assert.equal(delayed.shows, 1)
  delayed.emit('ready-to-show')
  delayed.webContents.emit('did-finish-load')
  t.mock.timers.tick(1_000)
  assert.equal(delayed.shows, 1)
  assert.equal(normal.shows, 1)
})

test('late startup signals respect tray, minimize, close and update shutdown', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const action of ['show', 'hide', 'minimize', 'closed', 'quit', 'destroyed']) {
    const window = startupWindow()
    revealMainWindowOnStartup(window, () => action !== 'quit')
    window.webContents.emit('did-finish-load')
    if (action === 'destroyed') window.isDestroyed = () => true
    else window.emit(action)
    t.mock.timers.tick(1_000)
    window.emit('ready-to-show')
    assert.equal(window.shows, 0, action)
    assert.equal(window.listenerCount('ready-to-show'), 0)
  }
})

test('rapid direct-start states serialize local startup-page navigations', async () => {
  const events = []
  const releases = []
  const load = createSerializedStartupSurfaceLoader({
    load: state => new Promise((resolve) => {
      events.push(`start:${state}`)
      releases.push(() => {
        events.push(`finish:${state}`)
        resolve()
      })
    }),
  })

  const preparing = load('preparing')
  await Promise.resolve()
  const startingFull = load('starting-full')
  await Promise.resolve()
  assert.deepEqual(events, ['start:preparing'])
  releases.shift()()
  await preparing
  await Promise.resolve()
  assert.deepEqual(events, ['start:preparing', 'finish:preparing', 'start:starting-full'])
  releases.shift()()
  await startingFull
  assert.deepEqual(events, [
    'start:preparing',
    'finish:preparing',
    'start:starting-full',
    'finish:starting-full',
  ])
})

test('desktop local surfaces use canonical file URLs with encoded query values', () => {
  const localPath = resolve('DeepSeek Harness', 'startup.html')
  const url = desktopLocalSurfaceUrl(localPath, {
    query: { directState: 'starting full', omitted: undefined },
  })
  const expected = new URL(pathToFileURL(localPath))
  expected.searchParams.set('directState', 'starting full')
  assert.equal(url, expected.href)
  assert.equal(url.includes('\\'), false)
})

test('queued startup navigation is invalidated by shutdown even after recovery', async () => {
  const guard = createRuntimePresentationGuard()
  const loaded = []
  let release
  const loader = createSerializedStartupSurfaceLoader({
    capture: () => guard.capture(),
    load: state => {
      loaded.push(state)
      if (state === 'initial') return new Promise(resolve => { release = resolve })
    },
  })
  const initial = loader('initial')
  await Promise.resolve()
  await Promise.resolve()
  const stale = loader('stopping')
  guard.suspend()
  const duringQuit = loader('crashed')
  guard.resume()
  const recovered = loader('recovered')
  release()
  await Promise.all([initial, stale, duringQuit, recovered])
  assert.deepEqual(loaded, ['initial', 'recovered'])
})

test('planned Extension Dock maintenance keeps the current main surface visible', () => {
  assert.equal(runtimeStatusNeedsStartupSurface({ state: 'stopping' }, { extensionMaintenance: true }), false)
  assert.equal(runtimeStatusNeedsStartupSurface({ state: 'restarting' }, { extensionMaintenance: true }), false)
  assert.equal(runtimeStatusNeedsStartupSurface({ state: 'crashed' }, { extensionMaintenance: true }), true)
  assert.equal(runtimeStatusNeedsStartupSurface({ state: 'stopping' }), true)
  assert.equal(runtimeStatusNeedsStartupSurface({ state: 'ready' }), false)
})

test('secondary windows use an isolated non-persistent Electron session', () => {
  const preferences = secondaryWindowWebPreferences({ preload: 'desktop-preload.cjs' })
  assert.equal(SECONDARY_WINDOW_PARTITION.startsWith('persist:'), false)
  assert.deepEqual(preferences, {
    preload: 'desktop-preload.cjs',
    partition: SECONDARY_WINDOW_PARTITION,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
  })
  assert.equal('preload' in secondaryWindowWebPreferences(), false)
})

test('quit preserves windows until pending mutations and runtime shutdown complete', async () => {
  const calls = []
  let finishShutdown
  const pendingShutdown = new Promise(resolve => { finishShutdown = resolve })
  const operation = completeDesktopQuit({
    saveState: async () => calls.push('save'),
    shutdown: async () => { calls.push('shutdown'); await pendingShutdown },
    destroyWindows: () => calls.push('destroy'),
    quit: () => calls.push('quit'),
  })
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(calls, ['save', 'shutdown'])
  finishShutdown()
  await operation
  assert.deepEqual(calls, ['save', 'shutdown', 'destroy', 'quit'])
})

test('Runtime stream handlers stay registered until every renderer is gone', async () => {
  const source = await readFile(new URL('../src/electron-app.mjs', import.meta.url), 'utf8')
  const disposal = source.slice(source.indexOf('disposeResources: async () => {'), source.indexOf('let rendererIpcFinalized = false'))
  const finalization = source.slice(source.indexOf('const finalizeRendererIpc = () => {'), source.indexOf('const closeBypassReason = () => {'))
  assert.doesNotMatch(disposal, /unregisterRuntimeStreamIpc/u)
  assert.match(finalization, /unregisterRuntimeStreamIpc\.shutdown\(\)/u)
  assert.doesNotMatch(finalization, /unregisterRuntimeStreamIpc\(\)/u)
  assert.match(source, /app\.on\('quit', finalizeRendererIpc\)/u)
})

test('terminal shutdown stops updates before draining telemetry', async () => {
  const source = await readFile(new URL('../src/electron-app.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('disposeResources: async () => {')
  const disposal = source.slice(start, source.indexOf('let rendererIpcFinalized = false', start))
  const stopUpdater = disposal.indexOf('updateController?.dispose()')
  const stopTelemetry = disposal.indexOf('productTelemetry.shutdown()')
  assert.ok(stopUpdater >= 0 && stopTelemetry > stopUpdater)
})

test('failed quit keeps every window available and never claims a completed exit', async () => {
  const calls = []
  await assert.rejects(completeDesktopQuit({
    saveState: async () => calls.push('save'),
    shutdown: async () => { calls.push('shutdown'); throw new Error('pending mutation') },
    destroyWindows: () => calls.push('destroy'),
    quit: () => calls.push('quit'),
  }), /pending mutation/u)
  assert.deepEqual(calls, ['save', 'shutdown'])
})

test('quit waits for the final state barrier before destroying windows and drains finalizers before exit', async () => {
  const calls = []
  let releaseState, releaseFinalizer
  const state = new Promise(resolve => { releaseState = resolve })
  const finalizer = new Promise(resolve => { releaseFinalizer = resolve })
  const operation = completeDesktopQuit({
    saveState: async () => { calls.push('save') },
    shutdown: async () => { calls.push('shutdown') },
    prepareDestroy: async () => { calls.push('state-barrier'); await state },
    destroyWindows: () => { calls.push('destroy') },
    finalize: async () => { calls.push('finalize'); await finalizer },
    quit: () => { calls.push('quit') },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['save', 'state-barrier'])
  releaseState()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['save', 'state-barrier', 'shutdown', 'finalize'])
  releaseFinalizer()
  await operation
  assert.deepEqual(calls, ['save', 'state-barrier', 'shutdown', 'finalize', 'destroy', 'quit'])
})

test('a failed final state barrier leaves windows intact and propagates the original error', async () => {
  const calls = [], failure = new Error('final atomic rename failed')
  await assert.rejects(completeDesktopQuit({
    saveState: async () => {}, shutdown: async () => { calls.push('shutdown') },
    prepareDestroy: async () => { throw failure },
    destroyWindows: () => { calls.push('destroy') },
    finalize: async () => { calls.push('finalize') }, quit: () => { calls.push('quit') },
  }), error => error === failure)
  assert.deepEqual(calls, [])
})

test('finalizer deadline leaves windows present and never treats later I/O completion as permission to quit', async () => {
  const calls = []
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const timer = setTimeout(finish, 30)
  try {
    await assert.rejects(completeDesktopQuit({
      saveState: async () => {}, shutdown: async () => { calls.push('shutdown') },
      destroyWindows: () => { calls.push('destroy') },
      finalize: () => pending, quit: () => { calls.push('quit') },
      finalizationTimeoutMs: 1,
    }), error => error.code === 'DESKTOP_SHUTDOWN_DRAIN_PENDING')
    assert.deepEqual(calls, ['shutdown'])
    finish()
    await pending
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, ['shutdown'])
  } finally { clearTimeout(timer); finish() }
})

test('initial snapshot deadline leaves runtime and windows untouched after late I/O completion', async () => {
  const calls = []
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const timer = setTimeout(finish, 30)
  try {
    await assert.rejects(completeDesktopQuit({
      saveState: () => pending, shutdown: async () => { calls.push('shutdown') },
      destroyWindows: () => { calls.push('destroy') }, quit: () => { calls.push('quit') },
      finalizationTimeoutMs: 1,
    }), error => error.code === 'DESKTOP_SHUTDOWN_DRAIN_PENDING')
    assert.deepEqual(calls, [])
    finish(); await pending
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [])
  } finally { clearTimeout(timer); finish() }
})

test('renderer finalization is synchronous and happens after window destruction and before the final quit', async () => {
  const calls = []
  await completeDesktopQuit({
    saveState: async () => {}, shutdown: async () => {},
    finalize: async () => { calls.push('async-drained') },
    destroyWindows: () => { calls.push('destroy') },
    afterDestroy: () => { calls.push('renderer-finalized') },
    quit: () => { calls.push('quit') },
  })
  assert.deepEqual(calls, ['async-drained', 'destroy', 'renderer-finalized', 'quit'])
})

test('pending extension mutations retain their transport until they settle', async () => {
  const calls = []
  let finishMutation
  const pendingMutation = new Promise(resolve => { finishMutation = resolve })
  const operation = prepareDesktopRuntimeStop({
    quiesceExtensions: async () => { calls.push('extensions'); await pendingMutation },
    stopGateway: async () => calls.push('gateway'),
    quiesceProtocol: () => calls.push('protocol'),
    quiesceStreams: async () => calls.push('streams'),
  })
  await Promise.resolve()
  assert.deepEqual(calls, ['extensions'])
  finishMutation()
  await operation
  assert.deepEqual(calls, ['extensions', 'gateway', 'protocol', 'streams'])
})

test('mutation quiesce failure keeps the gateway and renderer transport usable', async () => {
  const calls = []
  await assert.rejects(prepareDesktopRuntimeStop({
    quiesceExtensions: async () => { calls.push('extensions'); throw new Error('mutation quiesce timeout') },
    stopGateway: async () => calls.push('gateway'),
    quiesceProtocol: () => calls.push('protocol'),
    quiesceStreams: async () => calls.push('streams'),
  }), /mutation quiesce timeout/u)
  assert.deepEqual(calls, ['extensions'])
})

test('update preparation stops the runtime without disposing the desktop surface', async () => {
  const calls = []
  const lifecycle = createDesktopShutdownLifecycle({
    saveState: async () => calls.push('save'),
    stopRuntime: async () => calls.push('stop'),
    startRuntime: async () => calls.push('start'),
    disposeResources: async () => calls.push('dispose'),
  })

  await Promise.all([lifecycle.stop(), lifecycle.stop()])
  assert.deepEqual(calls, ['save', 'stop'])
  assert.equal(lifecycle.runtimeStopped, true)
  assert.equal(lifecycle.operationsQuiesced, true)
  assert.equal(lifecycle.resourcesDisposed, false)

  assert.equal(await lifecycle.recover(), true)
  assert.deepEqual(calls, ['save', 'stop', 'start'])
  assert.equal(lifecycle.runtimeStopped, false)
  assert.equal(lifecycle.operationsQuiesced, false)

  await lifecycle.shutdown()
  assert.deepEqual(calls, ['save', 'stop', 'start', 'save', 'stop', 'dispose'])
  assert.equal(lifecycle.operationsQuiesced, true)
  assert.equal(lifecycle.resourcesDisposed, true)
})

test('desktop shutdown quiesces mutations before stopping and resumes them for recovery', async () => {
  const calls = []
  const lifecycle = createDesktopShutdownLifecycle({
    prepareStop: async () => calls.push('quiesce'),
    saveState: async () => calls.push('save'),
    stopRuntime: async () => calls.push('stop'),
    resumeOperations: async () => calls.push('resume'),
    startRuntime: async () => calls.push('start'),
    disposeResources: async () => calls.push('dispose'),
  })

  await lifecycle.stop()
  assert.deepEqual(calls, ['quiesce', 'save', 'stop'])
  assert.equal(lifecycle.operationsQuiesced, true)
  assert.equal(await lifecycle.recover(), true)
  assert.deepEqual(calls, ['quiesce', 'save', 'stop', 'resume', 'start'])
  assert.equal(lifecycle.operationsQuiesced, false)
})

test('a disposed desktop lifecycle cannot restart after an update error', async () => {
  let starts = 0
  const lifecycle = createDesktopShutdownLifecycle({
    saveState: async () => {},
    stopRuntime: async () => {},
    startRuntime: async () => { starts += 1 },
    disposeResources: async () => {},
  })
  await lifecycle.shutdown()
  assert.equal(await lifecycle.recover(), false)
  assert.equal(starts, 0)
})

test('a failed runtime stop leaves shutdown retryable and never claims success', async () => {
  let attempts = 0
  const logs = []
  const lifecycle = createDesktopShutdownLifecycle({
    saveState: async () => {},
    stopRuntime: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('runtime process is still locked')
    },
    startRuntime: async () => {},
    disposeResources: async () => {},
    log: async (message) => logs.push(message),
  })

  await assert.rejects(lifecycle.shutdown(), /still locked/u)
  assert.equal(lifecycle.runtimeStopped, false)
  assert.equal(lifecycle.resourcesDisposed, false)
  assert.deepEqual(logs, ['runtime process is still locked'])

  await lifecycle.shutdown()
  assert.equal(attempts, 2)
  assert.equal(lifecycle.runtimeStopped, true)
  assert.equal(lifecycle.resourcesDisposed, true)
})

test('recovery does not start a replacement runtime when the old runtime cannot stop', async () => {
  let starts = 0
  const lifecycle = createDesktopShutdownLifecycle({
    saveState: async () => {},
    stopRuntime: async () => { throw new Error('stop failed') },
    startRuntime: async () => { starts += 1 },
    disposeResources: async () => {},
  })

  assert.equal(await lifecycle.recover(), false)
  assert.equal(lifecycle.runtimeStopped, false)
  assert.equal(starts, 0)
})

test('legacy v1 skin selections migrate before the official runtime resolves its boot graph', { timeout: 240_000 }, async () => {
  for (const { skinId, expectedActive } of [
    { skinId: 'xp', expectedActive: 'xp' },
    { skinId: 'qq98', expectedActive: 'blue-fantasy' },
  ]) {
    const root = await mkdtemp(join(tmpdir(), `dsh-desktop-legacy-skin-${skinId}-`))
    const logs = new BoundedLogStore({ directory: join(root, 'logs') })
    let controller
    try {
      const profileDir = join(root, 'profiles', 'desktop')
      await mkdir(profileDir, { recursive: true })
      await writeFile(join(profileDir, 'cordis.patch.yml'), legacySkinPatch(skinId), 'utf8')

      await afterPack.restoreAllBundledSkinAssets(join(import.meta.dirname, '..', 'node_modules'))
      await ensureDesktopProfile({ dshHome: root })

      const migratedPatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
      assert.doesNotMatch(migratedPatch, /dsh-skin managed/u)
      assert.doesNotMatch(migratedPatch, new RegExp(`dsh-client-ui-skin-${skinId}`, 'u'))

      const activeState = await readJsonIfPresent(join(root, 'skin-center-active.json'))
      if (skinId === 'qq98') {
        assert.notEqual(activeState?.active, skinId)
        const retired = await readJsonIfPresent(join(profileDir, '.dsh-desktop-retired-skin.json'))
        assert.equal(retired?.skinId, skinId)
      } else {
        assert.deepEqual(activeState, { active: expectedActive })
        assert.equal(
          await readJsonIfPresent(join(profileDir, '.dsh-desktop-retired-skin.json')),
          undefined,
        )
      }

      controller = new DshRuntimeController({
        cliPath: resolveDshCliPath(),
        cwd: process.cwd(),
        dshHome: root,
        logStore: logs,
        startupTimeoutMs: 120_000,
      })
      const url = await controller.start()
      const runtimeFetch = await createAuthenticatedRuntimeFetch(url)
      const response = await runtimeFetch('/', { signal: AbortSignal.timeout(5_000) })
      assert.equal(response.ok, true)
      assert.match(await response.text(), /__DSH_BOOT__/)

      const activeResponse = await runtimeFetch('/api/skin-center/v2/active', {
        signal: AbortSignal.timeout(5_000),
      })
      assert.equal(activeResponse.ok, true)
      const activePayload = await activeResponse.json()
      assert.equal(activePayload.ok, true)
      assert.equal(activePayload.active, expectedActive)
      assert.equal(controller.status.state, 'ready')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `${skinId} legacy skin migration failed: ${message}\nRecent runtime log:\n${await logs.tail(80)}`,
        { cause: error },
      )
    } finally {
      try { await controller?.stop() } finally { await logs.close() }
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
})

test('official DSH host serves the complete desktop profile', { timeout: 360_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-desktop-runtime-'))
  const logs = new BoundedLogStore({ directory: join(root, 'logs') })
  let controller
  let browser
  let runtimePage
  const browserErrors = []
  const browserConsole = []
  const resourceEvents = []
  try {
    await afterPack.restoreAllBundledSkinAssets(join(import.meta.dirname, '..', 'node_modules'))
    await writeFile(join(root, 'settings.yaml'), 'particle-theme:\n  enabled: true\n')
    await writeFile(join(root, 'skin-center-active.json'), JSON.stringify({ active: 'blue-fantasy', initialized: true }))
    await ensureDesktopProfile({ dshHome: root })
    controller = new DshRuntimeController({
      cliPath: resolveDshCliPath(),
      cwd: process.cwd(),
      dshHome: root,
      logStore: logs,
      startupTimeoutMs: 120_000,
    })
    let url = await controller.start()
    let runtimeFetch = await createAuthenticatedRuntimeFetch(url)
    const response = await runtimeFetch('/', { signal: AbortSignal.timeout(5_000) })
    assert.equal(response.ok, true)
    assert.match(await response.text(), /__DSH_BOOT__/)

    const particleSettingsResponse = await runtimeFetch('/api/dsh-web-ui-settings/describe', {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(particleSettingsResponse.ok, true, 'particle settings bridge was not served')
    const particleSettings = await particleSettingsResponse.json()
    assert.equal(particleSettings.ok, true)
    const namespaces = new Set(particleSettings.value.namespaces.map((entry) => entry.ns))
    for (const namespace of WEB_UI_SETTINGS_NAMESPACES) {
      assert.equal(namespaces.has(namespace), true, `settings namespace ${namespace} is hidden; available: ${[...namespaces].join(', ')}`)
    }
    const skinBackground = particleSettings.value.namespaces.find(entry => entry.ns === 'ui-skin-center')
    assert.equal(typeof skinBackground?.value?.['skin-background']?.backgroundOpacity, 'number', 'skin background form is missing its opacity setting')
    assert.equal(typeof skinBackground?.value?.['skin-wallpaper'], 'object', 'skin wallpaper form is missing')
    const particleNamespace = particleSettings.value.namespaces.find(entry => entry.ns === 'particle-theme')
    assert.equal(
      particleNamespace?.value?.enabled,
      true,
      `particle-theme is not exposed through the settings bridge: ${JSON.stringify(particleSettings)}`,
    )
    const particleDisableResponse = await runtimeFetch('/api/dsh-web-ui-settings/mutate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ns: 'particle-theme',
        ops: [{ op: 'set', path: ['enabled'], value: false }],
        expectedRevision: particleNamespace.revision,
      }),
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(particleDisableResponse.ok, true)
    const particleDisabled = await particleDisableResponse.json()
    assert.equal(particleDisabled.ok, true)
    assert.equal(particleDisabled.value.value.enabled, false, 'particle-theme toggle did not persist')
    const particleEnableResponse = await runtimeFetch('/api/dsh-web-ui-settings/mutate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ns: 'particle-theme',
        ops: [{ op: 'set', path: ['enabled'], value: true }],
        expectedRevision: particleDisabled.value.revision,
      }),
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(particleEnableResponse.ok, true)
    const particleEnabled = await particleEnableResponse.json()
    assert.equal(particleEnabled.ok, true)
    assert.equal(particleEnabled.value.value.enabled, true, 'particle-theme toggle did not restore')

    const taskBoardUrl = '/api/dsh-task-board/tasks'
    const taskBoardInitial = await runtimeFetch(taskBoardUrl, { signal: AbortSignal.timeout(5_000) })
    const initialLedgerText = await taskBoardInitial.text()
    assert.equal(taskBoardInitial.ok, true, `Task Board HostStore was not served: ${taskBoardInitial.status} ${initialLedgerText}`)
    const initialLedger = JSON.parse(initialLedgerText)
    assert.equal(initialLedger.schemaVersion, 2)
    assert.equal(initialLedger.revision, 0)
    assert.equal(typeof initialLedger.updatedAt, 'number')
    assert.deepEqual(initialLedger.tasks, [])
    const savedTask = {
      id: 'desktop-runtime-task',
      title: 'Runtime HostStore verification',
      description: '',
      prompt: 'verify',
      status: 'todo',
      createdAt: 1,
      updatedAt: 1,
      executions: [],
    }
    const taskBoardWrite = await runtimeFetch(taskBoardUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tasks: [savedTask] }),
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(taskBoardWrite.ok, true, 'Task Board HostStore write failed')
    const writtenLedger = await taskBoardWrite.json()
    assert.equal(writtenLedger.revision, 1)
    assert.deepEqual(writtenLedger.tasks, [savedTask])
    const persistedTaskBoard = JSON.parse(await readFile(
      join(root, 'profiles', 'desktop', 'state', 'task-board', 'tasks-v2.json'),
      'utf8',
    ))
    assert.equal(persistedTaskBoard.schemaVersion, 2)
    assert.deepEqual(persistedTaskBoard.tasks, [savedTask])

    const originalPort = Number(new URL(url).port)
    const replacementPort = await availableLoopbackPort(originalPort)
    await controller.stop()
    controller = new DshRuntimeController({
      cliPath: resolveDshCliPath(),
      cwd: process.cwd(),
      dshHome: root,
      logStore: logs,
      preferredPort: replacementPort,
      startupTimeoutMs: 120_000,
    })
    url = await controller.start()
    runtimeFetch = await createAuthenticatedRuntimeFetch(url)
    assert.equal(Number(new URL(url).port), replacementPort)
    assert.notEqual(replacementPort, originalPort)
    const restartedTaskBoard = await runtimeFetch('/api/dsh-task-board/tasks', {
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(restartedTaskBoard.ok, true, 'Task Board HostStore was not restored after a port-changing restart')
    assert.deepEqual((await restartedTaskBoard.json()).tasks, [savedTask])

    const unicodeWorkspacePath = join(root, '模拟 D 盘', '中文名字d')
    await mkdir(unicodeWorkspacePath, { recursive: true })
    const callRuntime = async (method, payload) => {
      const endpoint = method.replace('.', '/')
      const apiResponse = await runtimeFetch(`/api/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: `desktop-runtime-${method}`,
          method: endpoint,
          payload: { args: { request: payload } },
        }),
        signal: AbortSignal.timeout(10_000),
      })
      assert.equal(apiResponse.ok, true, `${method} returned HTTP ${apiResponse.status}`)
      return apiResponse.json()
    }
    const workspaceCreated = await callRuntime('workspace.create', { path: unicodeWorkspacePath })
    assert.equal(workspaceCreated.result.ok, true, JSON.stringify(workspaceCreated.result))
    const workspaceId = workspaceCreated.result.value.workspace.workspaceId
    assert.equal(typeof workspaceId, 'string')
    const sessionCreated = await callRuntime('session.create', { workspaceId })
    assert.equal(sessionCreated.result.ok, true, JSON.stringify(sessionCreated.result))
    assert.equal(controller.status.state, 'ready', 'Unicode workspace creation crashed the runtime')

    for (const path of ['/api/pet/state', '/pet/whale/pet.json', '/pet/whale/spritesheet.webp']) {
      const asset = await runtimeFetch(path, { signal: AbortSignal.timeout(5_000) })
      assert.equal(asset.ok, true, `${path} was not served`)
    }
    const petsResponse = await runtimeFetch('/api/pet/pets', { signal: AbortSignal.timeout(5_000) })
    assert.equal(petsResponse.ok, true, 'pet registry was not served')
    const pets = await petsResponse.json()
    const whaleGirl = pets.find((pet) => pet.id === 'whale-girl')
    assert.equal(whaleGirl?.displayName, '鲸鱼娘（原版）')
    for (const path of [whaleGirl.manifestUrl, whaleGirl.atlasUrl]) {
      const asset = await runtimeFetch(path, { signal: AbortSignal.timeout(5_000) })
      assert.equal(asset.ok, true, `${path} was not served`)
    }
    const skinCatalogResponse = await runtimeFetch('/api/skin-center/v2/catalog', {
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(skinCatalogResponse.ok, true, 'Skin Center v2 catalog was not served')
    const skinCatalog = await skinCatalogResponse.json()
    assert.equal(skinCatalog.ok, true)
    const catalogSkinIds = skinCatalog.skins.map((entry) => entry.manifest.id).toSorted()
    assert.deepEqual(catalogSkinIds, BUILTIN_SKIN_IDS)
    for (const entry of skinCatalog.skins) {
      assert.equal(entry.origin, 'builtin')
      assert.equal(entry.manifest.skinManifestVersion, 2)
      assert.equal(typeof entry.manifest.contributes?.stylesheet, 'string')
    }
    const initialSkinStateResponse = await runtimeFetch('/api/skin-center/v2/active', {
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(initialSkinStateResponse.ok, true)
    assert.deepEqual(await initialSkinStateResponse.json(), { ok: true, active: 'blue-fantasy', background: null })
    for (const skinId of BUILTIN_SKIN_IDS) {
      const stylesheet = await runtimeFetch(`/api/skin-center/v2/skins/${skinId}/stylesheet`, {
        signal: AbortSignal.timeout(5_000),
      })
      assert.equal(stylesheet.ok, true, `${skinId} Skin Center stylesheet was not served`)
    }
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ locale: 'en-US' })
    runtimePage = page
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => {
      if (browserConsole.length < 64) browserConsole.push({ type: message.type(), text: sanitizeLogLine(message.text()).slice(0, 1_000) })
      if (message.type() === 'error') browserErrors.push(message.text())
    })
    const navigationStarted = Date.now()
    const recordResource = (request, state, status) => {
      const pathname = new URL(request.url()).pathname
      if (resourceEvents.length >= 160 || !/\.(?:js|css)$|\/(?:plugins|modules|describe)(?:\/|$)/u.test(pathname)) return
      resourceEvents.push({ ms: Date.now() - navigationStarted, pathname, state, status })
    }
    page.on('request', request => recordResource(request, 'requested'))
    page.on('requestfinished', request => recordResource(request, 'finished'))
    page.on('requestfailed', request => recordResource(request, 'failed', request.failure()?.errorText))
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    // This scenario exercises the retained original companion explicitly;
    // new-user defaults select the full-body companion in a separate gate.
    await useOriginalPetForTest(page)
    const continueButton = page.getByRole('button', { name: /^(?:继续|Continue)$/u })
    try {
      await continueButton.waitFor({ state: 'visible', timeout: 5_000 })
      await continueButton.click()
    } catch {
      // Existing profiles may already have completed onboarding.
    }
    await page.locator('[data-pet-dock]').waitFor({ state: 'attached', timeout: 10_000 })
    await page.locator('style[data-plugin-css="reasoning-slider"]').waitFor({ state: 'attached', timeout: 10_000 })
    await page.getByRole('button', { name: /^(?:鲸鱼娘（原版）|whale girl)$/u }).waitFor({ state: 'visible', timeout: 10_000 })
    await dismissRuntimeOnboarding(page)
    const settingsButton = page.getByRole('button', { name: /^(?:设置|Settings)$/u })
    if (await settingsButton.count() === 0) {
      const accountMenu = page.getByRole('button', { name: /^(?:账号菜单|Account menu)$/u })
      assert.equal(await accountMenu.count(), 1, 'the native account menu must expose the official settings entry')
      await accountMenu.click()
      await page.getByRole('menuitem', { name: /^(?:设置|Settings)$/u }).click()
    } else {
      await settingsButton.first().click()
    }
    await page.locator('[role="dialog"]:visible').last().waitFor({ state: 'visible', timeout: 10_000 })
    assert.equal(
      await page.getByRole('button', { name: /^(?:插件市场|Plugin Market)$/u }).count(),
      0,
      'retired Runtime market entry must not remain mounted',
    )

    const applySkin = await runtimeFetch('/api/skin-center/v2/active', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: 'xp' }),
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(applySkin.ok, true)
    assert.deepEqual(await applySkin.json(), { ok: true, active: 'xp', background: null })
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'skin-center-active.json'), 'utf8')),
      { active: 'xp', initialized: true },
    )
    const selectedSkinStateResponse = await runtimeFetch('/api/skin-center/v2/active', {
      signal: AbortSignal.timeout(5_000),
    })
    assert.deepEqual(await selectedSkinStateResponse.json(), { ok: true, active: 'xp', background: null })
    const selectedSkinPage = await runtimeFetch('/', { signal: AbortSignal.timeout(5_000) })
    assert.equal(selectedSkinPage.ok, true)
    const selectedSkinHtml = await selectedSkinPage.text()
    assert.match(selectedSkinHtml, /<html[^>]*\sdata-dsh-skin="xp"/u)
    assert.match(
      selectedSkinHtml,
      /\/api\/skin-center\/v2\/skins\/xp\/stylesheet/u,
    )
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('html[data-dsh-skin="xp"]').waitFor({ state: 'attached', timeout: 10_000 })
    assert.equal(await page.locator('html').getAttribute('data-dsh-skin'), 'xp')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const renderer = await runtimePage?.evaluate(() => ({
      readyState: document.readyState,
      petRoots: document.querySelectorAll('[data-dsh-pet-root]').length,
      frames: document.querySelectorAll('[data-dsh-frame]').length,
      body: document.body.innerText.slice(0, 500),
      externalScripts: [...document.scripts].filter(script => script.src).map(script => new URL(script.src).pathname).slice(-12),
      resources: performance.getEntriesByType('resource').filter(entry => ['script', 'link', 'fetch'].includes(entry.initiatorType))
        .slice(-20).map(entry => ({ pathname: new URL(entry.name).pathname, duration: entry.duration, bytes: entry.transferSize })),
    })).catch(() => undefined)
    throw new Error(`${message}\nRenderer diagnostics: ${JSON.stringify({ renderer, browserErrors: browserErrors.slice(-12), browserConsole, resourceEvents })}\nRecent runtime log:\n${await logs.tail(80)}`, { cause: error })
  } finally {
    try {
      await browser?.close()
    } finally {
      try { await controller?.stop() } finally { await logs.close() }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
