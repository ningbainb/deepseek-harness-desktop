import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'

type WorkerCommand = {
  channel: string
  endpoint: string
  options: unknown
  operation: string
  args: readonly unknown[]
}

type WorkerReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; code?: string }

export class SqliteWorkerError extends Error {
  constructor(readonly code = 'unavailable') {
    super('Local database operation failed')
    this.name = 'SqliteWorkerError'
  }
}

const MAX_PENDING = 128
const poolKey = Symbol.for('ningbainb.dsh.shared-sqlite-worker.v1')
const globalWorkers = globalThis as typeof globalThis & { [poolKey]?: WorkerPool }

const WORKER_ENV_ALLOWLIST = ['TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'LOCALAPPDATA', 'SystemRoot', 'WINDIR'] as const

function safeWorkerEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of WORKER_ENV_ALLOWLIST) {
    const value = process.env[key]
    if (typeof value === 'string') env[key] = value
  }
  return env
}

class WorkerPool {
  private readonly worker: Worker
  private readonly channels = new Set<string>()
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  private nextId = 0
  private dead = false

  constructor(url: URL) {
    this.worker = new Worker(url, {
      env: safeWorkerEnv(), execArgv: [], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24 },
    })
    this.worker.stdout.resume()
    this.worker.stderr.resume()
    this.worker.on('message', (reply: WorkerReply) => {
      const callback = this.pending.get(reply.id)
      if (callback === undefined) return
      this.pending.delete(reply.id)
      if (reply.ok) callback.resolve(reply.result)
      else callback.reject(new SqliteWorkerError(reply.code))
      this.releaseIfIdle()
    })
    this.worker.once('error', () => this.rejectPending())
    this.worker.once('exit', () => this.rejectPending())
    this.worker.unref()
  }

  call(command: WorkerCommand): Promise<unknown> {
    if (this.dead || this.pending.size >= MAX_PENDING && command.operation !== '$close') {
      return Promise.reject(new SqliteWorkerError('busy'))
    }
    const isClose = command.operation === '$close'
    const isNewChannel = !isClose && !this.channels.has(command.channel)
    if (isClose) {
      if (!this.channels.delete(command.channel)) return Promise.resolve(undefined)
    } else if (isNewChannel) this.channels.add(command.channel)
    const id = this.nextId++
    this.worker.ref()
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try { this.worker.postMessage({ id, ...command }) }
      catch {
        this.pending.delete(id)
        if (isNewChannel) this.channels.delete(command.channel)
        this.releaseIfIdle()
        reject(new SqliteWorkerError())
      }
    })
  }

  private releaseIfIdle(): void {
    if (this.pending.size !== 0) return
    if (this.channels.size > 0) this.worker.unref()
    else {
      this.rejectPending()
      void this.worker.terminate()
    }
  }

  private rejectPending(): void {
    this.dead = true
    if (globalWorkers[poolKey] === this) delete globalWorkers[poolKey]
    for (const { reject } of this.pending.values()) reject(new SqliteWorkerError())
    this.pending.clear()
  }
}

/** One lazily opened connection group in the process-wide SQLite Worker. */
export class SqliteWorkerClient {
  private readonly channel = randomUUID()
  private used = false
  private closed = false
  private runtime: URL
  private endpoint: URL
  private options: unknown

  constructor(runtime: URL, endpoint: URL, options: unknown) {
    this.runtime = runtime
    this.endpoint = endpoint
    this.options = options
  }

  call<T>(operation: string, ...args: readonly unknown[]): Promise<T> {
    if (this.closed) return Promise.reject(new SqliteWorkerError())
    const pool = globalWorkers[poolKey] ??= new WorkerPool(this.runtime)
    this.used = true
    return pool.call({ channel: this.channel, endpoint: this.endpoint.href, options: this.options, operation, args }) as Promise<T>
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (!this.used || !globalWorkers[poolKey]) return
    await globalWorkers[poolKey].call({
      channel: this.channel, endpoint: this.endpoint.href, options: undefined, operation: '$close', args: [],
    })
  }
}
