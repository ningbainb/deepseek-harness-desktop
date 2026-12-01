type WriteLine = (line: string) => void
type Launch = (signal: AbortSignal, start: (write: WriteLine, close: () => void, cwd: string) => void) => AsyncGenerator<string>

class AcpProcess {
  private readonly abort = new AbortController()
  private readonly input = Promise.withResolvers<{ write: WriteLine; cwd: string }>()
  private readonly stream: AsyncGenerator<string>
  private pending?: Promise<IteratorResult<string>>
  private closing?: Promise<void>
  private sequence = 0
  initialized = false
  uses = 0

  constructor(launch: Launch) {
    this.stream = launch(this.abort.signal, (write, _, cwd) => this.input.resolve({ write, cwd }))
    this.pending = this.stream.next()
    void this.pending.then(result => {
      if (result.done) this.input.reject(new Error('Antigravity ACP stopped before starting.'))
    }, error => this.input.reject(error))
    void this.input.promise.catch(() => {})
  }

  ready() { return this.input.promise }
  nextId(): number { return ++this.sequence }

  async read(): Promise<string> {
    const result = await (this.pending ?? this.stream.next())
    this.pending = undefined
    if (result.done) throw new Error('Antigravity ACP stopped before returning a result.')
    return result.value
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.abort.abort()
      try { await this.stream.return(undefined) } catch { /* The process may have already failed. */ }
    })()
  }
}

interface Entry {
  key: string
  process: AcpProcess
  leased: boolean
  timer?: ReturnType<typeof setTimeout>
}

interface PendingLease {
  key: string
  launch: Launch
  signal: AbortSignal
  settled: ReturnType<typeof Promise.withResolvers<AcpLease>>
}

export interface AcpLease {
  process: AcpProcess
  release(reusable: boolean): void
}

const MAX_PROCESSES = 2
const MAX_WAITING = 12
const MAX_SESSIONS_PER_PROCESS = 12
const IDLE_MS = 15_000

/** A process handles one isolated ACP session at a time. No caller borrows another turn's session. */
export class AcpProcessPool {
  private readonly entries = new Set<Entry>()
  private readonly waiting: PendingLease[] = []
  private disposed = false

  acquire(key: string, launch: Launch, signal: AbortSignal): Promise<AcpLease> {
    signal.throwIfAborted()
    if (this.disposed) throw new Error('Antigravity ACP pool has stopped.')
    if (this.waiting.length >= MAX_WAITING) throw new Error('Antigravity ACP is busy.')
    const settled = Promise.withResolvers<AcpLease>()
    const pending = { key, launch, signal, settled }
    const cancel = () => {
      const index = this.waiting.indexOf(pending)
      if (index >= 0) this.waiting.splice(index, 1)
      settled.reject(signal.reason)
    }
    this.waiting.push(pending)
    signal.addEventListener('abort', cancel, { once: true })
    this.dispatch()
    return settled.promise.finally(() => signal.removeEventListener('abort', cancel))
  }

  private dispatch(): void {
    const next = this.waiting[0]
    if (this.disposed || !next) return
    let entry = [...this.entries].find(item => !item.leased && item.key === next.key)
    if (!entry && this.entries.size >= MAX_PROCESSES) {
      const idle = [...this.entries].find(item => !item.leased)
      if (idle) this.retire(idle)
      return
    }
    this.waiting.shift()
    if (!entry) {
      entry = { key: next.key, process: new AcpProcess(next.launch), leased: false }
      this.entries.add(entry)
    }
    clearTimeout(entry.timer)
    entry.leased = true
    entry.process.uses++
    const leased = entry
    let released = false
    next.settled.resolve({
      process: entry.process,
      release: reusable => {
        if (released) return
        released = true
        if (this.disposed || !reusable || leased.process.uses >= MAX_SESSIONS_PER_PROCESS) {
          this.retire(leased)
          return
        }
        leased.leased = false
        leased.timer = setTimeout(() => this.retire(leased), IDLE_MS)
        leased.timer.unref()
        this.dispatch()
      },
    })
    this.dispatch()
  }

  private retire(entry: Entry): void {
    clearTimeout(entry.timer)
    entry.leased = true
    void entry.process.close().finally(() => {
      this.entries.delete(entry)
      this.dispatch()
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const waiter of this.waiting.splice(0)) waiter.settled.reject(new Error('Antigravity ACP pool has stopped.'))
    await Promise.all([...this.entries].map(entry => {
      clearTimeout(entry.timer)
      return entry.process.close()
    }))
    this.entries.clear()
  }
}
