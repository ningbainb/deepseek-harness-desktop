import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import {
  attachedWindowBounds,
  centeredWindowBounds,
  createDesktopWindowFactory,
  createMainWindow,
  installAttachedWindowPlacement,
  secondaryWindowWebPreferences,
  SECONDARY_WINDOW_PARTITION,
} from '../src/window-factory.mjs'

test('Dock opens centered on its display, including negative origins and small screens', () => {
  assert.deepEqual(centeredWindowBounds({ width: 960, height: 680 }, { x: -1920, y: 40, width: 1920, height: 1040 }), { x: -1440, y: 220, width: 960, height: 680 })
  assert.deepEqual(centeredWindowBounds({ width: 960, height: 680 }, { x: 0, y: 0, width: 800, height: 600 }), { x: 0, y: 0, width: 800, height: 600 })
})

class FakeWindow extends EventEmitter {
  destroyed = false

  constructor(bounds) {
    super()
    this.bounds = { ...bounds }
  }

  getBounds() { return { ...this.bounds } }

  setBounds(bounds) {
    this.bounds = { ...bounds }
    this.emit('move')
  }

  isDestroyed() { return this.destroyed }
}

function dockFixture() {
  const windows = []
  class Dock extends FakeWindow {
    loading = Promise.withResolvers()
    messages = []
    initialized = false
    webContents = Object.assign(new EventEmitter(), {
      session: { setPermissionRequestHandler() {} },
      setWindowOpenHandler() {},
      executeJavaScript: async () => { this.initialized = true },
      send: (channel, payload) => this.messages.push([channel, payload]),
    })
    setIcon() {}
    isMinimized() { return false }
    show() {}
    focus() {}
    loadFile() { windows.push(this); return this.loading.promise }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const factory = createDesktopWindowFactory({ BrowserWindow: Dock, surfaceRegistry: { register: () => () => {} } })
  return { windows, open: factory.createExtensionWindow }
}

test('Ctrl+K and tab opens wait for the same Dock renderer and navigate in request order', async () => {
  const { windows, open } = dockFixture()
  const first = open().then(dock => { dock.webContents.send('extensions:navigate', { destination: 'memory' }); return dock })
  const second = open({ tab: 'skills' })
  const third = open({ tab: 'plugins' })
  const [dock] = windows
  await new Promise(setImmediate)
  const early = dock.messages.slice()
  dock.loading.resolve()
  const opened = await Promise.all([first, second, third])
  assert.deepEqual(early, [])
  assert.equal(windows.length, 1)
  assert.ok(opened.every(window => window === dock))
  assert.deepEqual(dock.messages, [
    ['extensions:navigate', { destination: 'memory' }],
    ['extensions:navigate', { tab: 'skills' }],
    ['extensions:navigate', { tab: 'plugins' }],
  ])
})

for (const mode of ['close', 'failure']) test(`Dock ${mode} before ready releases queued opens without affecting a retry`, async () => {
  const { windows, open } = dockFixture()
  let finished = false
  const pending = Promise.allSettled([open(), open({ tab: 'skills' })]).then(results => { finished = true; return results })
  const [old] = windows
  if (mode === 'close') old.destroy()
  else old.loading.reject(new Error('load failed'))
  await new Promise(setImmediate)
  const released = finished
  const next = open()
  old.loading.resolve()
  windows[1]?.loading.resolve()
  const [results, fresh] = await Promise.all([pending, next])
  assert.equal(released, true)
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected'])
  assert.equal(old.isDestroyed(), true)
  assert.equal(old.initialized, false)
  assert.deepEqual(old.messages, [])
  assert.equal(fresh, windows[1])
  assert.equal(fresh.initialized, true)
  assert.equal(await open(), fresh)
})

test('primary and secondary window constructors preserve the hardened security contract', () => {
  const created = []
  function BrowserWindow(options) {
    created.push(options)
  }
  createMainWindow({
    BrowserWindow,
    appIcon: 'icon',
    productName: 'DSH',
    preload: 'main-preload.cjs',
    state: { width: 900, height: 700 },
  })
  const main = created[0]
  assert.equal(main.webPreferences.contextIsolation, true)
  assert.equal(main.webPreferences.sandbox, true)
  assert.equal(main.webPreferences.nodeIntegration, false)
  assert.equal(main.webPreferences.webSecurity, true)
  assert.equal(main.webPreferences.preload, 'main-preload.cjs')

  const secondary = secondaryWindowWebPreferences({ preload: 'secondary-preload.cjs' })
  assert.equal(secondary.partition, SECONDARY_WINDOW_PARTITION)
  assert.equal(secondary.contextIsolation, true)
  assert.equal(secondary.sandbox, true)
  assert.equal(secondary.nodeIntegration, false)
  assert.equal(secondary.webSecurity, true)
  assert.equal(secondary.preload, 'secondary-preload.cjs')
})

test('attached extension bounds prefer the parent side and never leave the display work area', () => {
  assert.deepEqual(
    attachedWindowBounds(
      { x: 100, y: 120, width: 700, height: 600 },
      { x: 0, y: 0, width: 300, height: 500 },
      { x: 0, y: 0, width: 1_400, height: 900 },
    ),
    { x: 812, y: 120, width: 300, height: 500 },
  )
  assert.deepEqual(
    attachedWindowBounds(
      { x: 1_100, y: -20, width: 280, height: 900 },
      { x: 0, y: 0, width: 500, height: 1_000 },
      { x: 0, y: 0, width: 1_400, height: 900 },
    ),
    { x: 588, y: 0, width: 500, height: 900 },
  )
})

test('extension placement follows parent changes, preserves manual movement, clamps displays, and cleans listeners', () => {
  const parent = new FakeWindow({ x: 100, y: 100, width: 600, height: 600 })
  const child = new FakeWindow({ x: 0, y: 0, width: 300, height: 500 })
  const screen = new EventEmitter()
  screen.getDisplayMatching = () => ({ workArea: { x: 0, y: 0, width: 1_400, height: 900 } })
  screen.getPrimaryDisplay = screen.getDisplayMatching

  const dispose = installAttachedWindowPlacement({ parentWindow: parent, childWindow: child, screen })
  assert.deepEqual(child.getBounds(), { x: 712, y: 100, width: 300, height: 500 })

  parent.bounds.x = 200
  parent.emit('move')
  assert.deepEqual(child.getBounds(), { x: 812, y: 100, width: 300, height: 500 })
  parent.bounds.width = 1_000
  parent.emit('maximize')
  assert.deepEqual(child.getBounds(), { x: 900, y: 100, width: 300, height: 500 })

  child.bounds = { x: 40, y: 60, width: 300, height: 500 }
  child.emit('move')
  parent.bounds.x = 50
  parent.emit('restore')
  assert.deepEqual(child.getBounds(), { x: 40, y: 60, width: 300, height: 500 })

  child.bounds = { x: 1_300, y: 850, width: 300, height: 500 }
  screen.emit('display-metrics-changed')
  assert.deepEqual(child.getBounds(), { x: 1_100, y: 400, width: 300, height: 500 })

  child.emit('closed')
  assert.equal(parent.listenerCount('move'), 0)
  assert.equal(parent.listenerCount('maximize'), 0)
  assert.equal(child.listenerCount('move'), 0)
  assert.equal(screen.listenerCount('display-metrics-changed'), 0)
  dispose()
})
