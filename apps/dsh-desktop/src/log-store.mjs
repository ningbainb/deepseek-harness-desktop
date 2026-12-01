import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'

import { sanitizeLogHistory, sanitizeLogLine } from './log-redaction.mjs'

export { sanitizeLogLine }

const DEFAULT_FILE_SYSTEM = { mkdir, open, readFile, rename, rm, stat, writeFile }

async function fileSize(path, fileSystem) {
  try {
    return (await fileSystem.stat(path)).size
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
}

async function readIfPresent(path, fileSystem) {
  try {
    return await fileSystem.readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

export class BoundedLogStore {
  constructor({
    directory,
    baseName = 'runtime.log',
    maxBytes = 1_048_576,
    maxFiles = 4,
    fileSystem = DEFAULT_FILE_SYSTEM,
  }) {
    if (!directory) throw new TypeError('log directory is required')
    if (!Number.isInteger(maxBytes) || maxBytes < 32) throw new TypeError('maxBytes must be at least 32')
    if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new TypeError('maxFiles must be positive')
    this.directory = directory
    this.path = join(directory, baseName)
    this.maxBytes = maxBytes
    this.maxFiles = maxFiles
    this.fileSystem = fileSystem
    this.queue = Promise.resolve()
    this.directoryReady = undefined
    this.currentSize = undefined
    this.handle = undefined
    this.stream = undefined
    this.lastWriteError = undefined
    this.accepting = true
    this.closePromise = undefined
  }

  append(value) {
    if (!this.accepting) return Promise.resolve(false)
    const operation = this.queue.then(() => this.#append(value)).then(
      () => {
        this.lastWriteError = undefined
        return true
      },
      async (error) => {
        await this.#closeFile().catch(() => {})
        this.directoryReady = undefined
        this.currentSize = undefined
        this.lastWriteError = error
        return false
      },
    )
    this.queue = operation
    return operation
  }

  close() {
    if (this.closePromise) return this.closePromise
    this.accepting = false
    this.closePromise = this.queue.then(async () => {
      try { await this.#closeFile() } catch (error) { this.lastWriteError ??= error }
      return this.lastWriteError === undefined
    })
    this.queue = this.closePromise
    return this.closePromise
  }

  resume() {
    this.accepting = true
    this.closePromise = undefined
  }

  async #append(value) {
    this.directoryReady ??= this.fileSystem.mkdir(this.directory, { recursive: true })
    await this.directoryReady
    let entry = Buffer.from(`${sanitizeLogLine(value).replace(/[\r\n]+$/u, '')}\n`, 'utf8')
    if (entry.byteLength > this.maxBytes) entry = entry.subarray(entry.byteLength - this.maxBytes)
    this.currentSize ??= await fileSize(this.path, this.fileSystem)
    if (this.currentSize + entry.byteLength > this.maxBytes) {
      await this.#rotate()
      this.currentSize = 0
    }
    if (!this.handle) {
      this.handle = await this.fileSystem.open(this.path, 'a')
      this.stream = this.handle.createWriteStream?.()
      this.stream?.on('error', () => {})
    }
    if (this.stream) {
      await new Promise((resolve, reject) => {
        this.stream.write(entry, error => error ? reject(error) : resolve())
      })
    } else {
      await this.handle.appendFile(entry)
    }
    this.currentSize += entry.byteLength
  }

  async #closeFile() {
    const handle = this.handle
    const stream = this.stream
    this.handle = undefined
    this.stream = undefined
    if (!stream) {
      await handle?.close()
      return
    }
    const drained = finished(stream, { cleanup: true })
    stream.end()
    await drained
  }

  async #rotate() {
    await this.#closeFile()
    if (this.maxFiles === 1) {
      await this.fileSystem.writeFile(this.path, '')
      return
    }
    for (let index = this.maxFiles - 1; index >= 1; index -= 1) {
      const source = index === 1 ? this.path : `${this.path}.${index - 1}`
      const destination = `${this.path}.${index}`
      await this.fileSystem.rm(destination, { force: true })
      try {
        await this.fileSystem.rename(source, destination)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
  }

  async tail(maxLines = 200) {
    await this.queue
    const chunks = []
    for (let index = this.maxFiles - 1; index >= 1; index -= 1) {
      chunks.push(await readIfPresent(`${this.path}.${index}`, this.fileSystem))
    }
    chunks.push(await readIfPresent(this.path, this.fileSystem))
    return sanitizeLogHistory(chunks.join(''))
      .split(/\r?\n/u)
      .filter(Boolean)
      .slice(-maxLines)
      .join('\n')
  }
}
