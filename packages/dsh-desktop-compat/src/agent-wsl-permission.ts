import { readFileSync } from 'node:fs'
import {
  type AGENT_SHELL_PERMISSION_MODES, INVALID_AGENT_SHELL_PERMISSION, agentShellPermissionPath, parseAgentShellPermission,
} from './agent-shell-permission-contract.mjs'

export type AgentWslPermission = typeof AGENT_SHELL_PERMISSION_MODES[number]

/** Missing settings retain the original per-call approval. Corrupt settings fail closed. */
export function parseAgentWslPermission(raw?: string): AgentWslPermission {
  return parseAgentShellPermission(raw).mode
}

export function currentAgentWslPermission(environment: NodeJS.ProcessEnv = process.env): AgentWslPermission {
  if (typeof environment.DSH_HOME !== 'string' || environment.DSH_HOME.length === 0) return parseAgentWslPermission()
  let raw: string | undefined
  try {
    raw = readFileSync(agentShellPermissionPath(environment.DSH_HOME), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return INVALID_AGENT_SHELL_PERMISSION.mode
  }
  return parseAgentWslPermission(raw)
}
