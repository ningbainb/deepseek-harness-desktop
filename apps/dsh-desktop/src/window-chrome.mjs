import { normalizeWindowPalette } from './window-palette.mjs'
import { SKIN_CASCADE_ORDER } from './skin-cascade.mjs'

export const WINDOW_CHROME_HEIGHT = 32

const WINDOW_CHROME_ID = 'dsh-desktop-window-chrome'

export const WINDOW_CHROME_THEMES = Object.freeze({
  dark: Object.freeze({ color: '#071117', symbolColor: '#d9edf4' }),
  light: Object.freeze({ color: '#f7f8fa', symbolColor: '#1f2937' }),
})

export function normalizeWindowChromeTheme(value) {
  if (typeof value !== 'string' || !(value in WINDOW_CHROME_THEMES)) {
    throw new TypeError(`invalid window chrome theme: ${JSON.stringify(value)}`)
  }
  return value
}

const windowChromeThemes = new WeakMap()
const windowPalettes = new WeakMap()
export function getWindowPalette(browserWindow) { return windowPalettes.get(browserWindow) ?? null }

export function getWindowChromeTheme(browserWindow) {
  return windowChromeThemes.get(browserWindow) ?? 'dark'
}

export function setWindowChromeTheme(browserWindow, rawTheme, rawPalette) {
  const theme = normalizeWindowChromeTheme(rawTheme)
  const palette = normalizeWindowPalette(rawPalette)
  if (browserWindow && palette !== undefined) windowPalettes.set(browserWindow, palette)
  const activePalette = getWindowPalette(browserWindow)
  if (browserWindow) windowChromeThemes.set(browserWindow, theme)
  browserWindow?.setTitleBarOverlay?.({
    ...WINDOW_CHROME_THEMES[theme],
    ...(activePalette ? { color: activePalette.background, symbolColor: activePalette.foreground } : {}),
    height: WINDOW_CHROME_HEIGHT,
  })
  return theme
}

const WINDOW_CHROME_LAYOUT_CSS = `
:root {
  --dsh-desktop-window-chrome-height: ${WINDOW_CHROME_HEIGHT}px;
  --dsh-desktop-skin-top-inset: 0px;
  --dsh-desktop-skin-bottom-inset: 0px;
  --dsh-desktop-content-top: calc(var(--dsh-desktop-window-chrome-height) + var(--dsh-desktop-skin-top-inset));
  --dsh-desktop-content-height: calc(100vh - var(--dsh-desktop-content-top) - var(--dsh-desktop-skin-bottom-inset));
}

html[data-dsh-desktop-window-chrome="true"] body:has(> #${WINDOW_CHROME_ID}) {
  box-sizing: border-box !important;
  height: 100vh !important;
  min-height: 0 !important;
  padding-top: var(--dsh-desktop-content-top) !important;
}

/* The DSH web shell may pin #root to the viewport with fixed/absolute
   positioning, which ignores body padding. Bound the application root to the
   physical area below the native caption overlay in both positioned and
   normal-flow layouts. */
html[data-dsh-desktop-window-chrome="true"] body > #root {
  box-sizing: border-box !important;
  height: var(--dsh-desktop-content-height) !important;
  min-height: 0 !important;
  max-height: var(--dsh-desktop-content-height) !important;
}

html[data-dsh-desktop-window-chrome="true"] body > #root.dsh-desktop-viewport-root,
html[data-dsh-desktop-window-chrome="true"] body > #root[style*="fixed"],
html[data-dsh-desktop-window-chrome="true"] body > #root[style*="absolute"] {
  top: var(--dsh-desktop-content-top) !important;
}

html[data-dsh-desktop-window-chrome="true"] body > #root [data-dsh-frame] {
  min-height: 0 !important;
  max-height: 100% !important;
  height: 100% !important;
  overflow: clip !important;
}

/* On narrow Desktop windows, the native drawer already has an interactive
   mask. The legacy responsive pseudo-element sits above the whole drawer. */
html[data-dsh-desktop-window-chrome="true"] [data-dsh-frame][data-sidebar-drawer]:has(> [data-sidebar-mask])::after {
  content: none !important;
}

/* Native Sidebar fullscreen is viewport-fixed, outside the padded root flow.
   Reserve the same caption area without overriding native tab placement. */
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel="push"][data-sidebar-right-open] {
  max-width: 100% !important;
}

html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel="fullscreen"] {
  top: var(--dsh-desktop-window-chrome-height) !important;
  height: calc(100vh - var(--dsh-desktop-window-chrome-height)) !important;
  max-height: calc(100vh - var(--dsh-desktop-window-chrome-height)) !important;
}

/* Optional skins render their own decorative fixed title bar outside #root.
   Keep it visible, but never underneath the native Desktop controls. */
html[data-dsh-desktop-window-chrome="true"] body > [data-skin-chrome="titlebar"] {
  transform: translateY(var(--dsh-desktop-window-chrome-height)) !important;
}
`

export const WINDOW_CHROME_CSS = `${SKIN_CASCADE_ORDER}
@layer dsh-desktop-invariants {
${WINDOW_CHROME_LAYOUT_CSS}

/* Deliverable cards and produced files support native external drag-and-drop */
[data-presented-file],
[data-presented-file] button,
[data-produced-files-row] button {
  -webkit-user-drag: element !important;
}

#${WINDOW_CHROME_ID} {
  -webkit-app-region: drag;
  box-sizing: border-box;
  position: fixed;
  z-index: 2147483647;
  top: 0;
  right: 0;
  left: 0;
  display: flex;
  height: var(--dsh-desktop-window-chrome-height);
  align-items: center;
  padding: 0 140px 0 10px;
  overflow: visible;
  background-color: var(--dsh-desktop-chrome-bg, #071117);
  isolation: isolate;
  user-select: none;
}

html[data-dsh-desktop-chrome-theme="dark"] {
  --dsh-desktop-chrome-bg: #071117;
}

html[data-dsh-desktop-chrome-theme="light"] {
  --dsh-desktop-chrome-bg: #f7f8fa;
  --dsh-desktop-chrome-menu-hover: rgba(15, 23, 42, 0.06);
  --dsh-desktop-layout-cluster-bg: rgba(15, 23, 42, 0.035);
  --dsh-desktop-layout-cluster-border: rgba(15, 23, 42, 0.09);
}

html[data-dsh-desktop-chrome-theme="dark"] {
  --dsh-desktop-layout-cluster-bg: rgba(255, 255, 255, 0.055);
  --dsh-desktop-layout-cluster-border: rgba(255, 255, 255, 0.11);
}

/* DSH owns these layout buttons; Desktop only tones down the container that
   sits beside the native caption area. Keep every control and its active
   state, while replacing the heavy cyan group outline with a compact neutral
   segmented surface and an accessible per-button keyboard focus ring. */
html[data-dsh-desktop-window-chrome="true"] [class*="_toggleCluster"],
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel] [data-dockkit-strip-chrome] {
  display: inline-flex !important;
  width: auto !important;
  min-width: 0 !important;
  height: 28px !important;
  min-height: 28px !important;
  align-self: center !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 2px !important;
  box-sizing: border-box !important;
  padding: 2px !important;
  margin: 0 !important;
  border: 1px solid var(--dsh-desktop-layout-cluster-border) !important;
  border-radius: 9px !important;
  outline: none !important;
  background: var(--dsh-desktop-layout-cluster-bg) !important;
  box-shadow: none !important;
  line-height: 0 !important;
  transform: none !important;
}

html[data-dsh-desktop-window-chrome="true"] [class*="_toggleCluster"]:focus,
html[data-dsh-desktop-window-chrome="true"] [class*="_toggleCluster"]:focus-within,
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel] [data-dockkit-strip-chrome]:focus,
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel] [data-dockkit-strip-chrome]:focus-within {
  outline: none !important;
  box-shadow: none !important;
}

html[data-dsh-desktop-window-chrome="true"] [class*="_toggleCluster"] > button,
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel] [data-dockkit-strip-chrome] > button {
  display: inline-flex !important;
  width: 22px !important;
  min-width: 22px !important;
  height: 22px !important;
  min-height: 22px !important;
  align-items: center !important;
  justify-content: center !important;
  padding: 0 !important;
  margin: 0 !important;
  border-radius: 6px !important;
  box-shadow: none !important;
}

html[data-dsh-desktop-window-chrome="true"] [class*="_toggleCluster"] > button:focus-visible,
html[data-dsh-desktop-window-chrome="true"] [data-sidebar-right-panel] [data-dockkit-strip-chrome] > button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #416bd4) !important;
  outline-offset: 0 !important;
}

/* Settings gets its layer when attached, before the next modal geometry
   pass. Leave the document portal itself transparent to menus and dialogs. */
html[data-dsh-desktop-window-chrome="true"] body > .dsh-desktop-settings-layer,
html[data-dsh-desktop-window-chrome="true"] body > [data-document-portal] > .dsh-desktop-settings-layer,
html[data-dsh-desktop-window-chrome="true"] .dsh-desktop-modal-layer {
  z-index: 2147483646 !important;
  top: var(--dsh-desktop-window-chrome-height) !important;
  height: calc(100vh - var(--dsh-desktop-window-chrome-height)) !important;
  max-height: calc(100vh - var(--dsh-desktop-window-chrome-height)) !important;
}

html[data-dsh-desktop-window-chrome="true"] body > [data-menu-popup],
html[data-dsh-desktop-window-chrome="true"] body > [data-document-portal] > :is([role="menu"], [role="listbox"], [data-menu-popup], [data-model-menu]),
html[data-dsh-desktop-window-chrome="true"] body > [role="menu"],
html[data-dsh-desktop-window-chrome="true"] body > [role="listbox"] {
  z-index: 2147483647 !important;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menus {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-whats-new,
#${WINDOW_CHROME_ID} .dsh-window-chrome-tools,
#${WINDOW_CHROME_ID} .dsh-window-chrome-help {
  -webkit-app-region: no-drag;
  position: relative;
  z-index: 2;
  font: 12px/1.4 system-ui, "Microsoft YaHei UI", sans-serif;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-whats-new[hidden] {
  display: none;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-whats-new-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-whats-new-button[data-unread="true"] {
  padding-right: 14px;
  font-weight: 500;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-unread-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  display: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary, #4d78e8);
  box-shadow: 0 0 0 1.5px var(--dsh-desktop-chrome-bg, #071117);
  pointer-events: none;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-whats-new-button[data-unread="true"] .dsh-window-chrome-unread-dot {
  display: block;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  min-height: 0;
  box-shadow: none;
  font: inherit;
  color: inherit;
  background: transparent;
  cursor: pointer;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button:hover,
#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button[aria-expanded="true"] {
  background: var(--dsh-desktop-chrome-menu-hover, rgba(255, 255, 255, 0.1));
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button:focus-visible,
#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-item:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8));
  outline-offset: 1px;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-popup {
  position: absolute;
  top: 31px;
  right: 0;
  width: max-content;
  min-width: 216px;
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 48px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, #1e1f22);
  animation: dsh-chrome-menu-in 140ms cubic-bezier(0.2, 0.75, 0.2, 1);
  box-shadow: var(--dsw-shadow-lv3, 0 12px 32px rgba(0, 0, 0, 0.36));
  color: var(--dsw-alias-label-primary, #f3f4f6);
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-popup[hidden] {
  display: none;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: 8px;
  color: inherit;
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  transition: background-color 120ms ease;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-shortcut {
  color: var(--dsw-alias-label-tertiary, rgba(243, 244, 246, 0.56));
  font-size: 11px;
  white-space: nowrap;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08));
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-item:disabled {
  color: var(--dsw-alias-label-tertiary, #858995);
  cursor: default;
  background: transparent;
}

#${WINDOW_CHROME_ID} .dsh-window-chrome-menu-popup [role="separator"] {
  height: 1px;
  margin: 4px 8px;
  background: var(--dsw-alias-border-l1, #8884);
}

html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-popup {
  border-color: var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12));
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  box-shadow: var(--dsw-shadow-lv3, 0 12px 32px rgba(15, 23, 42, 0.14));
  color: var(--dsw-alias-label-primary, #0f1115);
}

html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-shortcut {
  color: var(--dsw-alias-label-tertiary, rgba(15, 23, 42, 0.52));
}

html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
}

html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button {
  border-color: rgba(0, 0, 0, 0.1);
  color: #0f1115;
  background: transparent;
}

html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button:hover,
html[data-dsh-desktop-chrome-theme="light"] #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-button[aria-expanded="true"] {
  border-color: rgba(0, 0, 0, 0.14);
  background: #ebeff2;
}

@media (prefers-contrast: more) {
  #${WINDOW_CHROME_ID} {
    border-bottom: 1px solid rgba(190, 238, 250, 0.5);
    background: #071117;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}

@keyframes dsh-chrome-menu-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  #${WINDOW_CHROME_ID} .dsh-window-chrome-menu-popup { animation: none; }
}
}
`

export function windowChromeBrowserOptions(rawTheme = 'dark') {
  const theme = WINDOW_CHROME_THEMES[normalizeWindowChromeTheme(rawTheme)]
  return {
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      ...theme,
      height: WINDOW_CHROME_HEIGHT,
    },
  }
}

/**
 * Tell browser-side desktop integrations which shell geometry they are
 * running inside. The main window uses Electron's hidden title bar with a
 * 32px Win32 overlay; dsh-better-sidebar consumes these stamps to move its
 * top-right toggle cluster below that overlay. Keep this at the shell
 * boundary so every runtime reload carries the same contract.
 */
export function decorateDesktopRuntimeUrl(rawUrl, { platform = process.platform } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    throw new TypeError('desktop runtime URL must be a non-empty string')
  }
  if (typeof platform !== 'string' || platform.length === 0) {
    throw new TypeError('desktop runtime platform must be a non-empty string')
  }
  const url = new URL(rawUrl)
  url.searchParams.set('dsh-desktop-mode', 'advanced')
  url.searchParams.set('dsh-desktop-platform', platform.toLowerCase())
  return url.toString()
}

/** Keep an owned viewport inset stable across the mutations it triggers. */
export function markWindowChromeViewportRoot({ document, getComputedStyle, chromeHeight }) {
  const root = document.getElementById('root')
  if (!root || root.parentElement !== document.body) return
  const marker = 'dsh-desktop-viewport-root'
  const position = getComputedStyle(root).position
  const skinTop = Number.parseFloat(document.documentElement?.style?.getPropertyValue('--dsh-desktop-skin-top-inset')) || 0
  // Once the rule moves the root below the caption, its corrected rectangle
  // must not make the next observer pass remove that same rule.
  const needsInset = (position === 'fixed' || position === 'absolute')
    && (root.classList.contains(marker) || root.getBoundingClientRect().top < chromeHeight + skinTop)
  root.classList.toggle(marker, needsInset)
}

export function syncWindowChromeSkinInsets({ document, getComputedStyle, chromeHeight, viewportHeight }) {
  if (!document.body || !document.documentElement?.style) return
  let topInset = 0
  let bottomInset = Math.max(0, Number.parseFloat(getComputedStyle(document.body).paddingBottom) || 0)
  for (const element of document.body.children) {
    const kind = element.getAttribute('data-skin-chrome')
    if (kind !== 'titlebar' && kind !== 'statusbar') continue
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || style.position !== 'fixed') continue
    const bounds = element.getBoundingClientRect()
    if (bounds.height <= 0) continue
    if (kind === 'titlebar') topInset = Math.max(topInset, bounds.bottom - chromeHeight)
    else bottomInset = Math.max(bottomInset, viewportHeight - bounds.top)
  }
  const available = Math.max(0, viewportHeight - chromeHeight)
  topInset = Math.min(Math.max(0, topInset), available)
  bottomInset = Math.min(bottomInset, available - topInset)
  for (const [name, value] of [['--dsh-desktop-skin-top-inset', topInset], ['--dsh-desktop-skin-bottom-inset', bottomInset]]) {
    const next = `${value}px`
    if (document.documentElement.style.getPropertyValue(name) !== next) document.documentElement.style.setProperty(name, next)
  }
}

export function markWindowChromeModalLayer({ dialog, document, getComputedStyle }) {
  let layer = dialog
  while (layer && layer !== document.body && layer !== document.documentElement) {
    if (layer.id === 'root' || layer.hasAttribute?.('data-dsh-frame')) {
      if (layer.classList.contains('dsh-desktop-modal-layer')) layer.classList.remove('dsh-desktop-modal-layer')
      return false
    }
    if (getComputedStyle(layer).position === 'fixed') {
      if (dialog.hasAttribute?.('data-dsh-settings-dragging')) return layer.classList.contains('dsh-desktop-modal-layer')
      const viewport = document.defaultView
      if (viewport) {
        const bounds = layer.getBoundingClientRect()
        if (bounds.width < viewport.innerWidth * 0.7 || bounds.height < viewport.innerHeight * 0.7) {
          if (layer.classList.contains('dsh-desktop-modal-layer')) layer.classList.remove('dsh-desktop-modal-layer')
          return false
        }
      }
      if (!layer.classList.contains('dsh-desktop-modal-layer')) layer.classList.add('dsh-desktop-modal-layer')
      return true
    }
    layer = layer.parentElement
  }
  return false
}

/** Serialized into the renderer. Index dialogs without rescanning all history. */
export function observeWindowChromeDocument({ document, window, chrome, syncTheme, markViewportRoot, markModalLayer }) {
  const selector = '[role="dialog"], [aria-modal="true"], dialog[open]'
  const membership = new Set(['role', 'aria-modal', 'open'])
  const dialogs = new Set(document.querySelectorAll(selector))
  let disposed = false
  let resizeObserver
  let pendingFrame
  const dispose = () => {
    if (disposed) return
    disposed = true
    observer.disconnect()
    resizeObserver?.disconnect?.()
    if (pendingFrame !== undefined) {
      window.cancelAnimationFrame(pendingFrame)
      pendingFrame = undefined
    }
    dialogs.clear()
    window.removeEventListener('resize', sync)
    window.removeEventListener('pagehide', pagehide)
  }
  const pagehide = event => { if (!event.persisted) dispose() }
  const classify = element => {
    if (element.matches(selector)) dialogs.add(element)
    else dialogs.delete(element)
  }
  const sync = () => {
    if (disposed) return
    if (!chrome.isConnected) { dispose(); return }
    syncTheme()
    markViewportRoot()
    for (const dialog of dialogs) {
      if (!dialog.isConnected || dialog.ownerDocument !== document) dialogs.delete(dialog)
      else markModalLayer(dialog)
    }
  }
  const scheduleSync = () => {
    if (disposed) return
    if (!chrome.isConnected) { dispose(); return }
    if (pendingFrame !== undefined) return
    // Streaming and our own caption writes can produce several mutation
    // deliveries in one frame. Keep dialog indexing incremental, then read
    // current skin/modal geometry once before the next paint.
    pendingFrame = window.requestAnimationFrame(() => {
      pendingFrame = undefined
      sync()
    })
  }
  const observer = new window.MutationObserver(records => {
    if (disposed) return
    let needsLayout = false
    for (const record of records) {
      const target = record.target
      // RC2 streams also update session rows, token counts and toolbar
      // controls outside the transcript. Internal content cannot reposition
      // the viewport root. Body, skin and modal changes still get measured.
      const hasStyleNode = nodes => Array.from(nodes ?? []).some(node =>
        node.matches?.('style, link[rel="stylesheet"]')
        || Boolean(node.querySelector?.('style, link[rel="stylesheet"]')))
      const insideShell = target?.parentElement?.closest?.('#root') && !dialogs.size
        && !target.closest?.('style, link[rel="stylesheet"]')
        && !hasStyleNode(record.addedNodes)
        && !hasStyleNode(record.removedNodes)
      if (!needsLayout && !insideShell && !target?.closest?.('[data-chat-flow]')
        && !target?.closest?.('[data-pane="conversation"]')) needsLayout = true
      if (record.type === 'attributes') {
        const wasDialog = dialogs.has(target)
        if (membership.has(record.attributeName)) classify(target)
        if (wasDialog || dialogs.has(target)) needsLayout = true
      } else if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || !node.isConnected || node.ownerDocument !== document) continue
          classify(node)
          if (dialogs.has(node)) needsLayout = true
          if (node.firstElementChild) for (const dialog of node.querySelectorAll(selector)) {
            dialogs.add(dialog)
            needsLayout = true
          }
        }
      }
      if (!needsLayout) {
        for (const dialog of dialogs) {
          if (!dialog.isConnected || dialog.ownerDocument !== document || target?.contains?.(dialog)) {
            needsLayout = true
            break
          }
        }
      }
    }
    if (needsLayout) scheduleSync()
  })
  observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true,
    attributeFilter: ['class', 'style', 'hidden', 'data-open', 'data-skin-chrome', 'data-ds-dark-theme', 'data-dsh-desktop-theme', 'role', 'aria-modal', 'open'] })
  if (typeof window.ResizeObserver !== 'undefined' && document.body) {
    try {
      resizeObserver = new window.ResizeObserver(sync)
      resizeObserver.observe(document.body)
    } catch {}
  }
  window.addEventListener('resize', sync)
  window.addEventListener('pagehide', pagehide)
  sync()
  return dispose
}

export function createWindowChromeScript({ showHelpMenu = false, showToolsMenu = false } = {}) {
  const data = JSON.stringify({
    id: WINDOW_CHROME_ID,
    chromeHeight: WINDOW_CHROME_HEIGHT,
    showHelpMenu: Boolean(showHelpMenu),
    showToolsMenu: Boolean(showToolsMenu),
  })
  return `(() => {
    const data = ${data};
    document.getElementById(data.id)?.remove();
    const chrome = document.createElement('div');
    chrome.id = data.id;
    const canShowTools = data.showToolsMenu && typeof window.dshDesktop?.toolAction === 'function';
    const canShowHelp = data.showHelpMenu && typeof window.dshDesktop?.helpAction === 'function';
    if (canShowTools || canShowHelp) {
      const menus = document.createElement('div');
      menus.className = 'dsh-window-chrome-menus';
      const states = [];
      const englishChrome = document.documentElement.lang.toLowerCase().startsWith('en');
      const workbench = location.protocol === 'dsh-runtime:' && location.host === 'app' &&
        !new URLSearchParams(location.search).has('desktop-dock-setting');
      const islandReady = () => document.documentElement.dataset.dshWhaleIslandReady === 'true';
      const closeMenus = ({ restoreFocus = false } = {}) => {
        const active = states.find((state) => !state.menu.hidden);
        for (const state of states) {
          state.menu.hidden = true;
          state.button.setAttribute('aria-expanded', 'false');
        }
        if (restoreFocus) active?.button.focus();
      };
      const addMenu = ({ kind, label, entries, invoke }) => {
        const root = document.createElement('div');
        root.className = 'dsh-window-chrome-' + kind;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'dsh-window-chrome-menu-button';
        button.textContent = label;
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        const menu = document.createElement('div');
        menu.className = 'dsh-window-chrome-menu-popup';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', label);
        menu.hidden = true;
        const state = { button, menu };
        states.push(state);
        const islandItems = [];
        for (const entry of entries) {
          const island = entry.action.startsWith('whale-');
          if (island && !workbench) continue;
          if (island && !islandItems.length) {
            const divider = document.createElement('div');
            divider.setAttribute('role', 'separator');
            menu.append(divider);
          }
          const item = document.createElement('button');
          if (island) islandItems.push(item);
          item.type = 'button';
          item.className = 'dsh-window-chrome-menu-item';
          item.setAttribute('role', 'menuitem');
          item.setAttribute('aria-label', entry.label);
          const itemLabel = document.createElement('span');
          itemLabel.textContent = entry.label;
          item.append(itemLabel);
          if (entry.shortcut) {
            const shortcut = document.createElement('span');
            shortcut.className = 'dsh-window-chrome-menu-shortcut';
            shortcut.setAttribute('aria-hidden', 'true');
            shortcut.textContent = entry.shortcut;
            item.append(shortcut);
          }
          item.addEventListener('click', () => {
            closeMenus({ restoreFocus: island || entry.action === 'updates' });
            if (island && !islandReady()) return;
            void Promise.resolve(invoke(entry.action)).catch(() => {});
          });
          menu.append(item);
        }
        button.addEventListener('click', () => {
          const open = menu.hidden;
          closeMenus();
          if (open) for (const item of islandItems) {
            item.disabled = !islandReady();
            item.title = item.disabled ? (englishChrome ? 'Whale Island is not ready' : '鲸屿尚未就绪') : '';
          }
          menu.hidden = !open;
          button.setAttribute('aria-expanded', String(open));
          if (open) menu.querySelector('[role="menuitem"]')?.focus();
        });
        root.append(button, menu);
        menus.append(root);
      };
      if (canShowHelp) {
        const whatsNewWrap = document.createElement('div');
        whatsNewWrap.className = 'dsh-window-chrome-whats-new';
        const whatsNewButton = document.createElement('button');
        whatsNewButton.type = 'button';
        whatsNewButton.className = 'dsh-window-chrome-menu-button dsh-window-chrome-whats-new-button';
        whatsNewButton.dataset.dshWhatsNewButton = 'true';
        whatsNewButton.title = englishChrome ? "What's New" : '新功能介绍';
        whatsNewButton.setAttribute('aria-haspopup', 'dialog');
        whatsNewButton.setAttribute('aria-controls', 'dsh-desktop-release-guide');
        const setUnread = (unread) => {
          whatsNewButton.dataset.unread = String(unread);
          const unreadLabel = englishChrome ? ', unread' : '，未读';
          whatsNewButton.setAttribute('aria-label', whatsNewButton.title + (unread ? unreadLabel : ''));
        };
        setUnread(false);
        const whatsNewLabel = document.createElement('span');
        whatsNewLabel.className = 'dsh-window-chrome-whats-new-label';
        whatsNewLabel.textContent = englishChrome ? "What's New" : '新功能';
        const unreadDot = document.createElement('span');
        unreadDot.className = 'dsh-window-chrome-unread-dot';
        unreadDot.setAttribute('aria-hidden', 'true');
        whatsNewButton.append(whatsNewLabel, unreadDot);
        whatsNewButton.addEventListener('click', () => {
          closeMenus();
          void Promise.resolve(window.dshDesktop?.helpAction?.('release-guide')).catch(() => {});
        });
        let seen = false;
        window.addEventListener('dsh-release-guide-seen', () => {
          seen = true;
          if (whatsNewButton.isConnected) setUnread(false);
        }, { once: true });
        if (typeof window.dshDesktop?.getReleaseGuideState === 'function') {
          Promise.resolve(window.dshDesktop.getReleaseGuideState())
            .then((state) => {
              if (!whatsNewButton.isConnected) return;
              if (!state?.available) {
                whatsNewWrap.hidden = true;
                return;
              }
              if (state.version) {
                whatsNewButton.title = englishChrome
                  ? "What's New in v" + state.version
                  : 'v' + state.version + ' 新功能介绍';
              }
              setUnread(Boolean(state.unread) && !seen);
            })
            .catch(() => {});
        }
        whatsNewWrap.append(whatsNewButton);
        menus.append(whatsNewWrap);
      }
      if (canShowTools) addMenu({
        kind: 'tools',
        label: '工具',
        entries: [
          { label: '内置终端', action: 'terminal', shortcut: 'Ctrl+Alt+T' },
          { label: '扩展坞', action: 'extensions', shortcut: 'Ctrl+Shift+X' },
          { label: '从其他 AI 工具导入', action: 'conversation-import' },
          { label: englishChrome ? 'Whale Island' : '鲸屿捉虫', action: 'whale-game' },
          { label: englishChrome ? 'Field Guide and Wardrobe' : '图鉴与衣橱', action: 'whale-guide' },
          { label: englishChrome ? '3D Studio' : '3D 工作室', action: 'whale-studio' },
        ],
        invoke: (action) => window.dshDesktop.toolAction(action),
      });
      if (canShowHelp) addMenu({
        kind: 'help',
        label: '帮助',
        entries: [
          { label: '加入社群', action: 'community' },
          { label: '提交建议', action: 'feedback' },
          { label: 'GitHub 项目', action: 'project' },
          { label: '隐私政策', action: 'privacy' },
          { label: '导出诊断日志', action: 'export-diagnostics' },
          { label: '检查更新', action: 'updates' },
        ],
        invoke: (action) => window.dshDesktop.helpAction(action),
      });
      document.addEventListener('pointerdown', (event) => {
        if (!menus.contains(event.target)) closeMenus();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeMenus({ restoreFocus: true });
      });
      chrome.append(menus);
    }
    document.documentElement.dataset.dshDesktopWindowChrome = 'true';
    document.body.prepend(chrome);

    const isDark = () => {
      const pageTheme = document.documentElement.dataset.dshDesktopTheme;
      if (pageTheme === 'dark') return true;
      if (pageTheme === 'light') return false;
      if (document.body.hasAttribute('data-ds-dark-theme')) return true;
      const scheme = getComputedStyle(document.documentElement).colorScheme;
      if (scheme && scheme !== 'normal') return scheme.includes('dark');
      const rgb = getComputedStyle(document.body).backgroundColor.match(/\\d+(?:\\.\\d+)?/g)?.slice(0, 3).map(Number);
      return Array.isArray(rgb) && rgb.length === 3 && (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) < 128000;
    };
    let activeTheme;
    const syncTheme = () => {
      const theme = isDark() ? 'dark' : 'light';
      if (document.documentElement.dataset.dshDesktopChromeTheme !== theme) {
        document.documentElement.dataset.dshDesktopChromeTheme = theme;
      }
      if (theme !== activeTheme) {
        activeTheme = theme;
        Promise.resolve(window.dshDesktop?.setWindowChromeTheme?.(theme)).catch(() => {});
      }
    };
    const markModalLayer = (dialog) => {
      (${markWindowChromeModalLayer.toString()})({ dialog, document, getComputedStyle });
    };
    const markViewportRoot = () => {
      (${syncWindowChromeSkinInsets.toString()})({ document, getComputedStyle, chromeHeight: data.chromeHeight, viewportHeight: window.innerHeight });
      (${markWindowChromeViewportRoot.toString()})({ document, getComputedStyle, chromeHeight: data.chromeHeight });
    };
    (${observeWindowChromeDocument.toString()})({ document, window, chrome, syncTheme, markViewportRoot, markModalLayer });
    document.addEventListener('dragstart', (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      const presented = target.closest('[data-presented-file]');
      const produced = target.closest('[data-produced-files-row] button[title]');
      let filePath = null;
      if (presented) {
        filePath = presented.querySelector('button[title]')?.getAttribute('title') || presented.getAttribute('title');
      } else if (produced) {
        filePath = produced.getAttribute('title');
      }
      if (filePath && typeof window.dshDesktop?.startDragFile === 'function') {
        event.preventDefault();
        window.dshDesktop.startDragFile(filePath);
      }
    });
    return true;
  })()
//# sourceURL=dsh-desktop/window-chrome.js`
}

export async function applyWindowChrome({ webContents, iconDataUrl, showHelpMenu = false, showToolsMenu = false }) {
  if (!webContents || webContents.isDestroyed?.()) return false
  await webContents.insertCSS(WINDOW_CHROME_CSS, { cssOrigin: 'author' })
  // Author layers reverse their order for !important. User-origin layout
  // invariants therefore remain above both old and new skin declarations.
  await webContents.insertCSS(`@layer dsh-desktop-invariants { ${WINDOW_CHROME_LAYOUT_CSS} }`, { cssOrigin: 'user' })
  return webContents.executeJavaScript(createWindowChromeScript({ iconDataUrl, showHelpMenu, showToolsMenu }), true)
}

export function installWindowChrome({ browserWindow, iconDataUrl, showHelpMenu = false, showToolsMenu = false, onError = () => {} }) {
  const { webContents } = browserWindow
  const readFlag = (value) => typeof value === 'function' ? value() : value
  const apply = () => {
    void applyWindowChrome({
      webContents,
      iconDataUrl,
      showHelpMenu: readFlag(showHelpMenu),
      showToolsMenu: readFlag(showToolsMenu),
    }).catch(onError)
  }
  const reapplyOverlayTheme = () => {
    if (!browserWindow.isDestroyed?.()) setWindowChromeTheme(browserWindow, getWindowChromeTheme(browserWindow))
  }
  webContents.on('did-finish-load', apply)
  browserWindow.on?.('restore', reapplyOverlayTheme)
  return () => {
    webContents.removeListener('did-finish-load', apply)
    browserWindow.removeListener?.('restore', reapplyOverlayTheme)
  }
}
