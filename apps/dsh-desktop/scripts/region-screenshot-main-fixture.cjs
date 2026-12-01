const { desktopCapturer, globalShortcut, nativeImage, screen } = require('electron')

const shortcut = 'CommandOrControl+Alt+Shift+4'
const register = globalShortcut.register.bind(globalShortcut)
const fixture = { captures: 0, startFromShortcut: undefined }

// Keep Electron's real registration and expose its callback so the test can
// exercise the app path without delivering keystrokes to the user's desktop.
globalShortcut.register = (accelerator, callback) => {
  const registered = register(accelerator, callback)
  if (registered && accelerator === shortcut) fixture.startFromShortcut = callback
  return registered
}

// Replace the source before the app registers any screenshot entry point.
desktopCapturer.getSources = async () => {
  const bitmap = Buffer.alloc(320 * 240 * 4)
  bitmap.fill(Buffer.from([103, 49, 21, 255]))
  const region = Buffer.from([31, 97, 193 + fixture.captures, 255])
  for (let row = 48; row < 144; row++) {
    bitmap.fill(region, (row * 320 + 64) * 4, (row * 320 + 192) * 4)
  }
  const thumbnail = nativeImage.createFromBitmap(bitmap, { width: 320, height: 240 })
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  fixture.captures++
  return [{ display_id: String(display.id), thumbnail }]
}

globalThis.regionScreenshotFixture = fixture
