import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'

import { sanitizeLogHistory, sanitizeLogLine } from './log-redaction.mjs'

export { sanitizeLogLine }

const DEFAULT_FILE_SYSTEM = { mkdir, open, readFile, rename, rm, stat, writeFile }
const MAX_TAIL_ATTEMPTS = 3

async function fileSize(path, fileSystem) {
  try {
    return (await fileSystem.stat(path)).size
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
}

async function readIfPresent(path, fileSystem, signal) {
  try {
    return await fileSystem.readFile(path, signal ? { encoding: 'utf8', signal } : 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

function encodeLogEntry(value, maxBytes) {
  const entry = Buffer.from(`${sanitizeLogLine(value).replace(/[\r\n]+$/u, '')}\n`, 'utf8')
  let offset = Math.max(0, entry.byteLength - maxBytes)
  // A UTF-8 continuation byte cannot start the retained suffix.
  while ((entry[offset] & 0xc0) === 0x80) offset++
  return entry.subarray(offset)
}

async function waitForLogWrites(operation, signal) {
  if (!signal) return operation
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers()
  const cancel = () => reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([operation, promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export class BoundedLogStore {
  #rotation = Promise.resolve()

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
    const entry = encodeLogEntry(value, this.maxBytes)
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

  #pathAt(index) {
    return index === 0 ? this.path : `${this.path}.${index}`
  }

  async #rotate() {
    const { promise, resolve } = Promise.withResolvers()
    this.#rotation = promise
    try {
      await this.#closeFile()
      if (this.maxFiles === 1) {
        await this.fileSystem.writeFile(this.path, '')
        return
      }
      for (let index = this.maxFiles - 1; index >= 1; index--) {
        const destination = this.#pathAt(index)
        await this.fileSystem.rm(destination, { force: true })
        try {
          await this.fileSystem.rename(this.#pathAt(index - 1), destination)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
    } finally {
      resolve()
    }
  }

  async #readHistory(rotation, signal) {
    const chunks = []
    try {
      for (let index = this.maxFiles - 1; index >= 0; index--) {
        signal?.throwIfAborted()
        chunks.push(await readIfPresent(this.#pathAt(index), this.fileSystem, signal))
        signal?.throwIfAborted()
        if (rotation !== this.#rotation) return undefined
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (rotation !== this.#rotation) return undefined
      throw error
    }
    return chunks.join('')
  }

  async tail(maxLines = 200, { signal } = {}) {
    // Include already accepted writes without enrolling reads in their queue.
    await waitForLogWrites(this.queue, signal)
    for (let attempt = 0; attempt < MAX_TAIL_ATTEMPTS; attempt++) {
      const rotation = this.#rotation
      await waitForLogWrites(rotation, signal)
      if (rotation !== this.#rotation) continue
      const history = await this.#readHistory(rotation, signal)
      signal?.throwIfAborted()
      if (history !== undefined && rotation === this.#rotation) {
        return sanitizeLogHistory(history).split(/\r?\n/u).filter(Boolean).slice(-maxLines).join('\n')
      }
    }
    signal?.throwIfAborted()
    throw new Error('runtime log kept rotating during snapshot collection')
  }
}
