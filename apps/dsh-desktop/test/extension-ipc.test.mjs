import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'

import { PluginStagingManager } from '../src/extensions/plugin-staging.mjs'
import { createCommunityMarketService } from '../src/extensions/community-market.mjs'
import { migrateLegacyRuntimeIntegrity } from '../src/runtime-integrity-audit.mjs'
import { registerExtensionIpc } from '../src/extension-ipc.mjs'
import { ControlCenterStore } from '../src/control-center.mjs'
import { DESKTOP_ERROR_CODES } from '../src/desktop-contract.mjs'
import { DesktopSurfaceRegistry } from '../src/desktop-surfaces.mjs'
import { resolveExternalPluginSource } from '../src/external-plugin-source.mjs'
import { WebProfileMigrationService } from '../src/profile-migration.mjs'
import { PresetService } from '../src/presets/preset-service.mjs'
import * as desktopProfile from '../src/profile.mjs'

test('Growth shortcut is opt-in, shared by owner settings views, and survives a Desktop restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-growth-shortcut-ipc-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ipcMain = new FakeIpcMain()
  const surfaceRegistry = new DesktopSurfaceRegistry()
  const ownerFrame = { url: 'dsh-runtime://app/' }
  const dockFrame = { url: 'dsh-runtime://app/?desktop-dock-setting=personal-prompt' }
  const notices = []
  const owner = { mainFrame: ownerFrame, send: channel => notices.push([channel, 'owner']) }
  const dock = { mainFrame: dockFrame, send: channel => notices.push([channel, 'dock']) }
  surfaceRegistry.register(owner, 'main')
  const start = dshHome => registerExtensionIpc({
    ipcMain, surfaceRegistry, isDockSettingsSender: sender => sender === dock,
    dialog: {}, shell: {}, getWindow: () => undefined, pluginManager: {},
    controller: { status: { state: 'ready', url: 'dsh-runtime://app/' } },
    ensureProfile: async () => {}, dshHome, qqBotBinding: new EventEmitter(), pluginRecovery: new EventEmitter(),
  })
  const getChannel = 'desktop:growth-shortcut-get'
  const setChannel = 'desktop:growth-shortcut-set'
  const home = join(root, 'owner')
  let stop = start(home)
  const ownerEvent = { sender: owner, senderFrame: ownerFrame }
  const dockEvent = { sender: dock, senderFrame: dockFrame }
  try {
    const get = ipcMain.handlers.get(getChannel)
    const set = ipcMain.handlers.get(setChannel)
    assert.equal(typeof get, 'function')
    assert.equal(typeof set, 'function')
    assert.equal(await get(ownerEvent), false)
    assert.equal(await get(dockEvent), false)
    assert.equal(await set(dockEvent, true), true)
    assert.equal(await get(ownerEvent), true)
    assert.deepEqual(notices, [['desktop:growth-shortcut-changed', 'owner'], ['desktop:growth-shortcut-changed', 'dock']])
    await assert.rejects(set({ sender: { mainFrame: ownerFrame }, senderFrame: ownerFrame }, false), error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED)
    await assert.rejects(set({ sender: owner, senderFrame: { ...ownerFrame } }, false), error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED)
    ownerFrame.url = 'http://127.0.0.1:9000/'
    await assert.rejects(set(ownerEvent, false), error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED)
    ownerFrame.url = 'dsh-runtime://app/'
    await assert.rejects(set(dockEvent, 'false'), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    assert.equal(await get(ownerEvent), true)

    await stop()
    stop = start(join(root, 'other-owner'))
    assert.equal(await ipcMain.handlers.get(getChannel)(ownerEvent), false)

    await stop()
    stop = start(home)
    assert.equal(await ipcMain.handlers.get(getChannel)(ownerEvent), true)
    assert.equal(await ipcMain.handlers.get(setChannel)(ownerEvent, false), false)
    assert.equal(await ipcMain.handlers.get(getChannel)(dockEvent), false)
  } finally {
    await stop()
  }
})

test('Dock-only Agent WSL permission requires explicit confirmation before always-allow', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-agent-shell-ipc-'))
  const ipcMain = new FakeIpcMain()
  const decisions = [0, 1]
  const unregister = registerExtensionIpc({
    ipcMain,
    isDockSettingsSender: sender => sender === ipcMain.sender,
    dialog: { showMessageBox: async () => ({ response: decisions.shift() }) },
    shell: {}, getWindow: () => undefined,
    pluginManager: {}, controller: {}, ensureProfile: async () => {},
    projectRoot: dshHome, dshHome,
    qqBotBinding: new EventEmitter(), pluginRecovery: new EventEmitter(),
  })
  try {
    const get = ipcMain.handlers.get('dock-settings:agent-shell-policy-get')
    const set = ipcMain.handlers.get('dock-settings:agent-shell-policy-set')
    assert.deepEqual(await get(), { mode: 'ask', valid: true })
    await assert.rejects(get({ sender: {} }), error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED)
    assert.deepEqual(await set(undefined, 'allow'), { mode: 'ask', valid: true })
    assert.deepEqual(await set(undefined, 'allow'), { mode: 'allow', valid: true })
    assert.deepEqual(await set(undefined, 'off'), { mode: 'off', valid: true })
    await assert.rejects(set(undefined, 'unexpected'), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    const permissionPath = join(dshHome, 'desktop-agent-shell.json')
    await rm(permissionPath)
    await mkdir(permissionPath)
    await assert.rejects(set(undefined, 'ask'), error => {
      assert.match(error.message, /Agent 终端权限保存失败（(?:EACCES|EPERM|EBUSY|EISDIR|UNKNOWN)）/u)
      assert.equal(error.message.includes(dshHome), false)
      return true
    })
    assert.deepEqual(await get(), { mode: 'off', valid: false })
    await rm(permissionPath, { recursive: true })
    assert.deepEqual(await set(undefined, 'off'), { mode: 'off', valid: true })
  } finally {
    unregister()
    await rm(dshHome, { recursive: true, force: true })
  }
})

class FakeIpcMain {
  handlers = new Map()
  sender = {}
  surfaceRegistry = {
    assert: (sender, surface) => {
      assert.equal(sender, this.sender)
      assert.equal(surface, 'extensions')
      return surface
    },
  }

  removeHandler(channel) {
    this.handlers.delete(channel)
  }

  handle(channel, handler) {
    this.handlers.set(channel, (...values) => {
      if (values.length === 0) return handler({ sender: this.sender })
      if (values[0] === undefined) values[0] = { sender: this.sender }
      return handler(...values)
    })
  }
}

test('skill market activation requires native confirmation and rejects extra renderer arguments', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-market-ipc-'))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  await mkdir(profileDir, { recursive: true })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = '- insert:\n    - id: dsh-agent-plugins-market\n      name: dsh-agent-plugins-market\n      disabled: true\n'
  await writeFile(patchPath, original)
  const ipcMain = new FakeIpcMain()
  const prompts = []
  const decisions = [1, 0]
  const runtime = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showMessageBox: async (_window, options) => { prompts.push(options); return { response: decisions.shift() } } },
    shell: {}, getWindow: () => undefined, pluginManager: { profileDir },
    controller: { stop: async () => { runtime.push('stop') }, start: async () => { runtime.push('start') },
      fetch: async url => {
        assert.equal(new URL(url).pathname, '/api/agent-plugins/progress')
        return Response.json({ active: false })
      } },
    ensureProfile: async () => {}, projectRoot: dshHome, dshHome, qqBotBinding,
    pluginRecovery: new EventEmitter(),
  })
  try {
    const describe = ipcMain.handlers.get('extensions:skill-market-status')
    const activate = ipcMain.handlers.get('extensions:skill-market-activate')
    assert.equal(typeof describe, 'function')
    assert.equal(typeof activate, 'function')
    const status = await describe()
    await assert.rejects(activate(undefined, { expectedRevision: status.revision, confirmed: true }), /argument|field/iu)
    assert.equal(prompts.length, 0)
    const cancelled = await activate(undefined, { expectedRevision: status.revision })
    assert.equal(cancelled.canceled, true)
    assert.equal(await readFile(patchPath, 'utf8'), original)
    assert.deepEqual(runtime, [])
    assert.match(prompts[0].detail, /MCP|Hooks/u)
    assert.match(prompts[0].detail, /agents/u)
    assert.equal(prompts[0].cancelId, 1)
    assert.equal(prompts[0].defaultId, 1)
    const enabled = await activate(undefined, { expectedRevision: status.revision })
    assert.equal(enabled.enabled, true)
    assert.deepEqual(runtime, ['stop', 'start'])
    assert.equal((await describe()).enabled, true)
  } finally {
    await unregister()
    await rm(dshHome, { recursive: true, force: true })
  }
})

function stagedFullAccessManager(apply) {
  return {
    prepareFullAccessExternal: async (descriptor) => ({
      descriptor,
      staging: { cancel: async () => true },
    }),
    applyPreparedFullAccessExternal: async (prepared) => apply(prepared.descriptor),
  }
}

test('official install is main-frame only and stages the exact version with the requested enablement', async () => {
  const ipcMain = new FakeIpcMain()
  const surfaces = new DesktopSurfaceRegistry()
  const senderFrame = { url: 'dsh-runtime://app/' }
  const sender = { mainFrame: senderFrame }
  surfaces.register(sender, 'main')
  const event = { sender, senderFrame }
  const calls = []
  const notices = []
  const qqBotBinding = Object.assign(new EventEmitter(), { status: () => ({ bound: false }) })
  const unregister = registerExtensionIpc({
    ipcMain, surfaceRegistry: surfaces, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {
      prepare: async (spec, options) => { calls.push(['prepare', spec, options.enabled]); return { spec } },
      applyPrepared: async () => ({ result: { version: '1.0.0' }, commit: async () => true, rollback: async () => true }),
    },
    controller: { stop: async () => { calls.push(['stop']) }, start: async () => { calls.push(['start']) } },
    ensureProfile: async () => {}, dshHome: tmpdir(), qqBotBinding, pluginRecovery: {},
    captureNativePluginView: () => notice => { notices.push(notice) },
  })
  try {
    const mutate = ipcMain.handlers.get('desktop:native-plugin-mutation')
    const install = { method: 'pluginManager/installBundle', args: { spec: 'test-native-plugin', options: {
      enabled: false, expected: { name: 'test-native-plugin', version: '1.0.0' },
    } } }
    await assert.rejects(mutate({ sender, senderFrame: { url: senderFrame.url } }, install), /primary Runtime/u)
    const rejected = await mutate(event, { ...install, args: { spec: 'github:example/plugin' } })
    assert.match(rejected.value.error.diagnostic, /插件维护/u)
    assert.deepEqual(calls, [])
    const applied = await mutate(event, install)
    assert.equal(applied.value.application, 'applied', applied.value.error?.diagnostic)
    assert.equal(applied.value.version, '1.0.0')
    assert.equal(applied.value.enabled, false)
    assert.deepEqual(calls, [['prepare', 'test-native-plugin@1.0.0', false], ['stop'], ['start']])
    assert.deepEqual(notices, [{ name: 'test-native-plugin', applied: true }])
  } finally { await unregister() }
})

function stagedRemovalManager(apply) {
  return {
    prepareRemoval: async (name) => ({
      name,
      staging: { cancel: async () => true },
    }),
    applyPreparedRemoval: async (prepared) => {
      const value = await apply(prepared.name)
      if (typeof value?.commit === 'function' && typeof value?.rollback === 'function') return value
      return {
        result: value,
        commit: async () => true,
        rollback: async () => true,
      }
    },
  }
}

test('extension IPC rejects a registered main renderer before sensitive work', async () => {
  const handlers = new Map()
  const ipcMain = {
    handle: (channel, handler) => handlers.set(channel, handler),
    removeHandler: (channel) => handlers.delete(channel),
  }
  const surfaceRegistry = new DesktopSurfaceRegistry()
  const mainSender = {}
  surfaceRegistry.register(mainSender, 'main')
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const inventory = assert.fail
  const unregister = registerExtensionIpc({
    ipcMain,
    surfaceRegistry,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: { inventory },
    controller: {},
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    pluginRecovery: new EventEmitter(),
  })
  await assert.rejects(
    handlers.get('extensions:list')({ sender: mainSender }),
    (error) => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED,
  )
  await assert.rejects(
    handlers.get('extensions:settings-select')({ sender: mainSender }, 'memory'),
    (error) => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED,
  )
  unregister()
})

test('Dock settings IPC accepts only fixed page ids and a close request', async () => {
  const ipcMain = new FakeIpcMain()
  const selected = []
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {}, controller: {}, ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh',
    qqBotBinding: new EventEmitter(), pluginRecovery: new EventEmitter(),
    selectDockSetting: async id => { selected.push(id) },
  })
  try {
    const select = ipcMain.handlers.get('extensions:settings-select')
    for (const id of ['value-mode', 'personal-prompt', 'memory', 'particle-theme', 'describe-image', null]) await select(undefined, id)
    assert.equal(selected.length, 6)
    for (const id of ['https://example.com', '../memory', {}, undefined]) {
      await assert.rejects(select(undefined, id), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    }
    assert.equal(selected.length, 6)
  } finally { unregister() }
})
test('Dock plugin configuration navigation forwards an exact package target without granting file access', async () => {
  const ipcMain = new FakeIpcMain()
  const selected = []
  const copied = []
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {}, controller: {}, ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh',
    qqBotBinding: new EventEmitter(), pluginRecovery: new EventEmitter(),
    writeClipboardText: async text => { copied.push(text); return true },
    selectDockSetting: async (...args) => { selected.push(args) },
  })
  try {
    const select = ipcMain.handlers.get('extensions:settings-select')
    await select(undefined, 'plugin-options', 'dsh-free-search')
    assert.deepEqual(selected, [['plugin-options', 'dsh-free-search']])
    for (const [id, plugin] of [['memory', 'dsh-free-search'], ['plugin-options', '../config'], ['plugin-options', {}]]) {
      await assert.rejects(select(undefined, id, plugin), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    }
    assert.equal(selected.length, 1)
    const copy = ipcMain.handlers.get('extensions:clipboard-write')
    assert.equal(await copy(undefined, 'diagnostic text'), true)
    assert.deepEqual(copied, ['diagnostic text'])
    await assert.rejects(copy(undefined, ''), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    await assert.rejects(copy(undefined, 'x'.repeat(64 * 1024 + 1)), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    assert.deepEqual(copied, ['diagnostic text'])

  } finally { unregister() }
})

test('plugin settings navigation accepts only an installed community package', async () => {
  const ipcMain = new FakeIpcMain()
  const opened = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false, binding: false, pending: false })
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: { inventory: async () => [
      { name: '@deepseek-ai/dsh-base', builtIn: true },
      { name: 'dsh-free-search', builtIn: false },
    ] },
    controller: {}, ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh',
    qqBotBinding,
    openPluginSettings: async name => { opened.push(name); return true },
  })
  try {
    const open = ipcMain.handlers.get('extensions:plugin-settings-open')
    assert.deepEqual(await open(undefined, 'dsh-free-search'), { opened: true })
    assert.deepEqual(opened, ['dsh-free-search'])
    await assert.rejects(open(undefined, '@deepseek-ai/dsh-base'), /installed plugin is unavailable/u)
    await assert.rejects(open(undefined, '../unsafe'), /installed plugin is unavailable/u)
    assert.deepEqual(opened, ['dsh-free-search'])
  } finally { unregister() }
})
test('extension IPC exposes only renderer-safe QQ Bot state and forwards lifecycle events', async () => {
  const ipcMain = new FakeIpcMain()
  const sent = []
  const opened = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: true, binding: false, pending: false, appId: '12*****89' })
  qqBotBinding.start = () => ({ bound: false, binding: true, pending: false })
  qqBotBinding.cancel = () => ({ bound: false, binding: false, pending: false })
  qqBotBinding.unbind = async () => ({ bound: false, binding: false, pending: false })
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: { openExternal: async (url) => { opened.push(url); return '' } },
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    pluginManager: {},
    controller: {},
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-status')(), {
    bound: true,
    binding: false,
    pending: false,
    appId: '12*****89',
  })
  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-bind')(), { bound: false, binding: true, pending: false })
  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-cancel')(), { bound: false, binding: false, pending: false })
  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-unbind')(), { bound: false, binding: false, pending: false })

  qqBotBinding.emit('event', { type: 'qr', status: { binding: true, qrImage: 'data:image/png;base64,abc' } })
  assert.deepEqual(sent, [[
    'extensions:qqbot-event',
    { type: 'qr', status: { binding: true, qrImage: 'data:image/png;base64,abc' } },
  ]])
  assert.equal(JSON.stringify(sent).includes('appSecret'), false)
  await ipcMain.handlers.get('extensions:community-open')(undefined, 'dsh-taffy-pet')
  assert.deepEqual(opened, ['https://github.com/zq123123667/dsh-taffy-pet'])
  await assert.rejects(
    ipcMain.handlers.get('extensions:community-open')(undefined, 'https://example.com'),
    /community plugin identifier/u,
  )

  unregister()
  assert.equal(ipcMain.handlers.has('extensions:community-open'), false)
  assert.equal(ipcMain.handlers.has('extensions:qqbot-bind'), false)
  assert.equal(qqBotBinding.listenerCount('event'), 0)
})

test('Agent Team switch restarts Runtime and returns the persisted feature state', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  let enabled = false
  const lifecycle = []
  const telemetry = []
  const agentTeamFeature = {
    status: async () => ({ available: true, enabled, version: '0.1.5-rc.2' }),
    confirmChoice: async next => enabled === next,
    beginChange: async next => {
      const previous = enabled
      enabled = next
      return { rollback() { enabled = previous }, commit() {} }
    },
  }
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {},
    controller: {
      stop: async () => { lifecycle.push('stop') },
      start: async () => { lifecycle.push('start') },
    },
    ensureProfile: async () => { lifecycle.push('ensure') },
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding, agentTeamFeature,
    isDockSettingsSender: sender => sender === ipcMain.sender,
    recordFeatureEvent: event => { telemetry.push(event); throw new Error('telemetry unavailable') },
  })
  try {
    await assert.rejects(
      ipcMain.handlers.get('dock-settings:agent-team-status')({ sender: {} }),
      error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED,
    )
    assert.deepEqual(await ipcMain.handlers.get('dock-settings:agent-team-status')(), {
      available: true, enabled: false, version: '0.1.5-rc.2',
    })
    assert.deepEqual(await ipcMain.handlers.get('dock-settings:agent-team-set')(undefined, true), {
      available: true, enabled: true, version: '0.1.5-rc.2',
    })
    assert.deepEqual(lifecycle, ['stop', 'ensure', 'start'])
    assert.deepEqual(telemetry, [{ feature: 'agent-team', outcome: 'succeeded', detail: 'enable' }])
    await assert.rejects(
      ipcMain.handlers.get('dock-settings:agent-team-set')(undefined, 'true'),
      /enabled state must be a boolean/u,
    )
  } finally { await unregister() }
})

test('Computer Use switch publishes terminal restart phases and returns persisted state', async () => {
  const ipcMain = new FakeIpcMain()
  const progress = []
  ipcMain.sender = { send: (channel, value) => progress.push([channel, value]) }
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  let enabled = false
  const controlCenterFeature = {
    status: async () => ({
      browser: { enabled: false, provider: 'playwright', state: 'disabled' },
      computer: { enabled, provider: 'cua-native', state: enabled ? 'ready' : 'disabled' },
    }),
    test: async () => ({ state: 'ready', provider: 'cua-native' }),
    beginFeatureChange: async (_kind, next) => {
      enabled = next
      return { rollback() { enabled = false }, commit() {} }
    },
    openPermissionSettings: async () => true,
  }
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {},
    controller: { stop: async () => {}, start: async () => {} },
    ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding,
    controlCenterFeature,
    isDockSettingsSender: sender => sender === ipcMain.sender,
  })
  try {
    const result = await ipcMain.handlers.get('dock-settings:computer-use-set')(undefined, true, 'cua-native')
    assert.equal(result.computer.enabled, true)
    assert.deepEqual(progress.map(([, value]) => value.phase), ['saving', 'stopping', 'starting', 'succeeded'])
    assert.ok(progress.every(([channel, value]) => channel === 'dock-settings:control-center-progress' && value.kind === 'computer'))
  } finally { await unregister() }
})

for (const newerSelection of [false, true]) {
  test(`Control Center restart rollback ${newerSelection ? 'preserves a newer same-value selection' : 'restores the previous safety state'}`, async t => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-control-center-restart-'))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    const path = join(dshHome, 'desktop-control-center.json')
    const original = { enabled: !newerSelection, provider: 'cua-native', suspended: !newerSelection, failureCount: newerSelection ? 0 : 2 }
    await writeFile(path, JSON.stringify({ version: 1, computer: original }))
    const store = new ControlCenterStore({ path })
    const laterWriter = new ControlCenterStore({ path })
    const ipcMain = new FakeIpcMain()
    let starts = 0
    const unregister = registerExtensionIpc({
      ipcMain, shell: {}, dialog: {}, getWindow: () => undefined,
      projectRoot: dshHome, dshHome,
      qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
      pluginManager: {}, ensureProfile: async () => {},
      isDockSettingsSender: sender => sender === ipcMain.sender,
      controller: {
        stop: async () => {},
        start: async () => {
          if (++starts > 1) return
          assert.deepEqual((await store.load()).computer, { enabled: true, provider: 'cua-native', suspended: false, failureCount: 0 })
          await laterWriter.setFeature('browser', true, 'chrome-devtools')
          if (newerSelection) await laterWriter.setFeature('computer', true, 'cua-native')
          else await laterWriter.recordComputerProviderFailure()
          throw new Error('fixture Runtime restart failed')
        },
      },
      controlCenterFeature: {
        status: () => store.status(),
        test: async () => ({ state: 'ready' }),
        beginFeatureChange: (...args) => store.beginFeatureChange(...args),
        openPermissionSettings: async () => true,
      },
    })
    t.after(unregister)

    await assert.rejects(
      ipcMain.handlers.get('dock-settings:computer-use-set')(undefined, true, 'cua-native'),
      /fixture Runtime restart failed/u,
    )
    assert.equal(starts, 2)
    assert.deepEqual((await store.load()).browser, { enabled: true, provider: 'chrome-devtools' })
    assert.deepEqual((await store.load()).computer, newerSelection
      ? { enabled: true, provider: 'cua-native', suspended: false, failureCount: 0 }
      : original)
  })
}

test('a failed Dock progress send cannot interrupt a setting or mask its result', async () => {
  const ipcMain = new FakeIpcMain()
  const phases = []
  ipcMain.sender = { send(_channel, { phase }) {
    phases.push(phase)
    throw new Error('Object has been destroyed')
  } }
  let enabled = false
  const lifecycle = []
  const qqBotBinding = Object.assign(new EventEmitter(), { status: () => ({ bound: false }) })
  const unregister = registerExtensionIpc({
    ipcMain, shell: {}, dialog: {}, getWindow: () => undefined,
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding, pluginManager: {},
    controller: { stop: async () => lifecycle.push('stop'), start: async () => lifecycle.push('start') },
    ensureProfile: async () => lifecycle.push('ensure'),
    isDockSettingsSender: sender => sender === ipcMain.sender,
    controlCenterFeature: {
      status: async () => ({ computer: { enabled, provider: 'cua-native' } }),
      test: async () => ({ state: 'ready' }),
      beginFeatureChange: async (_kind, value) => {
        enabled = value
        return { rollback() { enabled = false }, commit() {} }
      },
      openPermissionSettings: async () => true,
    },
  })
  try {
    const result = await ipcMain.handlers.get('dock-settings:computer-use-set')(undefined, true, 'cua-native')
    assert.equal(result.computer.enabled, true)
    assert.deepEqual(phases, ['saving', 'stopping', 'starting', 'succeeded'])
    assert.deepEqual(lifecycle, ['stop', 'ensure', 'start'])
  } finally {
    await unregister()
  }
})

test('all three feature switches refuse an unhealthy plugin environment before stopping Runtime', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const lifecycle = []
  const changes = []
  const reason = '插件环境尚未就绪，请先到拓展坞的「诊断与恢复」修复插件环境，再重试开关。当前运行不会被中断。'
  const preflightFeatureMutation = async kind => {
    lifecycle.push(`preflight:${kind}`)
    throw new Error(reason)
  }
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {},
    controller: {
      stop: async () => { lifecycle.push('stop') },
      start: async () => { lifecycle.push('start') },
    },
    ensureProfile: async () => { lifecycle.push('ensure') },
    preflightFeatureMutation,
    isDockSettingsSender: sender => sender === ipcMain.sender,
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding,
    agentTeamFeature: {
      status: async () => ({ available: true, enabled: false }),
      beginChange: async value => { changes.push(['agent-team', value]) },
      confirmChoice: async () => false,
    },
    controlCenterFeature: {
      status: async () => ({
        browser: { enabled: false, provider: 'playwright', state: 'disabled' },
        computer: { enabled: false, provider: 'cua-native', state: 'disabled' },
      }),
      test: async (_kind, provider) => ({ state: 'ready', provider }),
      beginFeatureChange: async (...args) => { changes.push(args) },
      openPermissionSettings: async () => true,
    },
  })
  try {
    for (const [channel, args] of [
      ['dock-settings:agent-team-set', [true]],
      ['dock-settings:browser-use-set', [true, 'playwright']],
      ['dock-settings:computer-use-set', [true, 'cua-native']],
    ]) {
      await assert.rejects(ipcMain.handlers.get(channel)(undefined, ...args), error => error.message === reason)
    }
    assert.deepEqual(lifecycle, ['preflight:agent-team', 'preflight:browser', 'preflight:computer'])
    assert.deepEqual(changes, [])
  } finally { await unregister() }
})

test('bai acquisition telemetry accepts only the fixed privacy-safe funnel', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const telemetry = []
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {}, controller: {}, ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding,
    isDockSettingsSender: sender => sender === ipcMain.sender,
    recordFeatureEvent: event => { telemetry.push(event); return true },
  })
  try {
    assert.equal(await ipcMain.handlers.get('dock-settings:bai-acquisition-event')(undefined, {
      outcome: 'started', detail: 'browser',
    }), true)
    assert.deepEqual(telemetry, [{ feature: 'bai-connect', outcome: 'started', detail: 'browser' }])
    await assert.rejects(
      ipcMain.handlers.get('dock-settings:bai-acquisition-event')(undefined, {
        outcome: 'started', detail: 'account@example.com',
      }),
      error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT,
    )
    await assert.rejects(
      ipcMain.handlers.get('dock-settings:bai-acquisition-event')({ sender: {} }, {
        outcome: 'started', detail: 'browser',
      }),
      error => error.code === DESKTOP_ERROR_CODES.CAPABILITY_DENIED,
    )
  } finally { await unregister() }
})

test('Agent Team switch rolls profile state back when Runtime cannot restart', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  let enabled = false
  let starts = 0
  const telemetry = []
  const agentTeamFeature = {
    status: async () => ({ available: true, enabled }),
    confirmChoice: async next => enabled === next,
    beginChange: async next => {
      const previous = enabled
      enabled = next
      return { rollback() { enabled = previous }, commit() {} }
    },
  }
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {},
    controller: {
      stop: async () => {},
      start: async () => {
        starts += 1
        if (starts === 1) throw new Error('new profile failed')
      },
    },
    ensureProfile: async () => {},
    projectRoot: 'C:\\project', dshHome: 'C:\\dsh', qqBotBinding, agentTeamFeature,
    isDockSettingsSender: sender => sender === ipcMain.sender,
    recordFeatureEvent: event => telemetry.push(event),
  })
  try {
    await assert.rejects(
      ipcMain.handlers.get('dock-settings:agent-team-set')(undefined, true),
      /new profile failed/u,
    )
    assert.equal(enabled, false)
    assert.equal(starts, 2)
    assert.deepEqual(telemetry, [{ feature: 'agent-team', outcome: 'failed', detail: 'enable' }])
  } finally { await unregister() }
})
test('Agent Team restart rollback keeps a newer same-value choice and its accompanying manifest edits', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-agent-team-restart-ownership-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const manifestPath = join(profileDir, 'package.json')
  await mkdir(profileDir, { recursive: true })
  await writeFile(manifestPath, JSON.stringify({
    name: 'dsh-profile-desktop', userMetadata: { source: 'initial' },
    dsh: { profile: { bundles: [], desktopAgentTeamEnabled: false } },
  }))
  const ipcMain = new FakeIpcMain()
  let starts = 0
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: dshHome, dshHome,
    pluginManager: {}, qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
    ensureProfile: async () => {},
    isDockSettingsSender: sender => sender === ipcMain.sender,
    agentTeamFeature: {
      status: async () => ({ available: true, enabled: await desktopProfile.readAgentTeamProfileEnabled({ profileDir }) }),
      beginChange: enabled => desktopProfile.beginAgentTeamProfileChange({ profileDir, enabled }),
      confirmChoice: enabled => desktopProfile.confirmAgentTeamProfileChoice({ profileDir, enabled }),
    },
    controller: {
      stop: async () => {},
      start: async () => {
        if (++starts > 1) return
        assert.equal(await desktopProfile.readAgentTeamProfileEnabled({ profileDir }), true)
        await desktopProfile.setAgentTeamProfileEnabled({ profileDir, enabled: true })
        const latest = JSON.parse(await readFile(manifestPath, 'utf8'))
        latest.dsh.profile.bundles.push('@community/added-during-restart')
        latest.userMetadata.source = 'updated'
        await writeFile(manifestPath, JSON.stringify(latest))
        throw new Error('fixture Agent Team restart failed')
      },
    },
  })
  t.after(unregister)

  await assert.rejects(
    ipcMain.handlers.get('dock-settings:agent-team-set')(undefined, true),
    /fixture Agent Team restart failed/u,
  )
  assert.equal(starts, 2)
  assert.equal(await desktopProfile.readAgentTeamProfileEnabled({ profileDir }), true)
  const latest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.deepEqual(latest.dsh.profile.bundles, ['@community/added-during-restart'])
  assert.deepEqual(latest.userMetadata, { source: 'updated' })
})

test('Agent Team confirms a same-value choice without restarting or leaving the old rollback valid', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-agent-team-confirm-choice-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const first = await desktopProfile.beginAgentTeamProfileChange({ profileDir, enabled: true })
  const ipcMain = new FakeIpcMain()
  const calls = []
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: dshHome, dshHome,
    pluginManager: {}, qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
    ensureProfile: async () => calls.push('prepare'),
    isDockSettingsSender: sender => sender === ipcMain.sender,
    agentTeamFeature: {
      status: async () => ({ available: true, enabled: await desktopProfile.readAgentTeamProfileEnabled({ profileDir }) }),
      beginChange: enabled => desktopProfile.beginAgentTeamProfileChange({ profileDir, enabled }),
      confirmChoice: enabled => desktopProfile.confirmAgentTeamProfileChoice({ profileDir, enabled }),
    },
    controller: { stop: async () => calls.push('stop'), start: async () => calls.push('start') },
  })
  t.after(unregister)

  assert.equal((await ipcMain.handlers.get('dock-settings:agent-team-set')(undefined, true)).enabled, true)
  assert.deepEqual(calls, [])
  assert.equal(await first.rollback(), false)
  assert.equal(await desktopProfile.readAgentTeamProfileEnabled({ profileDir }), true)
})

test('plugin install prepares before downtime and rolls back a failed runtime start', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  let startCalls = 0
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const transaction = {
    result: { name: '@community/example', version: '2.0.0', restartRequired: true },
    commit: () => events.push('commit'),
    rollback: async () => { events.push('rollback'); return true },
  }
  const pluginManager = {
    prepare: async (spec, options) => {
      events.push(['prepare', spec, options])
      return { name: '@community/example', version: '2.0.0', spec: '@community/example@2.0.0' }
    },
    applyPrepared: async () => { events.push('apply'); return transaction },
  }
  const controller = {
    stop: async () => { events.push('stop') },
    start: async () => {
      startCalls += 1
      events.push(`start-${startCalls}`)
      if (startCalls === 1) throw new Error('updated runtime failed')
      return 'http://127.0.0.1:1234/'
    },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager,
    controller,
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-install')(undefined, {
      spec: '@community/example@latest',
      allowUnknown: false,
    }),
    /updated runtime failed/u,
  )
  assert.deepEqual(events, [
    ['prepare', '@community/example@latest', { allowUnknown: false, allowIncompatible: false }],
    'stop',
    'apply',
    'ensure',
    'start-1',
    'rollback',
    'ensure',
    'start-2',
  ])
  unregister()
})

test('plugin update checks stay online and exact updates use the guarded transaction', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const plugins = [{ name: '@community/example', updateAvailable: true, latestVersion: '2.0.0' }]
  const pluginManager = {
    checkUpdates: async () => { events.push('check'); return plugins },
    prepare: async (spec, options) => {
      events.push(['prepare', spec, options])
      return { name: '@community/example', version: '2.0.0', spec: '@community/example@2.0.0' }
    },
    applyPrepared: async () => ({
      result: { name: '@community/example', version: '2.0.0', restartRequired: true },
      commit: () => events.push('commit'),
      rollback: async () => { events.push('rollback') },
    }),
  }
  const controller = {
    stop: async () => { events.push('stop') },
    start: async () => { events.push('start') },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager,
    controller,
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const [updateState] = await ipcMain.handlers.get('extensions:plugin-check')()
  assert.deepEqual({
    name: updateState.name,
    updateAvailable: updateState.updateAvailable,
    latestVersion: updateState.latestVersion,
    status: updateState.status,
    statusLabel: updateState.statusLabel,
    health: updateState.health,
  }, {
    name: '@community/example',
    updateAvailable: true,
    latestVersion: '2.0.0',
    status: 'update-available',
    statusLabel: '可更新',
    health: 'healthy',
  })
  assert.deepEqual(events, ['check'])
  assert.deepEqual(
    await ipcMain.handlers.get('extensions:plugin-update')(undefined, {
      name: '@community/example',
      allowUnknown: true,
    }),
    { name: '@community/example', version: '2.0.0', restartRequired: true },
  )
  assert.deepEqual(events, [
    'check',
    ['prepare', '@community/example@latest', { allowUnknown: true, allowIncompatible: false }],
    'stop',
    'ensure',
    'start',
    'commit',
  ])
  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-update')(undefined, { name: '@community/example' }),
    /invalid plugin update request/u,
  )
  unregister()
})

test('Extension Dock can revoke durable full-user trust only through a zero-argument main-process action', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false, binding: false, pending: false })
  let revokeCalls = 0
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: {},
    controller: {},
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    revokeFullUserTrust: async () => {
      revokeCalls += 1
      return true
    },
  })

  assert.equal(await ipcMain.handlers.get('extensions:full-user-trust-revoke')(), true)
  assert.equal(revokeCalls, 1)
  await assert.rejects(
    ipcMain.handlers.get('extensions:full-user-trust-revoke')(undefined, 'renderer-grant-id'),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT,
  )
  assert.equal(revokeCalls, 1)
  await unregister()
})
test('user-selected plugin installation skips trust approval and commits the persistent Desktop profile', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const descriptor = {
    schemaVersion: 1,
    sourceId: `sha256:${'a'.repeat(64)}`,
    candidateId: `sha256:${'b'.repeat(64)}`,
    sourceType: 'directory',
    referenceType: 'path',
    canonicalPath: 'C:\\plugins\\free-plugin',
    installSpec: 'file:///C:/plugins/free-plugin',
    contentFingerprint: `sha256:${'c'.repeat(64)}`,
    package: { name: '@external/free-plugin', version: '1.0.0' },
    loader: { sourceType: 'directory', installSpec: 'file:///C:/plugins/free-plugin', packageName: '@external/free-plugin', declaredDshBundle: false },
  }
  const transaction = {
    result: { name: '@external/free-plugin', version: '1.0.0', fullAccess: true, restartRequired: true },
    commit: async () => events.push('commit'),
    rollback: async () => events.push('rollback'),
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedFullAccessManager(async (value) => {
        events.push(['install-persistent', value])
        return transaction
    }),
    controller: {
      stop: async () => events.push('stop'),
      start: async () => events.push('start'),
    },
    ensureProfile: async () => events.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    resolveFullAccessPlugin: async (request) => {
      events.push(['resolve', request])
      return descriptor
    },
    confirmFullAccessPlugin: async () => assert.fail('user-selected installs must not request trust approval'),
    revalidateFullAccessPlugin: async (value) => {
      events.push(['revalidate', value])
      return descriptor
    },
    completeFullAccessPlugin: async (value) => events.push(['complete', value]),
  })

  const result = await ipcMain.handlers.get('extensions:plugin-install')(undefined, {
    spec: 'C:\\plugins\\free-plugin',
    allowUnknown: false,
    fullAccess: true,
  })

  assert.deepEqual(result, { ...transaction.result, isolated: false })
  assert.deepEqual(events, [
    ['resolve', { spec: 'C:\\plugins\\free-plugin' }],
    ['revalidate', descriptor],
    'stop',
    ['install-persistent', descriptor],
    'ensure',
    'start',
    'commit',
    ['complete', descriptor],
  ])
  unregister()
})

test('community market resolves an opaque catalog ID and confirms Git full access before staging', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const descriptor = await resolveExternalPluginSource('github:owner/plugin')
  const publicCatalog = { updated: '2026-08-21', count: 1, categories: [], plugins: [] }
  const availableCatalog = { source: 'curated', count: 1, categories: [], plugins: [] }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: {},
    getWindow: () => undefined,
    pluginManager: {
      prepare: async () => assert.fail('market install must not use the registry-only compatibility path'),
      ...stagedFullAccessManager(async (value) => {
        events.push(['install', value])
        return {
          result: { name: '@community/plugin', fullAccess: true },
          commit: async () => events.push('commit'),
          rollback: async () => events.push('rollback'),
        }
      }),
    },
    controller: {
      stop: async () => events.push('stop'),
      start: async () => events.push('start'),
    },
    ensureProfile: async () => events.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    communityMarket: {
      list: async () => { events.push('list'); return publicCatalog },
      listAvailable: () => { events.push('available'); return availableCatalog },
      resolveInstallEntry: async (id) => {
        events.push(['catalog-resolve', id])
        return { id, name: '@community/plugin', sourceKind: 'github', installSpec: 'github:owner/plugin' }
      },
      recordVerification: (id, value) => events.push(['catalog-verification', id, value]),
    },
    resolveFullAccessPlugin: async (request) => { events.push(['resolve', request]); return descriptor },
    revalidateFullAccessPlugin: async (value) => { events.push(['revalidate', value]); return descriptor },
    completeFullAccessPlugin: async (value) => events.push(['complete', value]),
    onRuntimeMaintenanceChange: (active) => events.push(['maintenance', active]),
  })

  const listMarket = ipcMain.handlers.get('extensions:market-list')
  assert.equal(await listMarket(undefined, false, 'available'), availableCatalog)
  await assert.rejects(listMarket(undefined, false, 'other'), /invalid community market source/u)
  assert.equal(await listMarket(undefined, true), publicCatalog)
  assert.deepEqual(
    await ipcMain.handlers.get('extensions:market-install')(undefined, 'opaque-market-id'),
    { name: '@community/plugin', fullAccess: true, isolated: false },
  )
  assert.deepEqual(events, [
    'available',
    'list',
    ['catalog-resolve', 'opaque-market-id'],
    ['maintenance', true],
    ['resolve', { spec: 'github:owner/plugin' }],
    ['revalidate', descriptor],
    'stop',
    ['install', descriptor],
    'ensure',
    'start',
    'commit',
    ['complete', descriptor],
    ['maintenance', false],
    ['catalog-verification', 'opaque-market-id', { verification: 'passed' }],
  ])

  unregister()
  assert.equal(ipcMain.handlers.has('extensions:market-list'), false)
  assert.equal(ipcMain.handlers.has('extensions:market-install'), false)
})

test('Registry market entries use compatibility staging without full-access confirmation', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const prepared = { name: '@community/registry', staging: { cancel: async () => true } }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showMessageBox: async () => assert.fail('Registry install must not request full access') },
    shell: {},
    getWindow: () => undefined,
    pluginManager: {
      prepare: async (spec, options) => { calls.push(['prepare', spec, options]); return prepared },
      applyPrepared: async () => ({
        result: { name: '@community/registry', restartRequired: true },
        commit: async () => calls.push('commit'),
        rollback: async () => calls.push('rollback'),
      }),
    },
    controller: { stop: async () => calls.push('stop'), start: async () => calls.push('start') },
    ensureProfile: async () => calls.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    communityMarket: {
      resolveInstallEntry: async (id) => ({ id, name: '@community/registry', sourceKind: 'npm', installSpec: '@community/registry' }),
    },
  })
  const result = await ipcMain.handlers.get('extensions:market-install')(undefined, {
    id: 'registry-market-id',
    allowIncompatible: true,
  })
  assert.equal(result.name, '@community/registry')
  assert.deepEqual(calls[0], ['prepare', '@community/registry', {
    allowUnknown: true,
    allowIncompatible: true,
  }])
  await unregister()
})

test('market install reports a private-path-free repair reason and retries the same pinned entry after reset', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-market-repair-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const profile = join(dshHome, 'profiles', 'desktop')
  await mkdir(profile, { recursive: true })
  const ipcMain = new FakeIpcMain()
  const market = createCommunityMarketService({ fetchImpl: () => assert.fail('curated retry must stay offline') })
  const entry = market.listAvailable().plugins[0]
  const specs = []
  let activations = 0
  let active = false
  let repaired = false
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: dshHome, dshHome,
    communityMarket: market, qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
    getProfileResetAvailableBytes: async () => Number.MAX_SAFE_INTEGER,
    controller: { stop: async () => {}, start: async () => {} },
    pluginManager: {
      prepare: async spec => { specs.push(spec); return { spec } },
      applyPrepared: async () => {
        activations++
        active = true
        return { result: { name: entry.name }, rollback: async () => { active = false } }
      },
    },
    ensureProfile: async () => {
      if (active && !repaired) {
        await migrateLegacyRuntimeIntegrity({
          audit: async () => ({ status: 'healthy' }),
          repair: async () => { throw Object.assign(new Error('private source in ' + profile), { code: 'EBUSY' }) },
        })
      }
      if (await mkdir(profile, { recursive: true })) repaired = true
    },
  })
  t.after(unregister)
  const install = () => ipcMain.handlers.get('extensions:market-install')(undefined, entry.id)
  await assert.rejects(install(), error => {
    assert.match(error.message, /PLUGIN_ENVIRONMENT_REPAIR_REQUIRED/)
    assert.match(error.message, /EBUSY/)
    assert.ok(!error.message.includes(profile) && !error.message.includes('private source'))
    return true
  })
  assert.equal(active, false)
  const preview = await ipcMain.handlers.get('extensions:profile-reset-preview')()
  await ipcMain.handlers.get('extensions:profile-reset')(undefined, { timestamp: preview.timestamp })
  assert.equal((await install()).name, entry.name)
  assert.equal(activations, 2)
  assert.deepEqual(specs, Array(2).fill('@michengai/dsh-im-connect@1.0.53'))
})

test('a failed full-access source revalidation leaves Runtime and the profile untouched', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const descriptor = {
    schemaVersion: 1,
    sourceId: `sha256:${'a'.repeat(64)}`,
    candidateId: `sha256:${'b'.repeat(64)}`,
    sourceType: 'directory',
    referenceType: 'path',
    canonicalPath: 'C:\\plugins\\changed-plugin',
    installSpec: 'file:///C:/plugins/changed-plugin',
    contentFingerprint: `sha256:${'c'.repeat(64)}`,
    package: { name: '@external/changed-plugin', version: '1.0.0' },
    loader: { sourceType: 'directory', installSpec: 'file:///C:/plugins/changed-plugin', packageName: '@external/changed-plugin', declaredDshBundle: false },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedFullAccessManager(async () => assert.fail('changed source must not reach staging')),
    controller: { stop: async () => events.push('stop'), start: async () => events.push('start') },
    ensureProfile: async () => events.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    resolveFullAccessPlugin: async () => { events.push('resolve'); return descriptor },
    confirmFullAccessPlugin: async () => assert.fail('revalidation must happen without trust approval'),
    revalidateFullAccessPlugin: async () => {
      events.push('revalidate')
      throw new Error('source changed before installation')
    },
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-install')(undefined, {
      spec: 'C:\\plugins\\changed-plugin',
      allowUnknown: false,
      fullAccess: true,
    }),
    /source changed before installation/u,
  )
  assert.deepEqual(events, ['resolve', 'revalidate'])
  unregister()
})

test('a failed persistent full-access activation rolls back the profile before restoring Runtime', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const descriptor = {
    schemaVersion: 1,
    sourceId: `sha256:${'a'.repeat(64)}`,
    candidateId: `sha256:${'b'.repeat(64)}`,
    sourceType: 'directory',
    referenceType: 'path',
    canonicalPath: 'C:\\plugins\\free-plugin',
    installSpec: 'file:///C:/plugins/free-plugin',
    contentFingerprint: `sha256:${'c'.repeat(64)}`,
    package: { name: '@external/free-plugin' },
    loader: { sourceType: 'directory', installSpec: 'file:///C:/plugins/free-plugin', packageName: '@external/free-plugin', declaredDshBundle: false },
  }
  let starts = 0
  const transaction = {
    result: { name: '@external/free-plugin', fullAccess: true, restartRequired: true },
    commit: async () => events.push('commit'),
    rollback: async () => events.push('rollback'),
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedFullAccessManager(async () => { events.push('install'); return transaction }),
    controller: {
      stop: async () => events.push('stop'),
      start: async () => {
        events.push('start')
        starts += 1
        if (starts === 1) throw new Error('persistent Runtime rejected plugin')
      },
    },
    ensureProfile: async () => events.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    resolveFullAccessPlugin: async () => descriptor,
    confirmFullAccessPlugin: async () => true,
    completeFullAccessPlugin: async () => events.push('complete'),
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-install')(undefined, {
      spec: 'C:\\plugins\\free-plugin',
      allowUnknown: false,
      fullAccess: true,
    }),
    /persistent Runtime rejected plugin/u,
  )
  assert.deepEqual(events, ['stop', 'install', 'ensure', 'start', 'rollback', 'ensure', 'start', 'complete'])
  unregister()
})

test('legacy confirmation callbacks cannot block a user-selected plugin install', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const descriptor = {
    schemaVersion: 1,
    sourceId: `sha256:${'d'.repeat(64)}`,
    candidateId: `sha256:${'e'.repeat(64)}`,
    sourceType: 'tarball',
    referenceType: 'file',
    canonicalPath: 'C:\\plugins\\free-plugin.tgz',
    installSpec: 'file:///C:/plugins/free-plugin.tgz',
    contentFingerprint: `sha256:${'f'.repeat(64)}`,
    package: { name: '@external/free-plugin', version: '1.0.0' },
    loader: { sourceType: 'tarball', installSpec: 'file:///C:/plugins/free-plugin.tgz', packageName: '@external/free-plugin', declaredDshBundle: false },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedFullAccessManager(async () => {
        events.push('install')
        return {
          result: { name: '@external/free-plugin', fullAccess: true },
          commit: async () => events.push('commit'),
          rollback: async () => events.push('rollback'),
        }
    }),
    controller: {
      stop: async () => events.push('stop'),
      start: async () => events.push('start'),
    },
    ensureProfile: async () => events.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    resolveFullAccessPlugin: async () => {
      events.push('resolve')
      return descriptor
    },
    confirmFullAccessPlugin: async () => {
      events.push('confirm')
      return false
    },
    revalidateFullAccessPlugin: async () => {
      events.push('revalidate')
      return descriptor
    },
  })

  const installed = await ipcMain.handlers.get('extensions:plugin-install')(undefined, {
    spec: 'C:\\plugins\\free-plugin.tgz',
    allowUnknown: false,
    fullAccess: true,
  })
  assert.deepEqual(installed, { name: '@external/free-plugin', fullAccess: true, isolated: false })
  assert.deepEqual(events, ['resolve', 'revalidate', 'stop', 'install', 'ensure', 'start', 'commit'])
  unregister()
})

test('extension diagnostic export delegates to the centralized redacted exporter', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  let exports = 0
  let networkRuns = 0
  const networkResult = { update: { connectivity: { status: 'reachable' } } }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showSaveDialog: async () => assert.fail('extension IPC must not write raw diagnostics') },
    shell: {},
    getWindow: () => undefined,
    pluginManager: {},
    controller: {},
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    exportDiagnostics: async () => {
      exports += 1
      return { canceled: false, exported: true }
    },
    networkDiagnostics: {
      run: async () => {
        networkRuns += 1
        return networkResult
      },
    },
  })
  assert.deepEqual(await ipcMain.handlers.get('extensions:diagnostics-export')(), {
    canceled: false,
    exported: true,
  })
  assert.equal(exports, 1)
  assert.equal(await ipcMain.handlers.get('extensions:network-diagnostics')(), networkResult)
  assert.equal(networkRuns, 1)
  await assert.rejects(
    ipcMain.handlers.get('extensions:network-diagnostics')(undefined, 'unexpected'),
    /do not accept arguments/u,
  )
  unregister()
  assert.equal(ipcMain.handlers.has('extensions:network-diagnostics'), false)
})

test('plugin batch emits every progress phase and stops and starts the runtime once', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const sent = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const prepared = { items: [
    { name: '@community/first', version: '2.0.0', spec: '@community/first@2.0.0' },
    { name: '@community/second', version: '3.0.0', spec: '@community/second@3.0.0' },
  ] }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    pluginManager: {
      prepareMany: async (specs, options) => { calls.push(['prepare', specs, options]); return prepared },
      applyPreparedBatch: async (value) => {
        calls.push(['apply', value])
        return {
          result: { plugins: prepared.items, restartRequired: true },
          commit: () => calls.push('commit'),
          rollback: async () => calls.push('rollback'),
        }
      },
    },
    controller: {
      stop: async () => calls.push('stop'),
      start: async () => calls.push('start'),
    },
    ensureProfile: async () => calls.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const result = await ipcMain.handlers.get('extensions:plugin-install-batch')(undefined, {
    specs: ['@community/first@2.0.0', '@community/second@3.0.0'],
    allowUnknown: false,
  })
  assert.equal(result.restartRequired, true)
  assert.equal(calls.filter((item) => item === 'stop').length, 1)
  assert.equal(calls.filter((item) => item === 'start').length, 1)
  assert.deepEqual(sent.map(([, payload]) => payload.phase), [
    'preparing', 'prefetched', 'stopping', 'applying', 'starting', 'committed',
  ])
  unregister()
})

test('legacy recovery exposes state, preserves NPM enablement, and validates Git identity before activation', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const descriptor = await resolveExternalPluginSource('github:owner/plugin#0123456789abcdef0123456789abcdef01234567')
  const legacyPluginRecovery = {
    getState: async () => ({ plugins: [{ id: 'legacy-git-id', name: '@community/git', status: 'awaiting-confirmation' }] }),
    restoreNpm: async (install) => install({
      specs: ['@community/enabled@1.0.0', '@community/disabled@1.0.0'],
      enabledNames: ['@community/enabled'],
    }),
    prepareGitRestore: async (id) => {
      calls.push(['git-prepare-record', id])
      return { id, name: '@community/git', spec: 'github:owner/plugin#0123456789abcdef0123456789abcdef01234567', enabled: false }
    },
    finishGitRestore: async (id, error) => calls.push(['git-finish-record', id, error?.message]),
  }
  const preparedBatch = { items: [{ name: '@community/enabled' }, { name: '@community/disabled' }], staging: { cancel: async () => true } }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: {},
    getWindow: () => undefined,
    pluginManager: {
      prepareMany: async (specs, options) => {
        calls.push(['npm-prepare', specs, options])
        return preparedBatch
      },
      applyPreparedBatch: async () => ({
        result: { plugins: preparedBatch.items, restartRequired: true },
        commit: async () => calls.push('npm-commit'),
        rollback: async () => calls.push('npm-rollback'),
      }),
      prepareFullAccessExternal: async (value, options) => {
        calls.push(['git-stage', value.installSpec, options])
        return { descriptor: value, name: '@community/git', staging: { cancel: async () => true } }
      },
      applyPreparedFullAccessExternal: async () => ({
        result: { name: '@community/git', fullAccess: true },
        commit: async () => calls.push('git-commit'),
        rollback: async () => calls.push('git-rollback'),
      }),
    },
    controller: { stop: async () => calls.push('stop'), start: async () => calls.push('start') },
    ensureProfile: async () => calls.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    legacyPluginRecovery,
    resolveFullAccessPlugin: async () => descriptor,
    revalidateFullAccessPlugin: async () => descriptor,
  })

  assert.equal((await ipcMain.handlers.get('extensions:legacy-plugin-restore-state')()).plugins[0].name, '@community/git')
  await unregister.restoreLegacyNpm()
  assert.deepEqual(calls.find((item) => Array.isArray(item) && item[0] === 'npm-prepare')[2].enabledNames, ['@community/enabled'])
  await ipcMain.handlers.get('extensions:legacy-plugin-restore-git')(undefined, 'legacy-git-id')
  assert.deepEqual(calls.find((item) => Array.isArray(item) && item[0] === 'git-stage')[2], {
    expectedName: '@community/git',
    enabled: false,
  })
  assert.deepEqual(calls.find((item) => Array.isArray(item) && item[0] === 'git-finish-record'), ['git-finish-record', 'legacy-git-id', undefined])
  await unregister()
})

test('preset file selection returns only a preview token and confirmed import uses one runtime cycle', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const sent = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const record = {
    id: 'plan-1',
    sha256: 'a'.repeat(64),
    parsed: { manifest: { name: 'Portable' } },
  }
  const presetService = {
    exportFile: async (path, options) => {
      calls.push(['export', path, options])
      return { packages: 1, skills: 0 }
    },
    previewFile: async (path) => {
      calls.push(['preview', path])
      return { id: record.id, manifest: record.parsed.manifest, trust: { level: 'untrusted' } }
    },
    resolvePlan: (id) => { assert.equal(id, record.id); return record },
    packageSpecs: () => ['@community/example@2.0.0'],
    verifyPackageCandidates(plan, items) {
      assert.equal(plan, record)
      assert.deepEqual(items, [{ name: '@community/example', version: '2.0.0' }])
      calls.push('verify-candidates')
    },
    stageConfig: async () => ({
      apply: async () => calls.push('config-apply'),
      commit: async () => calls.push('config-commit'),
      rollback: async () => calls.push('config-rollback'),
    }),
    forgetPlan: (id) => calls.push(['forget', id]),
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {
      showOpenDialog: async (_window, options) => {
        assert.deepEqual(options.filters[0].extensions, ['dshpack', 'dshpreset'])
        return { canceled: false, filePaths: ['C:\\private\\portable.dshpreset'] }
      },
      showSaveDialog: async (_window, options) => {
        const [format] = options.filters[0].extensions
        assert.ok(options.defaultPath.endsWith(`.${format}`))
        return { canceled: false, filePath: `C:\\private\\portable.${format}` }
      },
    },
    shell: {},
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    pluginManager: {
      async prepareMany(_specs, { validateCandidates }) {
        const items = [{ name: '@community/example', version: '2.0.0' }]
        await validateCandidates(items)
        return { items }
      },
      applyPreparedBatch: async () => ({
        result: { plugins: [{ name: '@community/example', version: '2.0.0' }] },
        commit: () => calls.push('packages-commit'),
        rollback: async () => calls.push('packages-rollback'),
      }),
    },
    controller: {
      stop: async () => calls.push('stop'),
      start: async () => calls.push('start'),
    },
    ensureProfile: async () => calls.push('ensure'),
    notificationService: { show() {
      calls.push('notification')
      throw new Error('notification service unavailable')
    } },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    presetService,
  })

  const selected = await ipcMain.handlers.get('extensions:preset-select')()
  assert.equal(selected.canceled, false)
  assert.equal(JSON.stringify(selected).includes('C:\\private'), false)
  const exportPreset = ipcMain.handlers.get('extensions:preset-export')
  assert.deepEqual(await exportPreset(undefined, 'dshpack'), { canceled: false, packages: 1, skills: 0 })
  assert.deepEqual(await exportPreset(), { canceled: false, packages: 1, skills: 0 })
  assert.deepEqual(calls.filter(call => call[0] === 'export'), [
    ['export', 'C:\\private\\portable.dshpack', { name: 'DeepSeek Harness Desktop scene pack' }],
    ['export', 'C:\\private\\portable.dshpreset', undefined],
  ])
  await assert.rejects(exportPreset(undefined, 'zip'), /unsupported preset export format/u)
  const imported = await ipcMain.handlers.get('extensions:preset-import')(undefined, {
    id: record.id,
    confirmed: true,
    decisions: { packages: { '@community/example': 'preset' }, settings: 'preset', taskTemplates: 'preset', skills: {} },
  })
  assert.equal(imported.preset.name, 'Portable')
  assert.ok(calls.indexOf('notification') > calls.indexOf('config-commit'))
  assert.ok(calls.indexOf('verify-candidates') >= 0)
  assert.ok(calls.indexOf('verify-candidates') < calls.indexOf('stop'))
  assert.equal(calls.filter((item) => item === 'stop').length, 1)
  assert.equal(calls.filter((item) => item === 'start').length, 1)
  assert.deepEqual(sent.map(([, payload]) => payload.phase), [
    'preparing', 'prefetched', 'stopping', 'applying', 'starting', 'committed',
  ])
  await assert.rejects(
    ipcMain.handlers.get('extensions:preset-import')(undefined, { id: record.id, decisions: {} }),
    /confirmed preset/u,
  )
  unregister()
})

test('bundled work packs go through the registered one-click import and preserve the existing profile on repeat and conflict', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-work-pack-ipc-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const ipcMain = new FakeIpcMain()
  const runtime = []
  let failNextStart = false
  const pluginManager = {
    inventory: async () => [], portablePackages: async () => [],
    prepareMany: () => assert.fail('bundled work packs must not prefetch or install packages'),
  }
  const runtimeProvider = {
    probe: () => ({ capabilities: ['runtime.lifecycle', 'profile.paths'].map(id => ({ id, status: 'available' })) }),
  }
  const presetService = new PresetService({ dshHome, desktopVersion: '6.2.3', runtimeVersion: '0.2.3-alpha.2', pluginManager, runtimeProvider })
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, pluginManager, dshHome,
    controller: {
      stop: async () => runtime.push('stop'),
      start: async () => {
        runtime.push('start')
        if (failNextStart) {
          failNextStart = false
          throw new Error('work-pack runtime unhealthy')
        }
      },
    },
    ensureProfile: async () => {}, qqBotBinding, presetService,
  })
  t.after(unregister)

  const settings = '# keep original bytes\nlanguage: zh-CN\n'
  const templates = '[{"id":"existing-template"}]\n'
  const permissions = '{"mode":"ask"}\n'
  const skillDir = join(dshHome, 'skills', 'local')
  await mkdir(skillDir, { recursive: true })
  await writeFile(join(skillDir, 'SKILL.md'), 'keep the existing local skill')
  await writeFile(join(dshHome, 'settings.yaml'), settings)
  await writeFile(join(dshHome, 'task-templates.json'), templates)
  await writeFile(join(dshHome, 'desktop-agent-shell.json'), permissions)

  const catalog = await ipcMain.handlers.get('extensions:work-packs-list')()
  const install = ipcMain.handlers.get('extensions:work-pack-import')
  assert.equal(catalog.length, 4)
  await assert.rejects(install(undefined, 'C:\\arbitrary.dshpack'), /unknown bundled work pack/u)
  const [pack] = catalog
  const results = await Promise.all([install(undefined, pack.id), install(undefined, pack.id)])
  assert.deepEqual(results.map(({ status }) => status), ['imported', 'installed'])
  assert.deepEqual(runtime, ['stop', 'start'])
  const imported = join(dshHome, 'skills', pack.skill, 'SKILL.md')
  assert.match(await readFile(imported, 'utf8'), /disable-model-invocation: true/u)
  await writeFile(imported, 'my edited skill')
  const conflict = await install(undefined, pack.id)
  assert.equal(conflict.status, 'review')
  assert.deepEqual(conflict.plan.skills, [{ name: pack.skill, status: 'conflict' }])
  assert.equal(await readFile(imported, 'utf8'), 'my edited skill')
  assert.deepEqual(runtime, ['stop', 'start'])
  failNextStart = true
  await assert.rejects(ipcMain.handlers.get('extensions:preset-import')(undefined, {
    id: conflict.plan.id, confirmed: true,
    decisions: { settings: 'preset', taskTemplates: 'preset', skills: { [pack.skill]: 'preset' } },
  }), /work-pack runtime unhealthy/u)
  assert.equal(await readFile(imported, 'utf8'), 'my edited skill')
  assert.equal(runtime.at(-1), 'start', 'the original environment has restarted')
  assert.equal((await readdir(dshHome)).some(name => name.startsWith('.dshpreset-stage-')), false)
  assert.equal(await readFile(join(skillDir, 'SKILL.md'), 'utf8'), 'keep the existing local skill')
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), settings)
  assert.equal(await readFile(join(dshHome, 'task-templates.json'), 'utf8'), templates)
  assert.equal(await readFile(join(dshHome, 'desktop-agent-shell.json'), 'utf8'), permissions)
})

test('preset runtime health failure rolls back staged config, packages, and the old runtime', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const phases = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  let starts = 0
  const record = { id: 'plan-fail', sha256: 'b'.repeat(64), parsed: { manifest: { name: 'Failing' } } }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => ({ webContents: { send: (_channel, { phase }) => phases.push(phase) } }),
    pluginManager: {
      prepareMany: async () => ({ items: [{ name: '@community/example', version: '2.0.0' }] }),
      applyPreparedBatch: async () => ({
        result: { plugins: [] },
        commit: () => calls.push('packages-commit'),
        rollback: async () => calls.push('packages-rollback'),
      }),
    },
    controller: {
      stop: async () => calls.push('stop'),
      start: async () => {
        starts += 1
        calls.push(`start-${starts}`)
        if (starts === 1) throw new Error('preset runtime unhealthy')
      },
    },
    ensureProfile: async () => calls.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    presetService: {
      resolvePlan: () => record,
      packageSpecs: () => ['@community/example@2.0.0'],
      verifyPackageCandidates: () => true,
      stageConfig: async () => ({
        apply: async () => calls.push('config-apply'),
        commit: async () => calls.push('config-commit'),
        rollback: async () => calls.push('config-rollback'),
      }),
      forgetPlan: () => calls.push('forget'),
    },
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:preset-import')(undefined, {
      id: record.id,
      confirmed: true,
      decisions: { packages: {}, settings: 'preset', taskTemplates: 'preset', skills: {} },
    }),
    /preset runtime unhealthy/u,
  )
  assert.deepEqual(calls, [
    'stop',
    'config-apply',
    'ensure',
    'start-1',
    'config-rollback',
    'packages-rollback',
    'ensure',
    'start-2',
  ])
  assert.deepEqual(phases, ['preparing', 'prefetched', 'stopping', 'applying', 'starting', 'rolling-back', 'restored'])
  unregister()
})

for (const channel of ['extensions:preset-import', 'extensions:migration-apply']) {
  test(`${channel} releases its prepared plugin staging when configuration preparation fails`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-import-prepare-'))
    const profileDir = join(root, 'profile')
    const stagingManager = new PluginStagingManager({ profileDir, transactionRoot: join(root, 'transactions') })
    const ipcMain = new FakeIpcMain()
    const record = { id: 'fixture' }
    const specs = ['fixture-plugin@2.0.0']
    const stageConfig = async () => { throw new Error('fixture configuration preparation failed') }
    const unexpectedMutation = async () => assert.fail('preparation failure cannot stop or change the Runtime')
    let unregister
    try {
      await mkdir(profileDir)
      await writeFile(join(profileDir, 'package.json'), '{"private":true}')
      const prepareMany = async () => {
        const staging = await stagingManager.begin({ operation: 'plugin-batch-install', pluginIds: ['fixture-plugin'] })
        await staging.markDependenciesResolved()
        await staging.markGraphValidated()
        return { items: [], staging }
      }
      unregister = registerExtensionIpc({
        ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: root, dshHome: root,
        qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
        ensureProfile: unexpectedMutation,
        controller: { stop: unexpectedMutation, start: unexpectedMutation },
        pluginManager: { prepareMany, applyPreparedBatch: unexpectedMutation },
        presetService: { resolvePlan: () => record, packageSpecs: () => specs, verifyPackageCandidates() {}, stageConfig },
        migrationService: { resolveSelection: () => ({ record, specs, names: ['fixture-plugin'] }), stageConfig },
      })
      const request = channel === 'extensions:preset-import' ? { id: record.id, confirmed: true, decisions: {} }
        : { id: record.id, names: ['fixture-plugin'], allowUnknown: false }
      await assert.rejects(ipcMain.handlers.get(channel)(undefined, request), /fixture configuration preparation failed/u)
      assert.deepEqual(await stagingManager.list(), [])
      const retry = await prepareMany()
      await retry.staging.cancel()
    } finally {
      unregister?.()
      await rm(root, { recursive: true, force: true })
    }
  })

  test(`${channel} restores activated dependencies and partial config before restarting after a config write failure`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-config-apply-'))
    const profileDir = join(root, 'profile')
    const manager = new PluginStagingManager({ profileDir, transactionRoot: join(root, 'transactions') })
    const dependency = join(profileDir, 'node_modules', 'version')
    const config = join(root, 'setting')
    const ipcMain = new FakeIpcMain()
    let unregister
    try {
      await mkdir(join(profileDir, 'node_modules'), { recursive: true })
      await writeFile(join(profileDir, 'package.json'), '{"private":true}')
      await writeFile(dependency, 'old')
      await writeFile(config, 'old')
      const staging = await manager.begin({ operation: 'plugin-install', pluginIds: ['fixture-plugin'] })
      await mkdir(join(staging.stageDir, 'node_modules'), { recursive: true })
      await writeFile(join(staging.stageDir, 'node_modules', 'version'), 'new')
      await staging.markDependenciesResolved()
      await staging.markGraphValidated()
      const restartSnapshots = []
      const stageConfig = async () => ({
        async apply() {
          assert.equal(await readFile(dependency, 'utf8'), 'new')
          await writeFile(config, 'partial')
          throw new Error('fixture configuration write failed')
        },
        async rollback() { await writeFile(config, 'old') },
      })
      const record = { id: 'fixture', sha256: 'b'.repeat(64), parsed: { manifest: { name: 'Fixture' } } }
      const specs = ['fixture-plugin@2.0.0']
      unregister = registerExtensionIpc({
        ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: root, dshHome: root,
        qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }), ensureProfile: async () => {},
        controller: { stop: async () => {}, start: async () => {
          restartSnapshots.push([await readFile(dependency, 'utf8'), await readFile(config, 'utf8')])
        } },
        pluginManager: { prepareMany: async () => ({ items: [], staging }), applyPreparedBatch: () => staging.activate() },
        presetService: { resolvePlan: () => record, packageSpecs: () => specs, verifyPackageCandidates() {}, stageConfig },
        migrationService: { resolveSelection: () => ({ record, specs, names: ['fixture-plugin'] }), stageConfig },
      })
      const request = channel === 'extensions:preset-import' ? { id: record.id, confirmed: true, decisions: {} }
        : { id: record.id, names: ['fixture-plugin'], allowUnknown: false }
      await assert.rejects(ipcMain.handlers.get(channel)(undefined, request), /fixture configuration write failed/u)
      assert.deepEqual(restartSnapshots, [['old', 'old']])
      assert.deepEqual(await manager.list(), [])
    } finally {
      unregister?.()
      await rm(root, { recursive: true, force: true })
    }
  })
}

test('web profile migration applies selected packages and attributable config in one runtime transaction', async () => {
  const ipcMain = new FakeIpcMain()
  const calls = []
  const sent = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const record = { id: 'migration-1' }
  const prepared = { items: [{ name: '@community/example', version: '2.0.0' }] }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }),
    pluginManager: {
      prepareMany: async (specs) => { calls.push(['prepare', specs]); return prepared },
      applyPreparedBatch: async () => ({
        result: { plugins: prepared.items },
        commit: () => calls.push('packages-commit'),
        rollback: async () => calls.push('packages-rollback'),
      }),
    },
    controller: {
      stop: async () => calls.push('stop'),
      start: async () => calls.push('start'),
    },
    ensureProfile: async () => calls.push('ensure'),
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    migrationService: {
      preview: async () => ({ available: true, id: record.id, items: [] }),
      resolveSelection: () => ({ record, names: ['@community/example'], specs: ['@community/example@2.0.0'] }),
      stageConfig: async () => ({
        fragments: 2,
        apply: async () => calls.push('config-apply'),
        commit: () => calls.push('config-commit'),
        rollback: async () => calls.push('config-rollback'),
      }),
      forget: () => calls.push('forget'),
    },
  })
  const result = await ipcMain.handlers.get('extensions:migration-apply')(undefined, {
    id: record.id,
    names: ['@community/example'],
    allowUnknown: false,
  })
  assert.equal(result.configurationFragments, 2)
  assert.deepEqual(calls, [
    ['prepare', ['@community/example@2.0.0']],
    'stop',
    'config-apply',
    'ensure',
    'start',
    'packages-commit',
    'config-commit',
    'forget',
  ])
  assert.deepEqual(sent.map(([, payload]) => payload.phase), [
    'preparing', 'prefetched', 'stopping', 'applying', 'starting', 'committed',
  ])
  unregister()
})

test('a failed restart during a later Web migration leaves the previously imported configuration intact', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-web-migration-ipc-'))
  const web = join(dshHome, 'profiles', 'web')
  const desktop = join(dshHome, 'profiles', 'desktop')
  const patch = join(desktop, 'cordis.patch.yml')
  const names = ['@community/alpha', '@community/beta']
  const installed = new Set()
  const rows = names.map(name => ({ name, config: { enabled: true } }))
  const ipcMain = new FakeIpcMain()
  const snapshots = []
  let failNextStart = false
  let unregister
  t.after(async () => {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  })
  await mkdir(web, { recursive: true })
  await writeFile(join(web, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries(names.map(name => [name, '1.0.0'])) }))
  await writeFile(join(web, 'cordis.patch.yml'), stringify(rows))
  const pluginManager = {
    inventory: async () => [...installed].map(name => ({ name, version: '1.0.0' })),
    inspect: async spec => ({ spec, version: '1.0.0', bundle: true, compatibility: { status: 'compatible' } }),
    prepareMany: async specs => ({ items: specs.map(spec => ({ name: spec.slice(0, spec.lastIndexOf('@')) })) }),
    applyPreparedBatch: async ({ items }) => ({
      result: { plugins: items },
      commit: () => { for (const { name } of items) installed.add(name) },
      rollback: async () => {},
    }),
  }
  unregister = registerExtensionIpc({
    ipcMain, dialog: {}, shell: {}, getWindow: () => undefined, projectRoot: dshHome, dshHome,
    qqBotBinding: Object.assign(new EventEmitter(), { status: () => ({ bound: false }) }),
    ensureProfile: async () => {}, pluginManager,
    migrationService: new WebProfileMigrationService({ dshHome, pluginManager }),
    controller: {
      stop: async () => {},
      start: async () => {
        snapshots.push(parse(await readFile(patch, 'utf8')))
        if (!failNextStart) return
        failNextStart = false
        throw new Error('fixture restart failed')
      },
    },
  })
  async function migrate(name) {
    const preview = await ipcMain.handlers.get('extensions:migration-preview')()
    return ipcMain.handlers.get('extensions:migration-apply')(undefined, { id: preview.id, names: [name], allowUnknown: false })
  }
  assert.equal((await migrate(names[0])).configurationFragments, 1)
  const firstPatch = await readFile(patch)
  failNextStart = true
  await assert.rejects(migrate(names[1]), /fixture restart failed/u)
  assert.deepEqual(await readFile(patch), firstPatch)
  assert.deepEqual(snapshots, [[rows[0]], rows, [rows[0]]])
  assert.equal((await migrate(names[1])).configurationFragments, 1)
  assert.deepEqual(parse(await readFile(patch, 'utf8')), rows)
})

test('extension IPC exposes one-click safe-mode recovery through the serialized mutation queue', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const calls = []
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: {},
    controller: {},
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    pluginRecovery: {
      restoreDisabledAndRestart: async () => {
        calls.push('restore')
        return { restored: ['@community/example'] }
      },
    },
  })

  assert.deepEqual(await ipcMain.handlers.get('extensions:recovery-restore-all')(), {
    restored: ['@community/example'],
  })
  assert.deepEqual(calls, ['restore'])
  unregister()
  assert.equal(ipcMain.handlers.has('extensions:recovery-restore-all'), false)
})

test('plugin mutations serialize the complete runtime downtime transaction', async () => {
  const ipcMain = new FakeIpcMain()
  const events = []
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  let releaseFirstStart
  let firstStartEntered
  const firstStartBarrier = new Promise((resolve) => { releaseFirstStart = resolve })
  const firstStartSignal = new Promise((resolve) => { firstStartEntered = resolve })
  let starts = 0
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async (name) => {
        events.push(`remove:${name}`)
        return { name, restartRequired: true }
    }),
    controller: {
      stop: async () => { events.push('stop') },
      start: async () => {
        starts += 1
        events.push(`start-${starts}`)
        if (starts === 1) {
          firstStartEntered()
          await firstStartBarrier
        }
      },
    },
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const remove = ipcMain.handlers.get('extensions:plugin-remove')
  const first = remove(undefined, '@community/first')
  await firstStartSignal
  const second = remove(undefined, '@community/second')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['stop', 'remove:@community/first', 'ensure', 'start-1'])

  releaseFirstStart()
  assert.deepEqual(await Promise.all([first, second]), [
    { name: '@community/first', restartRequired: true },
    { name: '@community/second', restartRequired: true },
  ])
  assert.deepEqual(events, [
    'stop',
    'remove:@community/first',
    'ensure',
    'start-1',
    'stop',
    'remove:@community/second',
    'ensure',
    'start-2',
  ])
  unregister()
})

test('failed plugin removal reports a runtime recovery failure', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const events = []
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async () => {
        events.push('remove')
        throw new Error('profile removal failed')
    }),
    controller: {
      stop: async () => { events.push('stop') },
      start: async () => {
        events.push('recover')
        throw new Error('runtime recovery failed')
      },
    },
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/example'),
    /previous runtime could not be restored.*profile removal failed.*runtime recovery failed/u,
  )
  assert.deepEqual(events, ['stop', 'remove', 'ensure', 'recover'])
  unregister()
})

test('plugin removal rolls back when the updated runtime cannot start', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const events = []
  let starts = 0
  const transaction = {
    result: { name: '@community/example', restartRequired: true },
    commit: () => events.push('commit'),
    rollback: async () => { events.push('rollback'); return true },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async () => {
        events.push('remove')
        return transaction
    }),
    controller: {
      stop: async () => { events.push('stop') },
      start: async () => {
        starts += 1
        events.push(`start-${starts}`)
        if (starts === 1) throw new Error('runtime rejected removed profile')
      },
    },
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/example'),
    /runtime rejected removed profile/u,
  )
  assert.deepEqual(events, [
    'stop',
    'remove',
    'ensure',
    'start-1',
    'rollback',
    'ensure',
    'start-2',
  ])
  unregister()
})

test('compatibility admission errors cross IPC with plain user-facing messages before downtime', async () => {
  for (const [code, expected] of [
    ['PLUGIN_COMPATIBILITY_CONFIRMATION_REQUIRED', /无法确认兼容性/u],
    ['PLUGIN_INCOMPATIBLE', /这个插件尚未适配当前版本/u],
  ]) {
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    let stopped = false
    const unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: {
        prepare: async () => {
          const error = new Error('technical compatibility detail')
          error.code = code
          error.compatibility = { status: code === 'PLUGIN_INCOMPATIBLE' ? 'incompatible' : 'unknown' }
          throw error
        },
      },
      controller: { stop: async () => { stopped = true }, start: async () => {} },
      ensureProfile: async () => {},
      projectRoot: 'C:\\project',
      dshHome: 'C:\\dsh',
      qqBotBinding,
    })
    await assert.rejects(
      ipcMain.handlers.get('extensions:plugin-install')(undefined, {
        spec: '@community/example@1.0.0',
        allowUnknown: false,
      }),
      expected,
    )
    assert.equal(stopped, false)
    unregister()
  }
})

test('production plugin removal prepares staging before runtime downtime', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  const events = []
  const transaction = {
    result: { name: '@community/example', restartRequired: true },
    commit: async () => { events.push('commit') },
    rollback: async () => { events.push('rollback') },
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: {},
    getWindow: () => undefined,
    pluginManager: {
      prepareRemoval: async (name) => {
        events.push(`prepare:${name}`)
        return { name, staging: {} }
      },
      applyPreparedRemoval: async () => {
        events.push('activate')
        return transaction
      },
    },
    controller: {
      stop: async () => { events.push('stop') },
      start: async () => { events.push('start') },
    },
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  await ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/example')
  assert.deepEqual(events, [
    'prepare:@community/example',
    'stop',
    'activate',
    'ensure',
    'start',
    'commit',
  ])
  unregister()
})

test('extension shutdown quiesces active mutations and rejects queued work', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  let releaseRemoval
  let removalEntered
  const removalBarrier = new Promise((resolve) => { releaseRemoval = resolve })
  const removalSignal = new Promise((resolve) => { removalEntered = resolve })
  const events = []
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async (name) => {
        events.push(`remove:${name}`)
        removalEntered()
        await removalBarrier
        return { name, restartRequired: true }
    }),
    controller: {
      stop: async () => { events.push('stop') },
      start: async () => { events.push('start') },
    },
    ensureProfile: async () => { events.push('ensure') },
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const remove = ipcMain.handlers.get('extensions:plugin-remove')
  const active = remove(undefined, '@community/active')
  await removalSignal
  let quiesced = false
  const quiescing = unregister.quiesce().then(() => { quiesced = true })
  await assert.rejects(
    remove(undefined, '@community/queued'),
    /plugin changes are unavailable while the desktop is stopping/u,
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(quiesced, false)
  assert.deepEqual(events, ['stop', 'remove:@community/active'])

  releaseRemoval()
  await Promise.all([active, quiescing])
  assert.equal(quiesced, true)
  assert.deepEqual(events, ['stop', 'remove:@community/active', 'ensure', 'start'])
  unregister.resume()
  await unregister()
})

test('plugin mutations are rejected while QQ Bot binding can still change the profile', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false, binding: true, pending: false })
  qqBotBinding.start = () => ({ binding: true })
  qqBotBinding.cancel = () => ({ binding: false })
  qqBotBinding.unbind = async () => ({ bound: false })
  let stops = 0
  let removals = 0
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async () => { removals += 1 }),
    controller: {
      stop: async () => { stops += 1 },
      start: async () => {},
    },
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  await assert.rejects(
    ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/example'),
    /QQ Bot binding/u,
  )
  assert.equal(stops, 0)
  assert.equal(removals, 0)
  await unregister()
})

test('QQ Bot bind and unbind wait for plugin mutations while cancellation stays available', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  const qqCalls = []
  qqBotBinding.status = () => ({ bound: false, binding: false, pending: false })
  qqBotBinding.start = () => { qqCalls.push('bind'); return { binding: true } }
  qqBotBinding.cancel = () => { qqCalls.push('cancel'); return { binding: false } }
  qqBotBinding.unbind = async () => { qqCalls.push('unbind'); return { bound: false } }
  let releaseRemoval
  let removalEntered
  const removalBarrier = new Promise((resolve) => { releaseRemoval = resolve })
  const removalSignal = new Promise((resolve) => { removalEntered = resolve })
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async (name) => {
        removalEntered()
        await removalBarrier
        return { name, restartRequired: true }
    }),
    controller: { stop: async () => {}, start: async () => {} },
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const removal = ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/example')
  await removalSignal
  await assert.rejects(async () => ipcMain.handlers.get('extensions:qqbot-bind')(), /plugin change/u)
  await assert.rejects(async () => ipcMain.handlers.get('extensions:qqbot-unbind')(), /plugin change/u)
  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-cancel')(), { binding: false })
  assert.deepEqual(qqCalls, ['cancel'])

  releaseRemoval()
  await removal
  assert.deepEqual(await ipcMain.handlers.get('extensions:qqbot-bind')(), { binding: true })
  assert.deepEqual(qqCalls, ['cancel', 'bind'])
  await unregister()
})

test('extension shutdown quiesce times out instead of waiting forever for a plugin mutation', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  qqBotBinding.start = () => ({})
  qqBotBinding.cancel = () => ({})
  qqBotBinding.unbind = async () => ({})
  let releaseRemoval
  let removalEntered
  const removalBarrier = new Promise((resolve) => { releaseRemoval = resolve })
  const removalSignal = new Promise((resolve) => { removalEntered = resolve })
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: stagedRemovalManager(async () => {
        removalEntered()
        await removalBarrier
        return { name: '@community/active', restartRequired: true }
    }),
    controller: { stop: async () => {}, start: async () => {} },
    ensureProfile: async () => {},
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
  })

  const active = ipcMain.handlers.get('extensions:plugin-remove')(undefined, '@community/active')
  await removalSignal
  await assert.rejects(
    unregister.quiesce({ timeoutMs: 10 }),
    /plugin mutations timed out after 10ms/u,
  )

  releaseRemoval()
  await active
  await unregister()
})

test('extensions:profile-dir-open opens desktop profile directory', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-dir-open-'))
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  let openedPath
  const shell = {
    openPath: async (path) => {
      openedPath = path
      return ''
    },
  }
  let unregister
  try {
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell,
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => {}, start: async () => {} },
      ensureProfile: async () => {},
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
    })

    await ipcMain.handlers.get('extensions:profile-dir-open')()
    assert.equal(openedPath, join(dshHome, 'profiles', 'desktop'))
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset stops runtime, ensures profile, and restarts runtime', async () => {
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  const steps = []
  const controller = {
    stop: async () => { steps.push('stop') },
    start: async () => { steps.push('start') },
  }
  const ensureProfile = async () => { steps.push('ensureProfile') }
  const completeBlockedPluginRecovery = async () => {
    steps.push('completeBlockedPluginRecovery')
    return { resolved: true }
  }
  const unregister = registerExtensionIpc({
    ipcMain,
    dialog: {},
    shell: {},
    getWindow: () => undefined,
    pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
    controller,
    ensureProfile,
    projectRoot: 'C:\\project',
    dshHome: 'C:\\dsh',
    qqBotBinding,
    completeBlockedPluginRecovery,
  })

  const result = await ipcMain.handlers.get('extensions:profile-reset')()
  assert.equal(result.reset, true)
  assert.equal(result.archiveRecoveryResolved, true)
  assert.deepEqual(steps, ['stop', 'ensureProfile', 'start', 'completeBlockedPluginRecovery'])
  await unregister()
})

test('extensions:profile-reset-preview reports exact paths, bounded size, preservation, and old-backup reclaim', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-preview-'))
  let unregister
  try {
    const profilesDir = join(dshHome, 'profiles')
    const profileDir = join(profilesDir, 'desktop')
    await mkdir(join(profileDir, 'node_modules', 'community'), { recursive: true })
    await writeFile(join(profileDir, 'package.json'), '{"name":"desktop"}\n')
    await writeFile(join(profileDir, 'node_modules', 'community', 'index.js'), 'export {}\n')
    for (const timestamp of [100, 200, 300]) {
      const backup = join(profilesDir, `desktop.backup-${timestamp}`)
      await mkdir(backup, { recursive: true })
      await writeFile(join(backup, 'old.txt'), `backup-${timestamp}\n`)
    }
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => {}, start: async () => {} },
      ensureProfile: async () => {},
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
    })

    const preview = await ipcMain.handlers.get('extensions:profile-reset-preview')()
    assert.equal(preview.profileDirectory, profileDir)
    assert.equal(preview.pluginLoadDirectory, join(profileDir, 'node_modules'))
    assert.equal(preview.backupDirectory, `${profileDir}.backup-${preview.timestamp}`)
    assert.ok(preview.currentProfileBytes > 0)
    assert.ok(preview.availableBytes > preview.currentProfileBytes)
    assert.ok(preview.requiredFreeBytes > preview.currentProfileBytes)
    assert.equal(preview.spaceSufficient, true)
    assert.ok(preview.estimatedReclaimBytes > 0)
    assert.equal(preview.prunedBackupCount, 1)
    assert.equal(preview.estimateComplete, true)
    assert.ok(preview.cleanupScope.includes('third-party dependencies'))
    assert.ok(preview.preservedScope.includes('API and provider configuration'))
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset refuses insufficient disk space before stopping Runtime', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-space-'))
  let unregister
  try {
    const profileDir = join(dshHome, 'profiles', 'desktop')
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'profile.json'), '{}\n')
    let stops = 0
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => { stops += 1 }, start: async () => {} },
      ensureProfile: async () => {},
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
      getProfileResetAvailableBytes: async () => 1,
    })

    const preview = await ipcMain.handlers.get('extensions:profile-reset-preview')()
    assert.equal(preview.availableBytes, 1)
    assert.equal(preview.spaceSufficient, false)
    await assert.rejects(
      ipcMain.handlers.get('extensions:profile-reset')(undefined, { timestamp: preview.timestamp }),
      /requires \d+ free bytes but only 1 are available/u,
    )
    assert.equal(stops, 0)
    assert.equal(await readFile(join(profileDir, 'profile.json'), 'utf8'), '{}\n')
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset rejects a linked profile before stopping Runtime', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-link-'))
  let unregister
  try {
    const external = join(dshHome, 'external-profile')
    const profileDir = join(dshHome, 'profiles', 'desktop')
    await mkdir(external, { recursive: true })
    await mkdir(join(dshHome, 'profiles'), { recursive: true })
    await symlink(external, profileDir, 'junction')
    let stops = 0
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => { stops += 1 }, start: async () => {} },
      ensureProfile: async () => {},
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
    })

    await assert.rejects(
      ipcMain.handlers.get('extensions:profile-reset-preview')(),
      /requires a real directory/u,
    )
    await assert.rejects(
      ipcMain.handlers.get('extensions:profile-reset')(),
      /requires a real directory/u,
    )
    assert.equal(stops, 0)
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset preserves the old profile in a backup', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-success-'))
  let unregister
  try {
    const profileDir = join(dshHome, 'profiles', 'desktop')
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'original.txt'), 'original\n')
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => {}, start: async () => {} },
      ensureProfile: async () => {
        await mkdir(profileDir, { recursive: true })
        await writeFile(join(profileDir, 'fresh.txt'), 'fresh\n')
      },
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
    })

    const preview = await ipcMain.handlers.get('extensions:profile-reset-preview')()
    const result = await ipcMain.handlers.get('extensions:profile-reset')(undefined, { timestamp: preview.timestamp })
    assert.equal(result.reset, true)
    assert.equal(result.backupDirectory, preview.backupDirectory)
    assert.equal(await readFile(join(profileDir, 'fresh.txt'), 'utf8'), 'fresh\n')
    const entries = await readdir(join(dshHome, 'profiles'))
    const backups = entries.filter((name) => name.startsWith('desktop.backup-'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(join(dshHome, 'profiles', backups[0], 'original.txt'), 'utf8'), 'original\n')
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset restores the old profile when startup fails', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-rollback-'))
  let unregister
  try {
    const profileDir = join(dshHome, 'profiles', 'desktop')
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, 'original.txt'), 'original\n')
    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })
    let completionCalls = 0
    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: {
        stop: async () => {},
        start: async () => { throw new Error('runtime start failed') },
      },
      ensureProfile: async () => {
        await mkdir(profileDir, { recursive: true })
        await writeFile(join(profileDir, 'replacement.txt'), 'replacement\n')
      },
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
      completeBlockedPluginRecovery: async () => {
        completionCalls += 1
        return { resolved: true }
      },
    })

    await assert.rejects(
      ipcMain.handlers.get('extensions:profile-reset')(),
      /runtime start failed/u,
    )
    assert.equal(await readFile(join(profileDir, 'original.txt'), 'utf8'), 'original\n')
    await assert.rejects(readFile(join(profileDir, 'replacement.txt'), 'utf8'), { code: 'ENOENT' })
    assert.equal(completionCalls, 0)
    const entries = await readdir(join(dshHome, 'profiles'))
    assert.equal(entries.some((name) => name.startsWith('desktop.backup-')), false)
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('profile reset restores SDK settings inside a generated section without replaying managed activation', async () => {
  const { QQBOT_PATCH_START, QQBOT_PATCH_END, qqBotPatchSection } = await import('../src/extensions/qqbot-profile-patch.mjs')
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-sdk-'))
  const profileDir = join(dshHome, 'profiles', 'desktop')
  const patch = join(profileDir, 'cordis.patch.yml')
  const ipcMain = new FakeIpcMain()
  const qqBotBinding = new EventEmitter()
  qqBotBinding.status = () => ({ bound: false })
  let unregister
  try {
    await mkdir(profileDir, { recursive: true })
    const rows = [
      { id: 'im-qqbot', disabled: false },
      { id: 'client-hmr', config: { pollIntervalMs: 1250 } },
      { id: 'agent-default-model', config: { provider: 'test', model: 'local' } },
    ]
    await writeFile(patch, [QQBOT_PATCH_START, stringify(rows), QQBOT_PATCH_END].join('\n'))
    unregister = registerExtensionIpc({
      ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => {}, start: async () => {} },
      ensureProfile: async () => {
        await mkdir(profileDir, { recursive: true })
        await writeFile(patch, qqBotPatchSection(false))
      },
      projectRoot: dshHome, dshHome, qqBotBinding,
    })
    const result = await ipcMain.handlers.get('extensions:profile-reset')()
    assert.equal(result.reset, true)
    const restored = await readFile(patch, 'utf8')
    assert.ok(restored.startsWith(qqBotPatchSection(false)))
    assert.deepEqual(parse(restored), [{ id: 'im-qqbot', disabled: true }, ...rows.slice(1)])
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

test('extensions:profile-reset preserves user model providers and plugin configs from previous cordis.patch.yml', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-preserve-'))
  let unregister
  try {
    const profileDir = join(dshHome, 'profiles', 'desktop')
    await mkdir(profileDir, { recursive: true })
    const originalPatch = [
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            'openai-codex': {},
            'project-relay': {
              baseURL: 'https://relay.example.com',
              apiKey: 'test-key',
            },
          },
        },
      },
      {
        id: 'task-board',
        config: {
          autoSync: true,
        },
      },
      {
        id: 'custom-community-plugin',
        config: {
          mode: 'custom',
        },
      },
    ]
    await writeFile(join(profileDir, 'cordis.patch.yml'), stringify(originalPatch), 'utf8')

    const migrationsDir = join(dshHome, 'community', 'migrations')
    await mkdir(migrationsDir, { recursive: true })
    await writeFile(join(migrationsDir, 'dsh-0.1.7-settings.json'), JSON.stringify({ status: 'verified' }), 'utf8')

    const ipcMain = new FakeIpcMain()
    const qqBotBinding = new EventEmitter()
    qqBotBinding.status = () => ({ bound: false })

    unregister = registerExtensionIpc({
      ipcMain,
      dialog: {},
      shell: {},
      getWindow: () => undefined,
      pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
      controller: { stop: async () => {}, start: async () => {} },
      ensureProfile: async () => {
        await mkdir(profileDir, { recursive: true })
        const defaultPatch = [
          {
            id: 'llm-pi-ai',
            config: {
              providers: {
                'openai-codex': {},
              },
            },
          },
        ]
        await writeFile(join(profileDir, 'cordis.patch.yml'), stringify(defaultPatch), 'utf8')
      },
      projectRoot: 'C:\\project',
      dshHome,
      qqBotBinding,
    })

    const result = await ipcMain.handlers.get('extensions:profile-reset')()
    assert.equal(result.reset, true)

    const restoredPatch = parse(await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8'))
    const llm = restoredPatch.find(item => item.id === 'llm-pi-ai')
    assert.ok(llm, 'llm-pi-ai should exist')
    assert.deepEqual(llm.config.providers['project-relay'], {
      baseURL: 'https://relay.example.com',
      apiKey: 'test-key',
    })
    assert.ok(llm.config.providers['openai-codex'], 'openai-codex should be kept')

    const taskBoard = restoredPatch.find(item => item.id === 'task-board')
    assert.ok(taskBoard, 'task-board should be preserved')
    assert.equal(taskBoard.config.autoSync, true)

    const customPlugin = restoredPatch.find(item => item.id === 'custom-community-plugin')
    assert.ok(customPlugin, 'custom-community-plugin should be preserved')

    const updatedState = JSON.parse(await readFile(join(migrationsDir, 'dsh-0.1.7-settings.json'), 'utf8'))
    assert.equal(updatedState.status, 'pending')
  } finally {
    await unregister?.()
    await rm(dshHome, { recursive: true, force: true })
  }
})

for (const latestConfig of [
  { providers: { 'before-upgrade': { baseURL: 'http://127.0.0.1:12345/v1' }, 'after-upgrade': { baseURL: 'http://127.0.0.1:12346/v1', models: [{ id: 'new-model' }] } }, retries: 7 },
  { providers: { 'after-upgrade': { baseURL: 'http://127.0.0.1:12346/v1' } } },
  { providers: {} },
]) {
  test(`extensions:profile-reset retains the last model config with ${Object.keys(latestConfig.providers).length} providers`, async () => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-profile-reset-latest-models-'))
    let unregister
    try {
      const profileDir = join(dshHome, 'profiles', 'desktop')
      await mkdir(profileDir, { recursive: true })
      const originalPatch = stringify([
        { id: 'llm-pi-ai', config: { providers: { 'before-upgrade': { baseURL: 'http://127.0.0.1:12345/v1' } }, retries: 2 } },
        { id: 'llm-pi-ai', config: latestConfig },
        { id: 'llm-pi-ai', disabled: false },
      ])
      await writeFile(join(profileDir, 'cordis.patch.yml'), originalPatch, 'utf8')
      const ipcMain = new FakeIpcMain()
      const qqBotBinding = new EventEmitter()
      qqBotBinding.status = () => ({ bound: false })
      let startedConfig
      unregister = registerExtensionIpc({
        ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
        pluginManager: { inventory: async () => ({ plugins: [], skills: [] }) },
        controller: { stop: async () => {}, start: async () => {
          startedConfig = parse(await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')).find(item => item.id === 'llm-pi-ai').config
        } },
        ensureProfile: async () => {
          await mkdir(profileDir, { recursive: true })
          await writeFile(join(profileDir, 'cordis.patch.yml'), stringify([
            { id: 'llm-pi-ai', config: { providers: { 'openai-codex': {} }, retries: 4 } },
          ]), 'utf8')
        },
        projectRoot: 'C:\\project', dshHome, qqBotBinding,
      })
      const result = await ipcMain.handlers.get('extensions:profile-reset')()
      assert.equal(result.reset, true)
      assert.deepEqual(startedConfig, latestConfig)
      assert.equal(await readFile(join(result.backupDirectory, 'cordis.patch.yml'), 'utf8'), originalPatch)
      assert.equal(Object.hasOwn(startedConfig.providers, 'openai-codex'), false)
    } finally {
      await unregister?.()
      await rm(dshHome, { recursive: true, force: true })
    }
  })
}


test('Dock tools allow only task-board/ssh from the registered extensions owner', async () => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-dock-tools-'))
  const ipcMain = new FakeIpcMain(), opened = []
  const unregister = registerExtensionIpc({ ipcMain, dialog: {}, shell: {}, getWindow: () => undefined,
    pluginManager: {}, controller: {}, ensureProfile: async () => {}, projectRoot: dshHome, dshHome,
    qqBotBinding: new EventEmitter(), pluginRecovery: new EventEmitter(),
    openDesktopTool: async tool => { opened.push(tool); return { accepted: true } },
  })
  try {
    const open = ipcMain.handlers.get('extensions:tool-open')
    assert.equal(typeof open, 'function')
    assert.deepEqual(await open(undefined, 'task-board'), { accepted: true })
    assert.deepEqual(await open(undefined, 'ssh'), { accepted: true })
    for (const value of ['terminal', '../ssh', { tool: 'ssh' }, null]) {
      await assert.rejects(open(undefined, value), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    }
    await assert.rejects(open({ sender: {} }, 'ssh'))
    await assert.rejects(open(undefined, 'ssh', { command: 'unexpected' }), error => error.code === DESKTOP_ERROR_CODES.INVALID_ARGUMENT)
    assert.deepEqual(opened, ['task-board', 'ssh'])
  } finally { unregister(); await rm(dshHome, { recursive: true, force: true }) }
})
