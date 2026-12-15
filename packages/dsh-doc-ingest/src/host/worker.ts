import { Worker } from 'node:worker_threads'
import { MAX_PARSE_MS, type DocumentResult, type ParseRequest, type ParseResponse, type RenderedPdf } from '../core/types.ts'

import type { MediaTransformation } from '../core/media-types.ts'

type WorkerOptions = { signal?: AbortSignal; timeoutMs?: number; retire?: boolean }

interface WorkerSlot {
  worker: Worker
  active: boolean
  uses: number
  idle?: ReturnType<typeof setTimeout>
  fail?: (error: unknown) => void
  retirement?: Promise<void>
}

const MAX_WORKERS = 2
const MAX_WORKER_USES = 32
const WORKER_IDLE_MS = 8_000

export class ParseWorkerPool {
  readonly #slots = new Set<WorkerSlot>()

  constructor(private readonly url: URL, private readonly idleMs = WORKER_IDLE_MS) {}

  #create(): WorkerSlot {
    if (this.#slots.size >= MAX_WORKERS) throw new Error('Document extraction is busy. Retry when the current extraction finishes.')
    const worker = new Worker(this.url, {
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24, stackSizeMb: 4 },
    })
    // Parser diagnostics can contain untrusted input. The bounded response is
    // the only data from a parse that goes back to the desktop host.
    worker.stdout.resume()
    worker.stderr.resume()
    const slot: WorkerSlot = { worker, active: false, uses: 0 }
    const failed = (error: Error): void => {
      slot.fail?.(error)
      void this.#retire(slot)
    }
    worker.on('error', failed)
    worker.once('exit', code => failed(new Error(`Document parser stopped before returning a result (${code}).`)))
    this.#slots.add(slot)
    return slot
  }

  #retire(slot: WorkerSlot): Promise<void> {
    clearTimeout(slot.idle)
    slot.retirement ??= slot.worker.terminate().then(() => {}, () => {}).finally(() => this.#slots.delete(slot))
    return slot.retirement
  }

  async close(): Promise<void> {
    const slots = [...this.#slots]
    for (const slot of slots) slot.fail?.(new Error('Document parser pool closed.'))
    await Promise.all(slots.map(slot => this.#retire(slot)))
  }

  async run(request: ParseRequest, options: WorkerOptions = {}): Promise<DocumentResult | RenderedPdf | MediaTransformation> {
    options.signal?.throwIfAborted()
    const deadline = performance.now() + (options.timeoutMs ?? MAX_PARSE_MS)
    const slot = [...this.#slots].find(item => !item.active && !item.retirement) ?? this.#create()
    const { worker } = slot
    clearTimeout(slot.idle)
    slot.active = true
    slot.uses++
    worker.ref()
    let reusable = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    let message: ((response: ParseResponse) => void) | undefined
    try {
      return await new Promise((resolve, reject) => {
        slot.fail = reject
        abort = () => reject(options.signal?.reason ?? new Error('Document parse cancelled.'))
        const expire = () => reject(new Error('Document parse exceeded its time limit.'))
        message = response => {
          if (performance.now() >= deadline) return expire()
          reusable = true
          if (response.ok) resolve(response.result)
          else reject(new Error(response.message))
        }
        worker.once('message', message)
        timer = setTimeout(expire, Math.max(0, deadline - performance.now()))
        options.signal?.addEventListener('abort', abort, { once: true })
        if (options.signal?.aborted) abort()
        else {
          const transfer = request.kind === 'web' || request.kind === 'compare' ? [] : request.kind === 'media'
            ? request.job.inputs.map(input => input.bytes.buffer) : [request.bytes.buffer]
          worker.postMessage(request, transfer)
        }
      })
    } finally {
      clearTimeout(timer)
      if (abort) options.signal?.removeEventListener('abort', abort)
      if (message) worker.off('message', message)
      slot.fail = undefined
      if (options.retire || !reusable || slot.retirement || slot.uses >= MAX_WORKER_USES) await this.#retire(slot)
      else {
        slot.active = false
        worker.unref()
        slot.idle = setTimeout(() => { void this.#retire(slot) }, this.idleMs).unref()
      }
    }
  }
}

const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './parse-worker.ts' : './parse-worker.js', import.meta.url)
const pool = new ParseWorkerPool(workerUrl)

export function runParseWorker(request: Extract<ParseRequest, { kind: 'pdf-vision' }>, options?: WorkerOptions): Promise<RenderedPdf>
export function runParseWorker(request: Extract<ParseRequest, { kind: 'media' }>, options?: WorkerOptions): Promise<MediaTransformation>
export function runParseWorker(request: Exclude<ParseRequest, { kind: 'pdf-vision' | 'media' }>, options?: WorkerOptions): Promise<DocumentResult>

export async function runParseWorker(
  request: ParseRequest,
  options: WorkerOptions = {},
): Promise<DocumentResult | RenderedPdf | MediaTransformation> {
  return pool.run(request, options)
}
