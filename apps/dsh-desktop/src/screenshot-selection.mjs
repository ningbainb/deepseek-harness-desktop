import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const SCREENSHOT_SHORTCUT = 'CommandOrControl+Alt+Shift+4'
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
  window, BrowserWindow, desktopCapturer, globalShortcut, screen, nativeImage, locale = 'zh-CN', onError,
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
    if ((phase === 'capture' || operation.hidMainWindow) && frameIsCurrent(operation.frame)) {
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
    contents.on('render-process-gone', () => finish(operation, 'error', { message: 'selection-unavailable' }))
    overlay.once('closed', () => {
      if (operation.retryingHidden && operation.overlay !== overlay) return
      finish(operation, 'cancel')
    })
    const fromOverlay = (event, requestId) => current === operation && frameIsCurrent(operation.frame)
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
      if (!fromOverlay(event, requestId) || !operation.ready || operation.retryingHidden) return
      operation.retryingHidden = true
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
        operation.retryingHidden = false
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
      if (current !== operation || !frameIsCurrent(operation.frame)) return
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
  let ownsShortcut = false
  try {
    ownsShortcut = globalShortcut.register(SCREENSHOT_SHORTCUT, () => begin()) === true
  } catch {}
  if (!ownsShortcut) onError?.('shortcut-unavailable')

  const dispose = () => {
    if (disposed) return
    disposed = true
    cancel()
    if (ownsShortcut) globalShortcut.unregister(SCREENSHOT_SHORTCUT)
    mainIpc.removeHandler(START)
    mainIpc.removeListener(START_RESULT, acknowledge)
    main.removeListener('did-start-navigation', onNavigation)
    main.removeListener('render-process-gone', cancel)
    screen.removeListener('display-removed', onDisplayChange)
    screen.removeListener('display-metrics-changed', onDisplayChange)
    window.removeListener('closed', dispose)
  }
  window.once('closed', dispose)
  return { dispose }
}
