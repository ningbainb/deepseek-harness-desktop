import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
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

const WINDOWS_TRANSIENT_RENAME_ERRORS = new Set(['EACCES', 'EBUSY', 'EPERM'])

async function isDirectory(path) {
  return Boolean((await lstat(path).catch(() => undefined))?.isDirectory())
}

async function replaceAtomicWindowsContended(path, content, { mode, dirMode }) {
  await mkdir(dirname(path), { recursive: true, mode: dirMode })
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(temp, content, { mode, flag: 'wx' })
  let renamed = false
  try {
    const deadline = Date.now() + 4000
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, path)
        renamed = true
        return
      } catch (error) {
        if (!WINDOWS_TRANSIENT_RENAME_ERRORS.has(error?.code)) throw error
        if (error?.code === 'EPERM' && await isDirectory(path)) throw error
        if (Date.now() >= deadline) throw error
        if (attempt % 4 === 3) await new Promise(resolve => setTimeout(resolve, 1 + Math.floor(Math.random() * 5)))
        else await new Promise(resolve => setImmediate(resolve))
      }
    }
  } finally {
    if (!renamed) await rm(temp, { force: true }).catch(() => {})
  }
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
      try {
        await writeFileAtomic(path, content, { mode: 0o600, dirMode: 0o700 })
      } catch (error) {
        if (process.platform !== 'win32' || !WINDOWS_TRANSIENT_RENAME_ERRORS.has(error?.code)) throw error
        if (error?.code === 'EPERM' && await isDirectory(path)) throw error
        await replaceAtomicWindowsContended(path, content, { mode: 0o600, dirMode: 0o700 })
      }
      return readStatus(path)
    })
  }
}
