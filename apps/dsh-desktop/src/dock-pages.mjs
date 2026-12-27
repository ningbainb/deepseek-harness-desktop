/** Runtime documents allowed inside the unprivileged Extension Dock view. */
export const DOCK_SETTING_IDS = Object.freeze([
  'control-center', 'shared-browser', 'agent-team', 'win-control', 'fast-ops', 'im-hub', 'relay', 'value-mode', 'personal-prompt', 'memory', 'particle-theme', 'describe-image',
  'appearance', 'models', 'usage', 'sessions', 'plugin-options', 'skill-market', 'prompt-customizer',
])

export const DESKTOP_COMMUNITY_INDEX_URL = 'https://raw.githubusercontent.com/ningbainb/deepseek-harness-desktop/main/apps/dsh-desktop/runtime-support/community-plugin-index.json'

const NATIVE_DESTINATIONS = new Set([
  'growth-center',
  'plugins', 'workshop', 'experimental-plugins', 'models', 'relay', 'value-mode', 'personal-prompt', 'memory', 'describe-image', 'usage', 'sessions', 'data-location', 'agent-inbox', 'llm-antigravity', 'win-control', 'fast-ops', 'im-hub',
])

export function assertNativeDockDestination(destination) {
  if (!NATIVE_DESTINATIONS.has(destination)) throw new TypeError('unknown native navigation destination')
}

export function assertDockSetting(id) {
  if (id !== null && !DOCK_SETTING_IDS.includes(id)) throw new TypeError('unknown Dock settings page')
}

export function assertDockPlugin(id, plugin) {
  if (plugin === undefined) return
  if (id !== 'plugin-options' || typeof plugin !== 'string' || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/u.test(plugin)) {
    throw new TypeError('invalid Dock plugin configuration target')
  }
}

/**
 * Top-level Extension Dock tabs that may be targeted by an external open
 * request. Values are the renderer `data-tab` identifiers (see
 * ui/extensions.html); only stable, non-settings panels are exposed so an
 * outside caller can land on Plugins / Skills / Market / etc. consistently.
 */
export const DOCK_TAB_IDS = Object.freeze([
  'plugins', 'skills', 'work-packs', 'market', 'presets', 'recovery', 'qqbot',
  'conversation-import', 'migration', 'plugin-settings',
])

/**
 * Normalize an arbitrary open-request tab value to a known Dock tab id.
 * Returns undefined for anything unrecognized so callers can safely fall back
 * to the default view instead of navigating to a nonexistent panel.
 */
export function normalizeDockTab(value) {
  if (typeof value !== 'string') return undefined
  const id = value.trim().toLowerCase()
  return DOCK_TAB_IDS.includes(id) ? id : undefined
}
