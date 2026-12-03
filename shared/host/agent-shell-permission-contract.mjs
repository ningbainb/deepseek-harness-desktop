// @ts-check
import { join } from 'node:path'

export const AGENT_SHELL_PERMISSION_FILE = 'desktop-agent-shell.json'
export const AGENT_SHELL_PERMISSION_MODES = Object.freeze(/** @type {const} */ (['off', 'ask', 'allow']))
export const INVALID_AGENT_SHELL_PERMISSION = Object.freeze({ mode: 'off', valid: false })
const version = 1

/** @param {unknown} mode */
function permissionMode(mode) {
  return AGENT_SHELL_PERMISSION_MODES.find(candidate => candidate === mode)
}

/** @param {string} dshHome */
export function agentShellPermissionPath(dshHome) {
  if (typeof dshHome !== 'string' || dshHome.length === 0) throw new TypeError('DSH home is required')
  return join(dshHome, AGENT_SHELL_PERMISSION_FILE)
}

/**
 * A missing file retains per-command approval. An invalid policy disables access.
 * @param {string} [raw]
 */
export function parseAgentShellPermission(raw) {
  if (raw === undefined) return Object.freeze({ mode: 'ask', valid: true })
  try {
    const value = JSON.parse(raw)
    if (value?.version === version) {
      const mode = permissionMode(value.mode)
      if (mode !== undefined) return Object.freeze({ mode, valid: true })
    }
  } catch {}
  return INVALID_AGENT_SHELL_PERMISSION
}

/** @param {unknown} value */
export function serializeAgentShellPermission(value) {
  const mode = permissionMode(value)
  if (mode === undefined) throw new TypeError('unknown Agent shell permission mode')
  return `${JSON.stringify({ version, mode })}\n`
}
