import {
  normalizeSettingsWindowBounds,
  SETTINGS_WINDOW_GEOMETRY,
  SETTINGS_WINDOW_MARGIN,
  SETTINGS_WINDOW_MIN_HEIGHT,
  SETTINGS_WINDOW_MIN_WIDTH,
} from './settings-window-state.mjs'

const SETTINGS_DIALOG_CLASS = 'dsh-desktop-settings-window'
const SETTINGS_LAYER_CLASS = 'dsh-desktop-settings-layer'

export const SETTINGS_WINDOW_CSS = `
/* Narrow SDK layouts switch the overlay to absolute positioning. RC1
   wraps body portals in a display:contents element that owns no geometry. */
body > .${SETTINGS_LAYER_CLASS},
body > [data-document-portal] > .${SETTINGS_LAYER_CLASS} {
  position: fixed !important;
}

.${SETTINGS_LAYER_CLASS} {
  align-items: initial !important;
  justify-content: initial !important;
}

.${SETTINGS_DIALOG_CLASS} {
  box-sizing: border-box !important;
  position: absolute !important;
  left: var(--dsh-settings-window-x) !important;
  top: var(--dsh-settings-window-y) !important;
  width: var(--dsh-settings-window-width) !important;
  min-width: min(${SETTINGS_WINDOW_MIN_WIDTH}px, calc(100% - ${SETTINGS_WINDOW_MARGIN * 2}px)) !important;
  max-width: calc(100% - ${SETTINGS_WINDOW_MARGIN * 2}px) !important;
  height: var(--dsh-settings-window-height) !important;
  min-height: min(${SETTINGS_WINDOW_MIN_HEIGHT}px, calc(100% - ${SETTINGS_WINDOW_MARGIN * 2}px)) !important;
  max-height: calc(100% - ${SETTINGS_WINDOW_MARGIN * 2}px) !important;
  margin: 0 !important;
  container-type: inline-size;
}

.${SETTINGS_DIALOG_CLASS} > nav {
  box-sizing: border-box;
  flex: 0 0 clamp(132px, 24%, 188px) !important;
  min-width: 0 !important;
  max-width: 188px !important;
  overflow: auto !important;
  scrollbar-gutter: stable;
}

.${SETTINGS_DIALOG_CLASS} > nav + div:last-child,
.${SETTINGS_DIALOG_CLASS}[data-shortcut-modal="settings"] > div:last-child {
  box-sizing: border-box;
  min-width: 0 !important;
  max-width: 100% !important;
  overflow: auto !important;
  scrollbar-gutter: stable;
}

.${SETTINGS_DIALOG_CLASS} input,
.${SETTINGS_DIALOG_CLASS} select,
.${SETTINGS_DIALOG_CLASS} textarea,
.${SETTINGS_DIALOG_CLASS} button {
  max-width: 100%;
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) {
  margin-top: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  border-radius: var(--dsw-radius-lg, 10px);
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
  overflow: hidden;
  transition: border-color 0.16s ease, background-color 0.16s ease;
}

.${SETTINGS_DIALOG_CLASS} details:not([class]):hover {
  border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.35));
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  list-style: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  user-select: none;
  transition: background-color 0.14s ease;
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > summary::-webkit-details-marker {
  display: none;
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > summary::marker {
  content: '';
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > summary:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > summary::after {
  content: '';
  flex: none;
  width: 6.5px;
  height: 6.5px;
  margin-right: 2px;
  border-right: 1.75px solid var(--dsw-alias-label-tertiary, currentColor);
  border-bottom: 1.75px solid var(--dsw-alias-label-tertiary, currentColor);
  transform: rotate(-45deg);
  transition: transform 0.18s ease, border-color 0.14s ease;
}

.${SETTINGS_DIALOG_CLASS} details:not([class])[open] > summary {
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
}

.${SETTINGS_DIALOG_CLASS} details:not([class])[open] > summary::after {
  transform: rotate(45deg);
  border-color: var(--dsw-alias-label-primary, currentColor);
}

.${SETTINGS_DIALOG_CLASS} details:not([class]) > :not(summary) {
  padding: 10px 14px;
}

.${SETTINGS_DIALOG_CLASS} [data-dsh-settings-drag-handle="true"] {
  cursor: move;
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.${SETTINGS_DIALOG_CLASS} [data-dsh-settings-drag-handle="true"]:active { cursor: grabbing; }

.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize] {
  position: absolute;
  z-index: 2147483647;
  display: block;
  pointer-events: auto !important;
  touch-action: none;
}

.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="n"],
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="s"] {
  height: 8px;
  cursor: ns-resize;
}
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="e"],
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="w"] {
  width: 8px;
  cursor: ew-resize;
}
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="ne"],
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="nw"],
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="se"],
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="sw"] {
  width: 14px;
  height: 14px;
}
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="ne"] { cursor: nesw-resize; }
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="nw"] { cursor: nwse-resize; }
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="se"] { cursor: nwse-resize; }
.${SETTINGS_LAYER_CLASS} > [data-dsh-settings-resize="sw"] { cursor: nesw-resize; }

/* The browser-style narrow layout places all settings sections on one
   scrolling row. The desktop rail's width cap would clip that row. */
@media (max-width: 767px) {
  html:not([data-windows-titlebar]):not([data-platform="darwin"]) .${SETTINGS_DIALOG_CLASS}[data-shortcut-modal="settings"] > nav {
    max-width: 100% !important;
    scrollbar-gutter: auto;
  }
}

@container (max-width: 620px) {
  .${SETTINGS_DIALOG_CLASS} > nav {
    flex-basis: 132px !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  .${SETTINGS_DIALOG_CLASS} { transition: none !important; }
}
`

export function settingsWindowDragHandle(dialog) {
  const legacySlot = dialog.querySelector('[data-slot="settings.header"]')
  if (legacySlot?.parentElement) return legacySlot.parentElement
  if (dialog.getAttribute('data-shortcut-modal') !== 'settings') return undefined
  const titleId = dialog.getAttribute('aria-labelledby')
  const navigation = dialog.querySelector(':scope > nav')
  if (!titleId || !navigation) return undefined
  // Current SDK shells place their named title before nav; older shells put
  // it inside nav. Keep the lookup local to this settings dialog so actions,
  // section headings and other modals never become drag handles.
  return [...dialog.children, ...navigation.children].find(element => element.id === titleId)
}

export function createSettingsWindowScript() {
  const config = JSON.stringify({
    dialogClass: SETTINGS_DIALOG_CLASS,
    layerClass: SETTINGS_LAYER_CLASS,
  })
  return `(() => {
    const config = ${config};
    const api = window.dshDesktop;
    if (typeof api?.getSettingsWindowBounds !== 'function' || typeof api?.setSettingsWindowBounds !== 'function') return false;
    const controllerKey = '__dshDesktopSettingsWindowController';
    window[controllerKey]?.dispose?.();
    let active;
    let persistedBounds;
    let gesture;
    let frame;
    let pendingBounds;

    const SETTINGS_WINDOW_GEOMETRY = ${JSON.stringify(SETTINGS_WINDOW_GEOMETRY)};
    const normalizeBounds = (${normalizeSettingsWindowBounds.toString()});
    const normalize = (input, layer) => {
      const layerRect = gesture?.layerRect || layer.getBoundingClientRect();
      return normalizeBounds(input, { width: layerRect.width || innerWidth, height: layerRect.height || innerHeight });
    };
    const positionResizeHandles = (bounds) => {
      if (!active?.handles) return;
      const edge = 8;
      const corner = 14;
      const inset = 10;
      const styles = {
        n: { left: bounds.x + inset, top: bounds.y - edge, width: Math.max(0, bounds.width - inset * 2), height: edge },
        ne: { left: bounds.x + bounds.width, top: bounds.y - corner, width: corner, height: corner },
        e: { left: bounds.x + bounds.width, top: bounds.y + inset, width: edge, height: Math.max(0, bounds.height - inset * 2) },
        se: { left: bounds.x + bounds.width, top: bounds.y + bounds.height, width: corner, height: corner },
        s: { left: bounds.x + inset, top: bounds.y + bounds.height, width: Math.max(0, bounds.width - inset * 2), height: edge },
        sw: { left: bounds.x - corner, top: bounds.y + bounds.height, width: corner, height: corner },
        w: { left: bounds.x - edge, top: bounds.y + inset, width: edge, height: Math.max(0, bounds.height - inset * 2) },
        nw: { left: bounds.x - corner, top: bounds.y - corner, width: corner, height: corner },
      };
      for (const [name, handle] of active.handles) {
        const next = styles[name];
        if (!next) continue;
        handle.style.left = next.left + 'px';
        handle.style.top = next.top + 'px';
        handle.style.width = next.width + 'px';
        handle.style.height = next.height + 'px';
      }
    };
    const applyBounds = (input) => {
      if (!active?.dialog?.isConnected) return;
      const bounds = normalize(input, active.layer);
      active.bounds = bounds;
      persistedBounds = bounds;
      active.dialog.style.setProperty('--dsh-settings-window-x', bounds.x + 'px');
      active.dialog.style.setProperty('--dsh-settings-window-y', bounds.y + 'px');
      active.dialog.style.setProperty('--dsh-settings-window-width', bounds.width + 'px');
      active.dialog.style.setProperty('--dsh-settings-window-height', bounds.height + 'px');
      positionResizeHandles(bounds);
    };
    const saveBounds = () => {
      if (!active?.bounds) return;
      void api.setSettingsWindowBounds(active.bounds).catch(() => {});
    };
    const flushGesture = () => {
      frame = undefined;
      if (!pendingBounds || !gesture || !active) return;
      const bounds = normalize(pendingBounds, active.layer);
      pendingBounds = undefined;
      if (gesture.edge === 'move') {
        active.bounds = bounds;
        active.dialog.style.transform = 'translate3d(' + (bounds.x - gesture.bounds.x) + 'px,' + (bounds.y - gesture.bounds.y) + 'px,0)';
      } else applyBounds(bounds);
    };
    const stopGesture = () => {
      if (!gesture) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      flushGesture();
      if (active) {
        active.dialog.style.transform = '';
        active.dialog.style.willChange = '';
        active.dialog.removeAttribute('data-dsh-settings-dragging');
        applyBounds(active.bounds);
      }
      gesture = undefined;
      window.dispatchEvent(new CustomEvent('dsh:window-motion', { detail: false }));
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', stopGesture, true);
      window.removeEventListener('pointercancel', stopGesture, true);
      window.removeEventListener('blur', stopGesture);
      saveBounds();
    };
    const onPointerMove = (event) => {
      if (!gesture || !active) return;
      if (event.buttons === 0) { stopGesture(); return; }
      const dx = event.clientX - gesture.clientX;
      const dy = event.clientY - gesture.clientY;
      const next = { ...gesture.bounds };
      if (gesture.edge === 'move') {
        next.x += dx;
        next.y += dy;
      } else {
        if (gesture.edge.includes('e')) next.width += dx;
        if (gesture.edge.includes('s')) next.height += dy;
        if (gesture.edge.includes('w')) { next.x += dx; next.width -= dx; }
        if (gesture.edge.includes('n')) { next.y += dy; next.height -= dy; }
      }
      pendingBounds = next;
      if (frame === undefined) frame = requestAnimationFrame(flushGesture);
      event.preventDefault();
    };
    const startGesture = (event, edge) => {
      if (event.button !== 0 || !active?.bounds) return;
      if (edge === 'move' && event.target.closest?.('button, input, select, textarea, a')) return;
      stopGesture();
      gesture = { edge, clientX: event.clientX, clientY: event.clientY, bounds: { ...active.bounds }, layerRect: active.layer.getBoundingClientRect() };
      active.dialog.setAttribute('data-dsh-settings-dragging', 'true');
      window.dispatchEvent(new CustomEvent('dsh:window-motion', { detail: true }));
      if (edge === 'move') active.dialog.style.willChange = 'transform';
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerup', stopGesture, true);
      window.addEventListener('pointercancel', stopGesture, true);
      window.addEventListener('blur', stopGesture);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const detachActive = () => {
      if (!active) return;
      stopGesture();
      for (const handle of active.handles.values()) handle.remove();
      const { dialog, layer, dragHandle, onDrag, title } = active;
      dragHandle.removeEventListener?.('pointerdown', onDrag);
      delete dragHandle.dataset.dshSettingsDragHandle;
      dragHandle.title = title;
      dialog.classList.remove?.(config.dialogClass);
      layer.classList.remove?.(config.layerClass);
      active = undefined;
    };
    const attach = (dialog) => {
      if (active || !dialog.isConnected || dialog.classList.contains(config.dialogClass)) return;
      const dragHandle = (${settingsWindowDragHandle.toString()})(dialog);
      const layer = dialog.parentElement;
      if (!dragHandle || !layer) return;
      const box = dialog.getBoundingClientRect();
      const layerBox = layer.getBoundingClientRect();
      dialog.classList.add(config.dialogClass);
      layer.classList.add(config.layerClass);
      const title = dragHandle.title;
      const onDrag = (event) => startGesture(event, 'move');
      dragHandle.dataset.dshSettingsDragHandle = 'true';
      dragHandle.title = '拖动设置窗口 / Drag settings window';
      dragHandle.addEventListener('pointerdown', onDrag);
      const handles = new Map();
      for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
        const handle = document.createElement('span');
        handle.dataset.dshSettingsResize = edge;
        handle.setAttribute('aria-hidden', 'true');
        handle.addEventListener('pointerdown', (event) => startGesture(event, edge));
        layer.append(handle);
        handles.set(edge, handle);
      }
      active = { dialog, layer, dragHandle, onDrag, title, handles, bounds: undefined };
      void api.settingsOpened?.().catch(() => {});
      applyBounds(persistedBounds ?? {
        x: box.x - layerBox.x,
        y: box.y - layerBox.y,
        width: box.width,
        height: box.height,
      });
    };
    // A long streaming chat changes the DOM on every chunk. Inspect only
    // inserted elements, never rescan the conversation for an open dialog.
    const selector = '[role="dialog"]';
    const scan = (records = []) => {
      if (active) {
        const { dialog, layer, dragHandle } = active;
        if (dialog.isConnected && dialog.parentElement === layer && dragHandle.isConnected !== false) return;
        detachActive();
        if (dialog.isConnected) attach(dialog);
      }
      for (const record of records) {
        if (active) break;
        // A title or a legacy header can arrive after its empty shell.
        const host = record.target.closest?.(selector);
        if (host) attach(host);
        for (const node of record.addedNodes) {
          if (active) break;
          if (node.nodeType !== 1 || !node.isConnected) continue;
          if (node.matches(selector)) attach(node);
          if (!active && node.childElementCount) node.querySelectorAll(selector).forEach(attach);
        }
      }
    };
    const observer = new MutationObserver(scan);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['role', 'data-shortcut-modal', 'aria-labelledby'] });
    const onResize = () => { stopGesture(); if (active?.bounds) applyBounds(active.bounds); };
    window.addEventListener('resize', onResize);
    void api.getSettingsWindowBounds().then((bounds) => {
      if (bounds) persistedBounds = bounds;
      if (active && persistedBounds) applyBounds(persistedBounds);
    }).catch(() => {});
    document.querySelectorAll(selector).forEach(attach);
    window[controllerKey] = {
      dispose: () => {
        stopGesture();
        detachActive();
        observer.disconnect();
        window.removeEventListener('resize', onResize);
      },
    };
    return true;
  })()`
}

export async function applySettingsWindow({ webContents, isCurrent = () => true }) {
  if (!webContents || webContents.isDestroyed?.() || !isCurrent()) return false
  await webContents.insertCSS(SETTINGS_WINDOW_CSS, { cssOrigin: 'author' })
  if (webContents.isDestroyed?.() || !isCurrent()) return false
  // WebContents.executeJavaScript waits for the whole page to finish loading.
  // The already-ready main frame can install the controller while resources wait.
  const frame = webContents.mainFrame
  if (typeof frame?.executeJavaScript === 'function') {
    if (frame.isDestroyed?.()) return false
    return frame.executeJavaScript(createSettingsWindowScript(), true)
  }
  return webContents.executeJavaScript(createSettingsWindowScript(), true)
}

export function installSettingsWindow({ browserWindow, onError = () => {} }) {
  const { webContents } = browserWindow
  let disposed = false
  const createState = () => ({ applied: false, pending: undefined, retry: false })
  let state = createState()
  const navigation = (details, _url, legacyInPlace, legacyMainFrame) => {
    const mainFrame = details?.isMainFrame ?? legacyMainFrame
    const inPlace = details?.isSameDocument ?? legacyInPlace
    if (mainFrame && !inPlace) state = createState()
  }
  const apply = () => {
    if (disposed || state.applied) return
    if (state.pending) { state.retry = true; return }
    const current = state
    const operation = applySettingsWindow({ webContents, isCurrent: () => !disposed && state === current })
    current.pending = operation
    void operation.then((applied) => { current.applied = Boolean(applied) })
      .catch((error) => { if (!disposed && state === current) onError(error) })
      .finally(() => {
        current.pending = undefined
        if (state !== current || disposed) return
        const retry = current.retry
        current.retry = false
        if (retry && !current.applied) apply()
      })
  }
  const documentReady = () => {
    state = createState()
    apply()
  }
  // Settings can already be used while images or other resources are pending.
  // Keep the load event as a fallback, not a second controller installation.
  webContents.on('did-start-navigation', navigation)
  webContents.on('dom-ready', documentReady)
  webContents.on('did-finish-load', apply)
  return () => {
    disposed = true
    webContents.removeListener('did-start-navigation', navigation)
    webContents.removeListener('dom-ready', documentReady)
    webContents.removeListener('did-finish-load', apply)
  }
}
