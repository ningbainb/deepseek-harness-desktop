import { Worker } from 'node:worker_threads'
import { inputBuffers, type Work, type WorkReply } from './worker-protocol.ts'

const source = import.meta.url.endsWith('.ts')
const workerUrl = new URL(source ? './parse-worker.ts' : './parse-worker.js', import.meta.url)

export class UtilityWorker {
  private worker: Worker | undefined
  private idle: ReturnType<typeof setTimeout> | undefined
  private cancel: ((error: unknown) => Promise<void>) | undefined
  private stopping: Promise<unknown> | undefined
  private disposed = false
  private readonly idleMs: number
  private readonly timeoutMs: number

  constructor(idleMs = 10_000, timeoutMs = 30_000) {
    this.idleMs = idleMs
    this.timeoutMs = timeoutMs
  }

  async run(work: Work, signal: AbortSignal): Promise<Exclude<WorkReply, { error: string }>> {
    await this.stopping
    signal.throwIfAborted()
    if (this.disposed || this.cancel) throw new Error('Utility parser is unavailable or busy.')
    clearTimeout(this.idle)
    const worker = this.worker ??= this.start()
    worker.ref()
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => { void cancel(new Error('Utility operation timed out.')) }, this.timeoutMs)
      const abort = () => { void cancel(signal.reason) }
      const exited = () => { void cancel(new Error('Utility parser exited before returning a result.')) }
      const failure = (error: Error) => { void cancel(error) }
      const detach = () => {
        clearTimeout(deadline)
        signal.removeEventListener('abort', abort)
        worker.off('message', receive)
        worker.off('messageerror', failure)
        worker.off('error', failure)
        worker.off('exit', exited)
      }
      const cancel = async (error: unknown) => {
        if (this.worker !== worker) return
        this.worker = undefined
        // Keep the job occupied until termination. An abort may interrupt a synchronous codec.
        signal.removeEventListener('abort', abort)
        worker.off('message', receive)
        this.stopping = worker.terminate().catch(() => {})
        await this.stopping
        detach()
        this.cancel = undefined
        reject(error)
      }
      const receive = (reply: WorkReply) => {
        detach()
        this.cancel = undefined
        this.idle = setTimeout(() => { void this.stopIdle() }, this.idleMs)
        this.idle.unref()
        worker.unref()
        if ('error' in reply) reject(new Error(reply.error))
        else resolve(reply)
      }
      this.cancel = cancel
      signal.addEventListener('abort', abort, { once: true })
      worker.once('message', receive)
      worker.once('messageerror', failure)
      worker.once('error', failure)
      worker.once('exit', exited)
      try { worker.postMessage(work, inputBuffers(work)) } catch (error) { void cancel(error) }
    })
  }

  private start(): Worker {
    const worker = new Worker(workerUrl, {
      execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    })
    const dropIdle = () => {
      if (this.worker !== worker || this.cancel) return
      this.worker = undefined
      clearTimeout(this.idle)
    }
    worker.on('error', dropIdle)
    worker.once('exit', dropIdle)
    return worker
  }

  private async stopIdle(): Promise<void> {
    const worker = this.worker
    this.worker = undefined
    if (worker) this.stopping = worker.terminate().catch(() => {})
    await this.stopping
  }

  async dispose(): Promise<void> {
    this.disposed = true
    clearTimeout(this.idle)
    if (this.cancel) await this.cancel(new Error('Utility parser was stopped.'))
    else await this.stopIdle()
    await this.stopping
  }
}
