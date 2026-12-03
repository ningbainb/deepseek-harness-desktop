import { readFile } from 'node:fs/promises'
import { runOrderedFileOperation, writeFileAtomic } from './atomic-write-adapter.mjs'
import {
  INVALID_AGENT_SHELL_PERMISSION, agentShellPermissionPath, parseAgentShellPermission, serializeAgentShellPermission,
} from './agent-shell-permission-contract.mjs'

export {
  AGENT_SHELL_PERMISSION_FILE, AGENT_SHELL_PERMISSION_MODES, agentShellPermissionPath, parseAgentShellPermission,
} from './agent-shell-permission-contract.mjs'

async function readStatus(path) {
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') return INVALID_AGENT_SHELL_PERMISSION
  }
  return parseAgentShellPermission(raw)
}

export class AgentShellPermissionStore {
  #path

  constructor({ dshHome }) {
    this.#path = agentShellPermissionPath(dshHome)
  }

  status() { return readStatus(this.#path) }

  async setMode(mode) {
    const content = serializeAgentShellPermission(mode)
    return runOrderedFileOperation(this.#path, async path => {
      for (let attempt = 0; ; attempt++) {
        try {
          await writeFileAtomic(path, content, { mode: 0o600, dirMode: 0o700 })
          break
        } catch (error) {
          if (process.platform !== 'win32' || !['EACCES', 'EBUSY', 'EPERM'].includes(error?.code) || attempt >= 4) throw error
          await new Promise(resolve => setTimeout(resolve, 50 + Math.floor(Math.random() * 150)))
        }
      }
      return readStatus(path)
    })
  }
}
