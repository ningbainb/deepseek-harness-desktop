import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { writeOrderedJsonAtomic } from './atomic-write-adapter.mjs'

export const DEFAULT_SCREENSHOT_SHORTCUT = 'Alt+Shift+S'
export const SCREENSHOT_SHORTCUT = DEFAULT_SCREENSHOT_SHORTCUT
export const SCREENSHOT_SHORTCUT_PRESETS = Object.freeze([
  'Alt+Shift+S',
  'Alt+X',
  'Alt+A',
  'CommandOrControl+Alt+A',
  'F1',
])

const MODIFIER_ORDER = Object.freeze(['CommandOrControl', 'Control', 'Alt', 'Shift', 'Super'])
const PRIMARY_MODIFIERS = new Set(['CommandOrControl', 'Control', 'Alt', 'Super'])
const MODIFIER_ALIASES = new Map([
  ['cmdorctrl', 'CommandOrControl'],
  ['commandorcontrol', 'CommandOrControl'],
  ['cmd', 'CommandOrControl'],
  ['command', 'CommandOrControl'],
  ['meta', 'CommandOrControl'],
  ['ctrl', 'Control'],
  ['control', 'Control'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['shift', 'Shift'],
  ['super', 'Super'],
  ['win', 'Super'],
])
const SPECIAL_KEY_ALIASES = new Map([
  ['printscreen', 'PrintScreen'],
  ['prtsc', 'PrintScreen'],
  ['space', 'Space'],
  ['tab', 'Tab'],
  ['insert', 'Insert'],
  ['delete', 'Delete'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['up', 'Up'],
  ['arrowup', 'Up'],
  ['down', 'Down'],
  ['arrowdown', 'Down'],
  ['left', 'Left'],
  ['arrowleft', 'Left'],
  ['right', 'Right'],
  ['arrowright', 'Right'],
  ['plus', 'Plus'],
  ['minus', 'Minus'],
  ['equal', 'Equal'],
  ['bracketleft', 'BracketLeft'],
  ['bracketright', 'BracketRight'],
  ['backslash', 'Backslash'],
  ['semicolon', 'Semicolon'],
  ['quote', 'Quote'],
  ['comma', 'Comma'],
  ['period', 'Period'],
  ['slash', 'Slash'],
  ['backquote', 'Backquote'],
])
const BARE_ALLOWED_PATTERN = /^(?:F(?:[1-9]|1[0-9]|2[0-4])|PrintScreen)$/u
const RESERVED_EXACT_SHORTCUTS = new Set([
  'Alt+F4',
  'Alt+Tab',
  'Alt+Shift+Tab',
  'CommandOrControl+Tab',
  'Control+Tab',
  'Control+Alt+Delete',
  'CommandOrControl+Alt+Delete',
])
const RESERVED_SINGLE_PRIMARY_KEYS = new Set(['C', 'V', 'X', 'A', 'Z', 'Y', 'S', 'W', 'Q'])

function normalizeKeyToken(raw) {
  if (/^[a-z]$/iu.test(raw)) return raw.toUpperCase()
  if (/^[0-9]$/u.test(raw)) return raw
  const fnMatch = /^f([1-9]|1[0-9]|2[0-4])$/iu.exec(raw)
  if (fnMatch) return `F${fnMatch[1]}`
  return SPECIAL_KEY_ALIASES.get(raw.toLowerCase())
}

export function validateScreenshotShortcut(value) {
  if (value === undefined) return { ok: true, shortcut: DEFAULT_SCREENSHOT_SHORTCUT }
  if (value === '' || value === null) return { ok: true, shortcut: '' }
  if (typeof value !== 'string') return { ok: false, error: 'invalid-shortcut' }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, shortcut: '' }

  const rawParts = trimmed.split('+')
  if (rawParts.some(part => !part.trim())) return { ok: false, error: 'invalid-shortcut' }

  const modifiers = new Set()
  let keyToken
  for (const part of rawParts) {
    const token = part.trim()
    const mod = MODIFIER_ALIASES.get(token.toLowerCase())
    if (mod) {
      modifiers.add(mod)
      continue
    }
    const key = normalizeKeyToken(token)
    if (!key || keyToken !== undefined) return { ok: false, error: 'invalid-shortcut' }
    keyToken = key
  }
  if (!keyToken) return { ok: false, error: 'invalid-shortcut' }
  if (modifiers.has('CommandOrControl') && modifiers.has('Control')) {
    modifiers.delete('Control')
  }

  const orderedModifiers = MODIFIER_ORDER.filter(mod => modifiers.has(mod))
  const hasPrimary = orderedModifiers.some(mod => PRIMARY_MODIFIERS.has(mod))
  if (!hasPrimary && !BARE_ALLOWED_PATTERN.test(keyToken)) {
    return { ok: false, error: 'modifier-required' }
  }

  const normalized = orderedModifiers.length > 0
    ? `${orderedModifiers.join('+')}+${keyToken}`
    : keyToken

  if (RESERVED_EXACT_SHORTCUTS.has(normalized)) {
    return { ok: false, error: 'reserved-shortcut' }
  }
  if (orderedModifiers.length === 1
    && (orderedModifiers[0] === 'CommandOrControl' || orderedModifiers[0] === 'Control')
    && RESERVED_SINGLE_PRIMARY_KEYS.has(keyToken)) {
    return { ok: false, error: 'reserved-shortcut' }
  }
  return { ok: true, shortcut: normalized }
}

export function normalizeScreenshotShortcut(value) {
  const result = validateScreenshotShortcut(value)
  return result.ok ? result.shortcut : undefined
}

export function formatScreenshotShortcutLabel(shortcut, platform = process.platform) {
  if (!shortcut) return ''
  const darwin = platform === 'darwin'
  return shortcut
    .split('+')
    .map(part => {
      if (part === 'CommandOrControl') return darwin ? 'Cmd' : 'Ctrl'
      if (part === 'Control') return 'Ctrl'
      if (part === 'Alt') return darwin ? 'Option' : 'Alt'
      if (part === 'Super') return darwin ? 'Cmd' : 'Win'
      return part
    })
    .join('+')
}

export class DesktopScreenshotShortcutStore {
  constructor(path) {
    if (typeof path !== 'string' || path.length === 0) throw new TypeError('screenshot shortcut path is required')
    this.path = path
  }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8'))
      if (parsed?.schemaVersion === 1) {
        const checked = validateScreenshotShortcut(parsed.shortcut)
        if (checked.ok) return { shortcut: checked.shortcut, customized: true }
      }
    } catch {}
    return { shortcut: DEFAULT_SCREENSHOT_SHORTCUT, customized: false }
  }

  async save(shortcut) {
    const checked = validateScreenshotShortcut(shortcut)
    if (!checked.ok) throw new TypeError(`invalid screenshot shortcut: ${checked.error}`)
    await writeOrderedJsonAtomic(
      this.path,
      { schemaVersion: 1, shortcut: checked.shortcut },
      { mode: 0o600, dirMode: 0o700 },
    )
    return checked.shortcut
  }
}
const SCREENSHOT_PNG_LIMIT = 8 * 1024 * 1024
const SCREENSHOT_MAX_AXIS = 4096
const SCREENSHOT_PREVIEW_AXIS = 2560
const HIDE_MAIN_CAPTURE_DELAY_MS = 220
const START = 'desktop:screenshot-start'
const START_RESULT = 'desktop:screenshot-start-result'
const SELECTION = 'desktop:screenshot-selection'
const OVERLAY_PREVIEW = 'desktop:screenshot-overlay-preview'
const OVERLAY_READY = 'desktop:screenshot-overlay-ready'
const OVERLAY_FINISH = 'desktop:screenshot-overlay-finish'
const OVERLAY_CANCEL = 'desktop:screenshot-overlay-cancel'
const OVERLAY_HIDE_MAIN = 'desktop:screenshot-overlay-hide-main'
const overlayPath = fileURLToPath(new URL('./ui/screenshot-selection.html', import.meta.url))
const overlayPreload = fileURLToPath(new URL('./preload-screenshot-selection.cjs', import.meta.url))

export function screenshotThumbnailSize({ bounds, scaleFactor }) {
  const width = bounds.width * scaleFactor
  const height = bounds.height * scaleFactor
  const factor = Math.min(1, SCREENSHOT_MAX_AXIS / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) }
}

export function screenshotCrop(selection, size) {
  const { left, top, right, bottom } = selection ?? {}
  if (![left, top, right, bottom].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) return
  const x = Math.floor(Math.min(left, right) * size.width)
  const y = Math.floor(Math.min(top, bottom) * size.height)
  const width = Math.min(size.width, Math.ceil(Math.max(left, right) * size.width)) - x
  const height = Math.min(size.height, Math.ceil(Math.max(top, bottom) * size.height)) - y
  if (width >= 2 && height >= 2) return { x, y, width, height }
}

function resizeScreenshot(image, axis) {
  const { width, height } = image.getSize()
  if (Math.max(width, height) <= axis) return image
  return image.resize(width >= height ? { width: axis, quality: 'good' } : { height: axis, quality: 'good' })
}

function encodeScreenshot(image, axis) {
  let bytes = image.toPNG()
  while (bytes.byteLength > SCREENSHOT_PNG_LIMIT && axis > 512) {
    const ratio = Math.min(0.85, Math.sqrt(SCREENSHOT_PNG_LIMIT / bytes.byteLength) * 0.95)
    axis = Math.max(512, Math.floor(axis * ratio))
    bytes = resizeScreenshot(image, axis).toPNG()
  }
  if (bytes.length > 0 && bytes.byteLength <= SCREENSHOT_PNG_LIMIT) return Uint8Array.from(bytes)
}

function runtimeFrame(frame) {
  const url = URL.parse(frame?.url ?? '')
  return url?.protocol === 'dsh-runtime:' && url.host === 'app'
}

export function installDesktopScreenshotSelection({
  window, BrowserWindow, desktopCapturer, globalShortcut, screen, nativeImage,
  locale = 'zh-CN', initialShortcut = SCREENSHOT_SHORTCUT, onError,
}) {
  const main = window.webContents
  const mainIpc = main.ipc
  let current
  let disposed = false

  function frameIsCurrent(frame) {
    return !disposed && !window.isDestroyed() && !main.isDestroyed() && main.mainFrame === frame && runtimeFrame(frame)
  }

  function send(operation, phase, extra) {
    if (!frameIsCurrent(operation.frame)) return
    try {
      operation.frame.send(SELECTION, {
        requestId: operation.requestId,
        ...(operation.bindingToken ? { bindingToken: operation.bindingToken } : {}),
        phase,
        ...extra,
      })
      return true
    } catch {
      return false
    }
  }

  function finish(operation, phase, extra) {
    if (current !== operation) return
    current = undefined
    clearTimeout(operation.timer)
    clearTimeout(operation.recaptureTimer)
    if (operation.overlay && !operation.overlay.isDestroyed()) operation.overlay.destroy()
    if (!disposed && !window.isDestroyed() &&
      (operation.hidMainWindow || (phase === 'capture' && frameIsCurrent(operation.frame)))) {
      if (window.isMinimized?.()) window.restore?.()
      window.show()
      window.focus()
    }
    send(operation, phase, extra)
  }

  function cancel() {
    if (current) finish(current, 'cancel')
  }

  function createOverlay(operation, display, image) {
    const overlay = new BrowserWindow({
      ...display.bounds,
      show: false,
      frame: false,
      alwaysOnTop: true,
      autoHideMenuBar: true,
      backgroundColor: '#111827',
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      fullscreenable: false,
      webPreferences: {
        preload: overlayPreload,
        partition: 'dsh-screenshot-selection',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
      },
    })
    operation.overlay = overlay
    overlay.setAlwaysOnTop(true, 'screen-saver')
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    const contents = overlay.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    const active = () => current === operation && operation.overlay === overlay
    contents.on('render-process-gone', () => {
      if (active()) finish(operation, 'error', { message: 'selection-unavailable' })
    })
    overlay.once('closed', () => {
      if (active()) finish(operation, 'cancel')
    })
    const fromOverlay = (event, requestId) => active() && frameIsCurrent(operation.frame)
      && event.sender === contents && event.senderFrame === contents.mainFrame && requestId === operation.requestId
    contents.ipc.on(OVERLAY_READY, (event, requestId) => {
      if (!fromOverlay(event, requestId) || operation.ready) return
      operation.ready = true
      overlay.show()
      overlay.focus()
    })
    contents.ipc.on(OVERLAY_CANCEL, (event, requestId) => {
      if (fromOverlay(event, requestId)) finish(operation, 'cancel')
    })
    contents.ipc.on(OVERLAY_HIDE_MAIN, (event, requestId) => {
      if (!fromOverlay(event, requestId) || !operation.ready || operation.hidMainWindow) return
      operation.hidMainWindow = true
      operation.ready = false
      operation.overlay = undefined
      if (!overlay.isDestroyed()) overlay.destroy()
      if (!window.isDestroyed()) {
        if (typeof window.hide === 'function') window.hide()
        else window.minimize?.()
      }
      clearTimeout(operation.recaptureTimer)
      operation.recaptureTimer = setTimeout(() => {
        if (current !== operation || !frameIsCurrent(operation.frame)) return
        void capturePreview(operation)
      }, HIDE_MAIN_CAPTURE_DELAY_MS)
      operation.recaptureTimer.unref?.()
    })
    contents.ipc.on(OVERLAY_FINISH, (event, requestId, selection) => {
      if (!fromOverlay(event, requestId) || !operation.ready) return
      const rectangle = screenshotCrop(selection, image.getSize())
      if (!rectangle) return
      try {
        const crop = image.crop(rectangle)
        const bytes = !crop.isEmpty() && encodeScreenshot(crop, Math.max(rectangle.width, rectangle.height))
        if (bytes) finish(operation, 'capture', { bytes })
        else finish(operation, 'error', { message: 'image-too-large' })
      } catch {
        finish(operation, 'error', { message: 'capture-unavailable' })
      }
    })
    return overlay.loadFile(overlayPath).then(() => {
      if (!active() || !frameIsCurrent(operation.frame)) return
      const preview = resizeScreenshot(image, SCREENSHOT_PREVIEW_AXIS).toJPEG(92)
      if (!preview.length) return finish(operation, 'error', { message: 'capture-unavailable' })
      contents.mainFrame.send(OVERLAY_PREVIEW, {
        requestId: operation.requestId,
        bytes: Uint8Array.from(preview),
        locale,
        imageSize: image.getSize(),
        canHideMain: !operation.hidMainWindow,
      })
    })
  }

  async function capturePreview(operation) {
    try {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      operation.displayId = display.id
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: screenshotThumbnailSize(display) })
      if (current !== operation || !frameIsCurrent(operation.frame)) return
      const source = sources.find(item => item.display_id !== '' && String(item.display_id) === String(display.id))
        ?? (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined)
      let image = source?.thumbnail
      if (!image || image.isEmpty()) return finish(operation, 'error', { message: 'capture-unavailable' })
      const scale = image.getScaleFactors()[0]
      if (!image.getScaleFactors().includes(1)) {
        image = nativeImage.createFromBuffer(image.toPNG({ scaleFactor: scale }), { scaleFactor: 1 })
      }
      await createOverlay(operation, display, resizeScreenshot(image, SCREENSHOT_MAX_AXIS))
    } catch {
      finish(operation, 'error', { message: 'capture-unavailable' })
    }
  }

  function begin(bindingToken) {
    const frame = main.mainFrame
    if (current || !frameIsCurrent(frame)) return false
    const operation = { frame, requestId: randomUUID(), bindingToken }
    current = operation
    operation.timer = setTimeout(() => finish(operation, 'cancel'), 750)
    operation.timer.unref()
    if (send(operation, 'start')) return true
    finish(operation, 'cancel')
    return false
  }

  function eventFromFrame(event, frame) {
    return event.sender === main && event.senderFrame === frame && frameIsCurrent(frame)
  }

  const acknowledge = (event, requestId) => {
    const operation = current
    if (!operation || operation.accepted || operation.requestId !== requestId || !eventFromFrame(event, operation.frame)) return
    operation.accepted = true
    clearTimeout(operation.timer)
    operation.timer = setTimeout(() => finish(operation, 'error', { message: 'selection-unavailable' }), 60_000)
    operation.timer.unref()
    void capturePreview(operation)
  }
  const onNavigation = event => {
    if (event.isMainFrame && !event.isInPlace) cancel()
  }
  const onDisplayChange = (_event, display) => {
    if (current?.displayId === display.id) cancel()
  }
  mainIpc.handle(START, (event, bindingToken) => {
    if (!eventFromFrame(event, main.mainFrame) || typeof bindingToken !== 'string' || !/^[a-z0-9:_-]{1,128}$/iu.test(bindingToken)) return false
    return begin(bindingToken)
  })
  mainIpc.on(START_RESULT, acknowledge)
  main.on('did-start-navigation', onNavigation)
  main.on('render-process-gone', cancel)
  screen.on('display-removed', onDisplayChange)
  screen.on('display-metrics-changed', onDisplayChange)
  const initialChecked = validateScreenshotShortcut(initialShortcut)
  let activeShortcut = initialChecked.ok ? initialChecked.shortcut : DEFAULT_SCREENSHOT_SHORTCUT
  let ownsShortcut = false
  let recording = false
  let ownedBeforeRecording = false

  function registerAccelerator(accelerator) {
    if (!accelerator) return false
    try {
      return globalShortcut.register(accelerator, () => begin()) === true
    } catch {
      return false
    }
  }

  function unregisterCurrent() {
    if (!ownsShortcut || !activeShortcut) return
    try {
      globalShortcut.unregister(activeShortcut)
    } catch {}
    ownsShortcut = false
  }

  function getShortcutState() {
    return Object.freeze({
      shortcut: activeShortcut,
      defaultShortcut: DEFAULT_SCREENSHOT_SHORTCUT,
      registered: ownsShortcut,
      presets: SCREENSHOT_SHORTCUT_PRESETS,
    })
  }

  function setShortcut(nextInput) {
    if (disposed) return { ok: false, error: 'disposed', ...getShortcutState() }
    const checked = validateScreenshotShortcut(nextInput)
    if (!checked.ok) return { ok: false, error: checked.error, ...getShortcutState() }
    const next = checked.shortcut
    const prevShortcut = activeShortcut
    const prevOwned = ownsShortcut
    if (next === prevShortcut && (next === '' || ownsShortcut || recording)) {
      if (recording) {
        recording = false
        ownedBeforeRecording = false
        if (next) ownsShortcut = registerAccelerator(next)
      }
      return { ok: true, ...getShortcutState() }
    }
    const wasOwnedBeforeRecording = recording && ownedBeforeRecording
    unregisterCurrent()
    recording = false
    ownedBeforeRecording = false
    if (next === '') {
      activeShortcut = ''
      ownsShortcut = false
      return { ok: true, ...getShortcutState() }
    }
    if (!registerAccelerator(next)) {
      if (prevShortcut && (prevOwned || wasOwnedBeforeRecording)) {
        ownsShortcut = registerAccelerator(prevShortcut)
      }
      return { ok: false, error: 'shortcut-unavailable', attempted: next, ...getShortcutState() }
    }
    activeShortcut = next
    ownsShortcut = true
    return { ok: true, ...getShortcutState() }
  }

  function setRecording(active) {
    if (disposed) return getShortcutState()
    const next = active === true
    if (next === recording) return getShortcutState()
    recording = next
    if (recording) {
      ownedBeforeRecording = ownsShortcut
      unregisterCurrent()
    } else {
      const shouldRestore = ownedBeforeRecording
      ownedBeforeRecording = false
      if (activeShortcut && !ownsShortcut && shouldRestore) {
        ownsShortcut = registerAccelerator(activeShortcut)
      }
    }
    return getShortcutState()
  }

  if (activeShortcut) {
    ownsShortcut = registerAccelerator(activeShortcut)
    if (!ownsShortcut) onError?.('shortcut-unavailable')
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    recording = false
    cancel()
    unregisterCurrent()
    mainIpc.removeHandler(START)
    mainIpc.removeListener(START_RESULT, acknowledge)
    main.removeListener('did-start-navigation', onNavigation)
    main.removeListener('render-process-gone', cancel)
    screen.removeListener('display-removed', onDisplayChange)
    screen.removeListener('display-metrics-changed', onDisplayChange)
    window.removeListener('closed', dispose)
  }
  window.once('closed', dispose)
  return { dispose, getShortcutState, setShortcut, setRecording }
}
