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

/* Composer toolbar IA & visual rhythm:
   Left: grouped circular tool actions (+, Skills, Office Apps, Screenshot, Git) -> subtle hairline -> execution mode (Permission / Plan / WinControl).
   Right: subtle hairline separating Delivery/Aside (旁问) from Model selector -> primary Send button. */
[data-composer-card] :has(> [data-slot="conversation.input.left"]) {
  gap: 6px;
}

[data-composer-card] :has(> [data-slot="conversation.input.left"]) > button[aria-haspopup="listbox"] {
  order: 1;
  transition: background-color 120ms ease, color 120ms ease, transform 80ms ease;
}

[data-composer-card] :has(> [data-slot="conversation.input.left"]) > button[aria-haspopup="listbox"]:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
  transform: scale(0.95);
}

[data-composer-card] :has(> [data-slot="conversation.input.left"]) > .dsh-desktop-skills-anchor {
  order: 2;
}

[data-composer-card] [data-slot="conversation.input.left"] {
  display: contents;
}

[data-composer-card] [data-slot="conversation.input.left"] > [data-dsh-office-apps-trigger] {
  order: 3;
}

[data-composer-card] [data-slot="conversation.input.left"] > [data-dsh-region-screenshot] {
  order: 4;
}

[data-composer-card] [data-slot="conversation.input.left"] > :has(> [data-gitgraph-chip]) {
  order: 5;
}

[data-composer-card] [data-slot="conversation.input.left"] > [data-aionui-native-return] {
  order: 6;
}

[data-composer-card] :has(> [data-slot="conversation.input.left"]) > [data-dsh-mode-group]:has(> [data-slot="conversation.input.permission"]) {
  position: relative;
  order: 20;
  gap: 6px;
  margin-inline-start: 6px;
  padding-inline-start: 4px;
}

[data-composer-card] :has(> [data-slot="conversation.input.left"]) > [data-dsh-mode-group]:has(> [data-slot="conversation.input.permission"])::before {
  content: '';
  position: absolute;
  inset-inline-start: 0;
  top: 50%;
  width: 1px;
  height: 16px;
  transform: translateY(-50%);
  background: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  pointer-events: none;
}

[data-composer-card] [data-slot="conversation.input.permission"] > button {
  padding-inline: 8px 6px;
  transition: background-color 120ms ease, color 120ms ease;
}

@media (hover: hover) {
  [data-composer-card] [data-slot="conversation.input.permission"] > button:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary);
  }
}

[data-composer-card] [data-slot="conversation.input.left"] > button[aria-pressed="true"] {
  order: 30;
}

[data-composer-card] :has(> [data-slot="conversation.input.model"]) {
  gap: 4px;
}

[data-composer-card] :has(> [data-slot="conversation.input.right"] [data-dsh-aside-action]) > [data-slot="conversation.input.model"] > [data-dsh-model-entry] {
  position: relative;
  margin-inline-start: 4px;
  padding-inline-start: 4px;
}

[data-composer-card] :has(> [data-slot="conversation.input.right"] [data-dsh-aside-action]) > [data-slot="conversation.input.model"] > [data-dsh-model-entry]::before {
  content: '';
  position: absolute;
  inset-inline-start: 0;
  top: 50%;
  width: 1px;
  height: 14px;
  transform: translateY(-50%);
  background: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  [data-composer-card] :has(> [data-slot="conversation.input.left"]) > button[aria-haspopup="listbox"],
  [data-composer-card] [data-slot="conversation.input.permission"] > button {
    transition: none;
  }
  [data-composer-card] :has(> [data-slot="conversation.input.left"]) > button[aria-haspopup="listbox"]:active:not(:disabled) {
    transform: none;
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
