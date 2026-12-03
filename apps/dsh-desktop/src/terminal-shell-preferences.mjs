import { readFile } from 'node:fs/promises'

import { writeOrderedFileAtomic } from './atomic-write-adapter.mjs'
import { normalizeTerminalShellId } from './terminal-session.mjs'

export class TerminalShellPreferencesStore {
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
    return writeOrderedFileAtomic(this.path, `${JSON.stringify({ shellId })}\n`).then(() => shellId)
  }
}
