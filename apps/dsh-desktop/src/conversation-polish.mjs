import { CONVERSATION_RENDERING_CSS, CONVERSATION_RENDERING_SCRIPT } from './conversation-rendering.mjs'
import { SIDEBAR_TOOLS_CSS, SIDEBAR_TOOLS_SCRIPT } from './sidebar-tools.mjs'
import { PET_CONTROL_CLEARANCE_SCRIPT } from './pet-control-clearance.mjs'

export const CONVERSATION_POLISH_CSS = CONVERSATION_RENDERING_CSS + SIDEBAR_TOOLS_CSS + `
html[data-dsh-desktop-window-chrome="true"] body [data-phase="active"] [data-slot="conversation.composer.dock"] + *:has(> button[aria-haspopup="dialog"]) {
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}

[data-phase="active"] [data-composer-dock] {
  flex-wrap: wrap !important;
  justify-content: center !important;
  align-items: center !important;
  row-gap: 4px !important;
  column-gap: 10px !important;
}

[data-phase="active"] [data-composer-dock] [data-composer-stat],
[data-phase="active"] [data-composer-dock] [data-dsh-prompt-shortcut],
[data-phase="active"] [data-composer-dock] [data-dsh-live-stats],
[data-phase="active"] [data-composer-dock] :is([data-nbfast-dock], [data-dsh-fast-ops-dock]),
[data-phase="active"] [data-composer-dock] > div > *,
[data-phase="active"] [data-composer-dock] > span {
  flex: 0 0 auto !important;
  white-space: nowrap !important;
}

[data-phase="active"] [data-composer-dock] [data-dsh-live-stats],
[data-phase="active"] [data-composer-dock] :is([data-nbfast-dock], [data-dsh-fast-ops-dock]) {
  white-space: normal !important;
}

[data-phase="active"] [data-composer-dock] [data-dsh-live-stats] > summary,
[data-phase="active"] [data-composer-dock] :is([data-nbfast-dock], [data-dsh-fast-ops-dock]) > button {
  white-space: nowrap !important;
}

[data-variant="think"] > [data-open] > [data-disclosure-row] {
  position: sticky;
  z-index: 20;
  inset-block-start: 8px;
  margin-inline: -8px;
  padding-inline: 8px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 92%, transparent);
  box-shadow: 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-caption, #64748b) 22%, transparent);
  -webkit-backdrop-filter: blur(12px) saturate(125%);
  backdrop-filter: blur(12px) saturate(125%);
}

@media (prefers-contrast: more) {
  [data-variant="think"] > [data-open] > [data-disclosure-row] {
    background: var(--dsw-alias-bg-base, #ffffff);
    box-shadow: 0 1px 0 var(--dsw-alias-label-caption, #64748b);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
`

export async function applyConversationPolish(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return false
  await webContents.insertCSS(CONVERSATION_POLISH_CSS, { cssOrigin: 'author' })
  if (webContents.isDestroyed?.()) return false
  await webContents.executeJavaScript(CONVERSATION_RENDERING_SCRIPT)
  if (webContents.isDestroyed?.()) return false
  await webContents.executeJavaScript(SIDEBAR_TOOLS_SCRIPT)
  if (webContents.isDestroyed?.()) return false
  await webContents.executeJavaScript(PET_CONTROL_CLEARANCE_SCRIPT)
  return true
}

export function installConversationPolish({ browserWindow, onError = () => {} }) {
  const { webContents } = browserWindow
  const apply = () => {
    void applyConversationPolish(webContents).catch(onError)
  }
  webContents.on('did-finish-load', apply)
  return () => {
    webContents.removeListener('did-finish-load', apply)
    if (!webContents.isDestroyed?.()) {
      void webContents.executeJavaScript('globalThis.dshPetControlClearance?.dispose()').catch(onError)
      void webContents.executeJavaScript('globalThis.dshConversationRenderingController?.dispose(); globalThis.dshSidebarToolsController?.dispose()').catch(onError)
    }
  }
}
