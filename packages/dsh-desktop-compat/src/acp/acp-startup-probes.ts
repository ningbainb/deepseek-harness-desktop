import type { AcpProbeResult } from './types.ts'

const MAX_RUNNING_PROBES = 4
const MAX_CACHED_PROBES = 64
const CACHE_TTL_MS = 5 * 60_000

export function probeError(agentId: string, error: 'REQUEST_TIMEOUT' | 'PROBE_CANCELLED'): AcpProbeResult {
  return { agentId, state: 'error', error }
}

async function waitForSharedProbe(job: ProbeJob, remaining: number): Promise<AcpProbeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([job.promise, new Promise<AcpProbeResult>(resolve => {
      timer = setTimeout(() => resolve(probeError(job.agentId, 'REQUEST_TIMEOUT')), remaining)
    })])
  } finally {
    clearTimeout(timer)
  }
}

interface ProbeRequest {
  key: string
  agentId: string
  deadline: number
  force?: boolean
  negotiate(signal: AbortSignal): Promise<AcpProbeResult>
}

type ProbeJob = ProbeRequest & {
  promise: Promise<AcpProbeResult>
  resolve(result: AcpProbeResult): void
  reject(error: unknown): void
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
}

/** Own startup-only probes until their subprocesses close. Live sessions have their own lifecycle. */
export class AcpStartupProbes {
  private readonly pending = new Map<string, ProbeJob>()
  private readonly running = new Set<ProbeJob>()
  private readonly cache = new Map<string, { key: string; expiresAt: number; result: AcpProbeResult }>()
  private closed = false

  request(request: ProbeRequest): Promise<AcpProbeResult> {
    const { agentId, key, force, deadline } = request
    if (this.closed) return Promise.resolve(probeError(agentId, 'PROBE_CANCELLED'))
    const remaining = deadline - Date.now()
    if (remaining <= 0) return Promise.resolve(probeError(agentId, 'REQUEST_TIMEOUT'))
    const pending = this.pending.get(key)
    if (pending) return deadline < pending.deadline ? waitForSharedProbe(pending, remaining) : pending.promise
    const cached = this.cache.get(agentId)
    if (!force && cached?.key === key && cached.expiresAt > Date.now()) {
      this.cache.delete(agentId)
      this.cache.set(agentId, cached)
      return Promise.resolve(cached.result)
    }

    this.cache.delete(agentId)
    let resolve!: ProbeJob['resolve']
    let reject!: ProbeJob['reject']
    const promise = new Promise<AcpProbeResult>((yes, no) => { resolve = yes; reject = no })
    const job: ProbeJob = {
      ...request, promise, resolve, reject, controller: new AbortController(),
      timer: setTimeout(() => this.expire(job), remaining),
    }
    this.pending.set(key, job)
    this.drain()
    return job.promise
  }

  invalidateAgent(agentId: string): void {
    this.cache.delete(agentId)
    for (const job of this.pending.values()) if (job.agentId === agentId) this.cancel(job)
  }

  async close(): Promise<void> {
    this.closed = true
    this.cache.clear()
    for (const job of this.pending.values()) this.cancel(job)
    await Promise.allSettled([...this.running].map(job => job.promise))
  }

  private cancel(job: ProbeJob): void {
    this.pending.delete(job.key)
    clearTimeout(job.timer)
    job.controller.abort()
    if (!this.running.has(job)) job.resolve(probeError(job.agentId, 'PROBE_CANCELLED'))
  }

  private expire(job: ProbeJob): void {
    this.pending.delete(job.key)
    job.resolve(probeError(job.agentId, 'REQUEST_TIMEOUT'))
  }

  private drain(): void {
    if (this.closed) return
    for (const job of this.pending.values()) {
      if (this.running.size >= MAX_RUNNING_PROBES) return
      if (this.running.has(job)) continue
      clearTimeout(job.timer)
      if (job.deadline <= Date.now()) {
        this.expire(job)
        continue
      }
      this.running.add(job)
      void this.run(job)
    }
  }

  private async run(job: ProbeJob): Promise<void> {
    const { agentId, key, controller } = job
    try {
      const result = await job.negotiate(controller.signal)
      if (controller.signal.aborted) job.resolve(probeError(agentId, 'PROBE_CANCELLED'))
      else {
        if (result.state === 'ready') {
          this.cache.delete(agentId)
          this.cache.set(agentId, { key, expiresAt: Date.now() + CACHE_TTL_MS, result })
          const oldest = this.cache.keys().next().value
          if (oldest !== undefined && this.cache.size > MAX_CACHED_PROBES) this.cache.delete(oldest)
        }
        job.resolve(result)
      }
    } catch (error) {
      job.reject(error)
    } finally {
      this.running.delete(job)
      if (this.pending.get(key) === job) this.pending.delete(key)
      this.drain()
    }
  }
}
