import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_SCREENSHOT_SHORTCUT,
  DesktopScreenshotShortcutStore,
  formatScreenshotShortcutLabel,
  installDesktopScreenshotSelection,
  normalizeScreenshotShortcut,
  SCREENSHOT_SHORTCUT,
  screenshotCrop,
  screenshotThumbnailSize,
  validateScreenshotShortcut,
} from '../src/screenshot-selection.mjs'

function fixture(t) {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 2, bounds: { x: -2560, y: -40, width: 2560, height: 1440 }, scaleFactor: 1.5 },
  ]
  const main = new EventEmitter()
  const contents = new EventEmitter()
  const sent = new EventEmitter()
  const overlays = new EventEmitter()
  const frames = []
  const requests = []
  const selected = []
  const hotkeys = new Map()
  let cropCalls = 0
  let closed = false
  contents.ipc = new EventEmitter()
  contents.ipc.handle = (channel, callback) => contents.ipc.on(channel, callback)
  contents.ipc.removeHandler = channel => contents.ipc.removeAllListeners(channel)
  contents.mainFrame = {
    url: 'dsh-runtime://app/conversation',
    send(channel, payload) { frames.push(payload); sent.emit(payload.phase, payload) },
  }
  contents.isDestroyed = () => closed
  let hideCalls = 0
  let showCalls = 0
  Object.assign(main, {
    webContents: contents,
    isDestroyed: () => closed,
    isMinimized: () => false,
    hide() { hideCalls++ },
    show() { showCalls++ },
    focus() {},
  })
  const screen = new EventEmitter()
  Object.assign(screen, { getCursorScreenPoint: () => ({ x: -50, y: 150 }), getDisplayNearestPoint: () => displays[1], getAllDisplays: () => displays })
  const picture = {
    isEmpty: () => false,
    getScaleFactors: () => [1],
    getSize: () => ({ width: 3840, height: 2160 }),
    resize: () => ({ toJPEG: () => Buffer.from([255, 216, 255, 217]) }),
    crop(rectangle) {
      cropCalls++
      selected.push(rectangle)
      return { isEmpty: () => false, toPNG: () => Buffer.from([137, 80, 78, 71]) }
    },
  }
  class FakeOverlay extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = new EventEmitter()
      this.webContents.ipc = new EventEmitter()
      this.webContents.setWindowOpenHandler = () => {}
      this.webContents.mainFrame = { send: (channel, payload) => {
        assert.equal(channel, 'desktop:screenshot-overlay-preview')
        this.preview = payload
        overlays.emit('preview', this)
      } }
    }
    loadFile() { return Promise.resolve() }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    show() { this.shown = true }
    focus() {}
    isDestroyed() { return this.destroyed === true }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const widget = installDesktopScreenshotSelection({
    window: main,
    BrowserWindow: FakeOverlay,
    desktopCapturer: { async getSources(options) { requests.push(options); return [{ display_id: '2', thumbnail: picture }] } },
    globalShortcut: {
      register(key, callback) { hotkeys.set(key, callback); return true },
      unregister(key) { hotkeys.delete(key) },
    },
    screen,
    nativeImage: {},
    locale: 'zh-CN',
  })
  t.after(() => { closed = true; widget.dispose() })
  const emitMain = (channel, ...args) => contents.ipc.emit(channel, { sender: contents, senderFrame: contents.mainFrame }, ...args)
  const emitOverlay = (overlay, channel, ...args) => overlay.webContents.ipc.emit(channel,
    { sender: overlay.webContents, senderFrame: overlay.webContents.mainFrame }, ...args)
  return {
    displays, contents, frames, sent, overlays, requests, selected, screen, hotkeys, emitMain, emitOverlay,
    cropCalls: () => cropCalls, hideCalls: () => hideCalls, showCalls: () => showCalls,
  }
}

test('maps normalized overlay selection onto a high DPI capture and bounds the request size', () => {
  assert.deepEqual(screenshotThumbnailSize({ bounds: { width: 3840, height: 2160 }, scaleFactor: 1.5 }), { width: 4096, height: 2304 })
  assert.deepEqual(screenshotCrop({ left: 0.75, top: 0.75, right: 0.25, bottom: 0.25 }, { width: 3840, height: 2160 }),
    { x: 960, y: 540, width: 1920, height: 1080 })
  assert.equal(screenshotCrop({ left: 0.5, top: 0.5, right: 0.5, bottom: 0.9 }, { width: 3840, height: 2160 }), undefined)
  assert.equal(screenshotCrop({ left: 0, top: 0, right: 1, bottom: Infinity }, { width: 3840, height: 2160 }), undefined)
})

test('global hotkey waits for the pinned conversation before capture and returns only the selected PNG', async t => {
  const f = fixture(t)
  f.hotkeys.get(SCREENSHOT_SHORTCUT)()
  const start = f.frames.at(-1)
  assert.equal(start.phase, 'start')
  assert.deepEqual(f.requests, [])
  f.contents.ipc.emit('desktop:screenshot-start-result', { sender: f.contents, senderFrame: {} }, start.requestId)
  assert.deepEqual(f.requests, [])
  const ready = once(f.overlays, 'preview')
  f.emitMain('desktop:screenshot-start-result', start.requestId)
  const [overlay] = await ready
  assert.deepEqual(f.requests[0], { types: ['screen'], thumbnailSize: { width: 3840, height: 2160 } })
  assert.equal(overlay.options.x, -2560)
  assert.equal(overlay.options.y, -40)
  assert.equal(overlay.shown, undefined)
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-ready', start.requestId)
  assert.equal(overlay.shown, true)
  const result = once(f.sent, 'capture')
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-finish', start.requestId, { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 })
  const [capture] = await result
  assert.deepEqual(f.selected, [{ x: 960, y: 540, width: 1920, height: 1080 }])
  assert.deepEqual([...capture.bytes], [137, 80, 78, 71])
  assert.equal(capture.requestId, start.requestId)
  assert.equal(overlay.destroyed, true)
})

test('navigation cancels an in-flight capture and discards the pending result', async t => {
  const f = fixture(t)
  f.hotkeys.get(SCREENSHOT_SHORTCUT)()
  const { requestId } = f.frames.at(-1)
  const ready = once(f.overlays, 'preview')
  f.emitMain('desktop:screenshot-start-result', requestId)
  const [overlay] = await ready
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-ready', requestId)
  f.contents.emit('did-start-navigation', { isMainFrame: true, isInPlace: false })
  assert.equal(overlay.destroyed, true)
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-finish', requestId, { left: 0, top: 0, right: 1, bottom: 1 })
  assert.equal(f.cropCalls(), 0)
  assert.ok(!f.frames.some(frame => frame.phase === 'capture'))
})

test('hide-main recapture hides the main window, opens a fresh overlay without cancelling, and restores on cancel', async t => {
  const f = fixture(t)
  f.hotkeys.get(SCREENSHOT_SHORTCUT)()
  const { requestId } = f.frames.at(-1)
  const firstReady = once(f.overlays, 'preview')
  f.emitMain('desktop:screenshot-start-result', requestId)
  const [firstOverlay] = await firstReady
  assert.deepEqual(firstOverlay.preview.imageSize, { width: 3840, height: 2160 })
  assert.equal(firstOverlay.preview.canHideMain, true)
  f.emitOverlay(firstOverlay, 'desktop:screenshot-overlay-ready', requestId)

  const secondReady = once(f.overlays, 'preview')
  f.emitOverlay(firstOverlay, 'desktop:screenshot-overlay-hide-main', requestId)
  assert.equal(firstOverlay.destroyed, true)
  assert.equal(f.hideCalls(), 1)
  assert.ok(!f.frames.some(frame => frame.phase === 'cancel'), 're-capturing must not cancel the session')

  const [secondOverlay] = await secondReady
  assert.equal(secondOverlay.preview.canHideMain, false)
  f.emitOverlay(secondOverlay, 'desktop:screenshot-overlay-ready', requestId)
  f.emitOverlay(firstOverlay, 'desktop:screenshot-overlay-finish', requestId, { left: 0, top: 0, right: 1, bottom: 1 })
  firstOverlay.webContents.emit('render-process-gone')
  assert.equal(f.cropCalls(), 0)
  assert.equal(secondOverlay.isDestroyed(), false)

  const cancelled = once(f.sent, 'cancel')
  f.emitOverlay(secondOverlay, 'desktop:screenshot-overlay-cancel', requestId)
  await cancelled
  assert.equal(f.showCalls(), 1, 'cancelling after hide-main must restore the main window')
})

test('renderer loss during hidden recapture restores the window without sending to another frame', async t => {
  const f = fixture(t)
  f.hotkeys.get(SCREENSHOT_SHORTCUT)()
  const { requestId } = f.frames.at(-1)
  const preview = once(f.overlays, 'preview')
  f.emitMain('desktop:screenshot-start-result', requestId)
  const [overlay] = await preview
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-ready', requestId)
  f.emitOverlay(overlay, 'desktop:screenshot-overlay-hide-main', requestId)
  f.contents.mainFrame = { ...f.contents.mainFrame }
  f.contents.emit('render-process-gone')
  assert.equal(f.showCalls(), 1)
  assert.deepEqual(f.frames.map(frame => frame.phase), ['start'])
})

test('screenshot shortcut defaults to Alt+Shift+S and validates custom accelerators', () => {
  assert.equal(DEFAULT_SCREENSHOT_SHORTCUT, 'Alt+Shift+S')
  assert.equal(SCREENSHOT_SHORTCUT, 'Alt+Shift+S')
  assert.equal(normalizeScreenshotShortcut(undefined), 'Alt+Shift+S')
  assert.equal(normalizeScreenshotShortcut('ctrl+alt+a'), 'Control+Alt+A')
  assert.equal(normalizeScreenshotShortcut('cmdorctrl+alt+a'), 'CommandOrControl+Alt+A')
  assert.equal(normalizeScreenshotShortcut('option+x'), 'Alt+X')
  assert.equal(normalizeScreenshotShortcut('f1'), 'F1')
  assert.equal(normalizeScreenshotShortcut(''), '')
  assert.equal(formatScreenshotShortcutLabel('CommandOrControl+Alt+A', 'win32'), 'Ctrl+Alt+A')
  assert.equal(formatScreenshotShortcutLabel('CommandOrControl+Alt+A', 'darwin'), 'Cmd+Option+A')

  assert.deepEqual(validateScreenshotShortcut('a'), { ok: false, error: 'modifier-required' })
  assert.deepEqual(validateScreenshotShortcut('Shift+A'), { ok: false, error: 'modifier-required' })
  assert.deepEqual(validateScreenshotShortcut('Ctrl+C'), { ok: false, error: 'reserved-shortcut' })
  assert.deepEqual(validateScreenshotShortcut('Alt+F4'), { ok: false, error: 'reserved-shortcut' })
  assert.deepEqual(validateScreenshotShortcut('Alt+Shift'), { ok: false, error: 'invalid-shortcut' })
})

test('DesktopScreenshotShortcutStore persists custom shortcuts and falls back on corrupt files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-screenshot-shortcut-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'desktop-screenshot-shortcut.json')
  const store = new DesktopScreenshotShortcutStore(path)

  assert.deepEqual(await store.load(), { shortcut: 'Alt+Shift+S', customized: false })
  await store.save('alt+x')
  assert.deepEqual(await store.load(), { shortcut: 'Alt+X', customized: true })
  await store.save('')
  assert.deepEqual(await store.load(), { shortcut: '', customized: true })

  await writeFile(path, '{not json', 'utf8')
  assert.deepEqual(await store.load(), { shortcut: 'Alt+Shift+S', customized: false })
})

test('shortcut rebinding supports live updates, recording pause/resume, disable, and conflict rollback', async t => {
  const f = fixture(t)
  assert.equal(f.hotkeys.has('Alt+Shift+S'), true)

  f.hotkeys.set('Alt+Q', undefined)
  const originalRegister = f.hotkeys
  assert.equal(originalRegister.has('Alt+Shift+S'), true)

  const main = new EventEmitter()
  const contents = new EventEmitter()
  contents.ipc = new EventEmitter()
  contents.ipc.handle = (channel, callback) => contents.ipc.on(channel, callback)
  contents.ipc.removeHandler = channel => contents.ipc.removeAllListeners(channel)
  contents.mainFrame = { url: 'dsh-runtime://app/conversation', send() {} }
  contents.isDestroyed = () => false
  main.webContents = contents
  main.isDestroyed = () => false

  const active = new Map()
  const blocked = new Set(['Alt+Z'])
  const widget = installDesktopScreenshotSelection({
    window: main,
    BrowserWindow: class {},
    desktopCapturer: { async getSources() { return [] } },
    globalShortcut: {
      register(key, cb) {
        if (blocked.has(key)) return false
        active.set(key, cb)
        return true
      },
      unregister(key) {
        active.delete(key)
      },
    },
    screen: new EventEmitter(),
    nativeImage: {},
  })
  t.after(() => widget.dispose())

  assert.equal(active.has('Alt+Shift+S'), true)
  const pauseState = widget.setRecording(true)
  assert.equal(pauseState.registered, false)
  assert.equal(active.has('Alt+Shift+S'), false)
  const resumeState = widget.setRecording(false)
  assert.equal(resumeState.registered, true)
  assert.equal(active.has('Alt+Shift+S'), true)

  const rebound = widget.setShortcut('Alt+X')
  assert.equal(rebound.ok, true)
  assert.equal(rebound.shortcut, 'Alt+X')
  assert.equal(rebound.registered, true)
  assert.equal(active.has('Alt+Shift+S'), false)
  assert.equal(active.has('Alt+X'), true)

  const conflict = widget.setShortcut('Alt+Z')
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error, 'shortcut-unavailable')
  assert.equal(conflict.shortcut, 'Alt+X')
  assert.equal(conflict.registered, true)
  assert.equal(active.has('Alt+X'), true)

  const disabled = widget.setShortcut('')
  assert.equal(disabled.ok, true)
  assert.equal(disabled.shortcut, '')
  assert.equal(disabled.registered, false)
  assert.equal(active.has('Alt+X'), false)
})
