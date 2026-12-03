import { readFile } from 'node:fs/promises'

import { writeFileAtomic } from './atomic-write-adapter.mjs'
import { normalizeTerminalShellId } from './terminal-session.mjs'

export class TerminalShellPreferencesStore {
  #writeQueue = Promise.resolve()

  constructor(path) {
    if (typeof path !== 'string' || path.length === 0) throw new TypeError('terminal shell preferences path is required')
    this.path = path
  }

  async load() {
    try {
      const value = JSON.parse(await readFile(this.path, 'utf8'))
      return normalizeTerminalShellId(value?.shellId)
    } catch {
      return 'auto'
    }
  }

  save(value) {
    const shellId = normalizeTerminalShellId(value)
    const operation = this.#writeQueue.then(() => {
      return writeFileAtomic(this.path, `${JSON.stringify({ shellId })}\n`, { mode: 0o666 })
    })
    this.#writeQueue = operation.catch(() => {})
    return operation.then(() => shellId)
  }
}
