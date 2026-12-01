import { runBestEffort } from './best-effort-events.mjs'
import { desktopRuntimeOrigin } from './runtime-origin.mjs'

export const EXTERNAL_URL_OPEN_CHANNEL = 'desktop:external-url-open'
export const RELAY_BROWSER_SETTLE_CHANNEL = 'desktop:relay-browser-settle'

export function trustedExternalUrl(target, runtimeOrigin) {
  if (typeof target !== 'string' || target.length > 8192 || /[\u0000-\u0020\u007f]/u.test(target)) return undefined
  try {
    const url = new URL(target)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined
    const runtime = desktopRuntimeOrigin(runtimeOrigin)
    if (runtime !== undefined && desktopRuntimeOrigin(url.href) === runtime) return undefined
    return url.href
  } catch {
    return undefined
  }
}

export function installTrustedExternalOpenPolicy({ webContents, getRuntimeOrigin, openExternal, relayReturn, ownerWindow }) {
  if (typeof webContents.ipc?.handle !== 'function') return
  const trustedOrigin = event => {
    const runtime = desktopRuntimeOrigin(getRuntimeOrigin())
    if (runtime === undefined || event.senderFrame !== webContents.mainFrame
      || desktopRuntimeOrigin(event.senderFrame?.url) !== runtime) {
      throw new Error('external URL sender is not the active Runtime main frame')
    }
    return runtime
  }
  if (relayReturn && ownerWindow) webContents.ipc.handle(RELAY_BROWSER_SETTLE_CHANNEL, (event, receipt) => {
    trustedOrigin(event)
    return relayReturn.settle(event.senderFrame, receipt)
  })
  webContents.ipc.handle(EXTERNAL_URL_OPEN_CHANNEL, async (event, target) => {
    const runtime = trustedOrigin(event)
    const url = trustedExternalUrl(target, runtime)
    if (url === undefined) throw new Error('external URL target is not an allowed web URL')
    await openExternal(url)
    relayReturn?.opened(url, event.senderFrame, ownerWindow)
    return true
  })
}

export function classifyNavigation(target, runtimeOrigin) {
  let url
  try {
    url = new URL(target)
  } catch {
    return 'deny'
  }
  const expectedOrigin = desktopRuntimeOrigin(runtimeOrigin)
  if (expectedOrigin !== undefined && desktopRuntimeOrigin(url.href) === expectedOrigin) return 'allow'
  if (url.protocol === 'https:') return 'external'
  return 'deny'
}

export function isOAuthPopupBootstrap(target) {
  return target === 'about:blank'
}

export function isOfficialAccountAuthorization(target) {
  try {
    const url = new URL(target)
    return url.origin === 'https://platform.deepseek.com'
      && url.pathname === '/dsh/authorize'
      && !url.username && !url.password && !url.hash
  } catch {
    return false
  }
}

function closePopupSoon(browserWindow) {
  setImmediate(() => {
    if (!browserWindow.isDestroyed()) browserWindow.close()
  })
}

function installOAuthPopupPolicy({ browserWindow, openExternal, onError }) {
  const popupContents = browserWindow.webContents
  popupContents.on('will-navigate', (event, target) => {
    if (isOAuthPopupBootstrap(target)) return
    event.preventDefault()
    if (classifyNavigation(target) === 'external') runBestEffort(() => openExternal(target), onError)
    closePopupSoon(browserWindow)
  })
  popupContents.on('will-attach-webview', (event) => event.preventDefault())
  popupContents.setWindowOpenHandler(({ url }) => {
    if (classifyNavigation(url) === 'external') runBestEffort(() => openExternal(url), onError)
    return { action: 'deny' }
  })
}

export function installNavigationPolicy({ webContents, getRuntimeOrigin, openExternal, onError = () => {}, relayReturn, ownerWindow }) {
  installTrustedExternalOpenPolicy({ webContents, getRuntimeOrigin, openExternal, relayReturn, ownerWindow })
  webContents.on('did-navigate', (_event, target) => {
    const runtime = desktopRuntimeOrigin(getRuntimeOrigin())
    if (!runtime || desktopRuntimeOrigin(target) !== runtime) return
    const history = webContents.navigationHistory
    const index = history.getActiveIndex()
    // Crossing from the shell (including recovery) starts a new Runtime
    // history. Chromium can traverse a startup document without will-navigate.
    if (index > 0 && desktopRuntimeOrigin(history.getEntryAtIndex(index - 1)?.url) !== runtime) {
      history.clear()
    }
  })
  const isSrcdoc = (url) => typeof url === 'string' && /^about:srcdoc(?:[?#]|$)/u.test(url)
  const blockSrcdocNavigation = (event) => {
    // An opaque sandbox isolates the host document but does not prevent the
    // preview from navigating itself. Keep srcdoc renderers in their document.
    if ((isSrcdoc(event.frame?.url) || isSrcdoc(event.initiator?.url)) && !isSrcdoc(event.url)) {
      event.preventDefault()
    }
  }
  webContents.on('will-frame-navigate', blockSrcdocNavigation)
  webContents.on('will-redirect', blockSrcdocNavigation)
  webContents.on('will-navigate', (event, target) => {
    const decision = classifyNavigation(target, getRuntimeOrigin())
    if (decision === 'allow') return
    event.preventDefault()
  })
  webContents.on('will-attach-webview', (event) => event.preventDefault())
  webContents.setWindowOpenHandler(({ url }) => {
    if (isOfficialAccountAuthorization(url)) {
      runBestEffort(() => openExternal(url), onError)
      return { action: 'deny' }
    }
    if (isOAuthPopupBootstrap(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          show: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
          },
        },
      }
    }
    // Renderer-owned popups are never promoted to the system browser. The
    // main process exposes explicit Help/community actions for intentional
    // external navigation, while the hidden about:blank bootstrap below is
    // reserved for the Codex OAuth handoff.
    return { action: 'deny' }
  })
  webContents.on('did-create-window', (browserWindow, details) => {
    if (!isOAuthPopupBootstrap(details.url)) {
      browserWindow.close()
      return
    }
    installOAuthPopupPolicy({ browserWindow, openExternal, onError })
  })
}
