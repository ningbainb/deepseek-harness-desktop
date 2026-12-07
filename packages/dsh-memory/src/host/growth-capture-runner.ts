import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import type { GrowthCaptureJob, GrowthCaptureQueue } from '../core/growth-observations.ts'

type CaptureDisposition = 'verified' | 'invalid' | 'retry'
const STORE_RETRY_MS = 5_000

interface GrowthCaptureRunnerOptions {
  owner(): PrincipalId | undefined
  isActive(owner: PrincipalId, revision: number): boolean
  hasAccess(owner: PrincipalId, job: GrowthCaptureJob): boolean
  queue(owner: PrincipalId): Promise<GrowthCaptureQueue>
  verify(job: GrowthCaptureJob, isCurrent: () => boolean): Promise<CaptureDisposition>
  settle(owner: PrincipalId, job: GrowthCaptureJob, disposition: CaptureDisposition): Promise<boolean>
}

/** Resume only admitted references, one at a time, and sleep when the inbox is empty. */
export function createGrowthCaptureRunner(options: GrowthCaptureRunnerOptions): { wake(): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timing = Infinity
  let running = false
  let requested = false
  let disposed = false

  function schedule(at: number): void {
    if (disposed || at >= timing) return
    clearTimeout(timer)
    timing = at
    timer = setTimeout(() => {
      timing = Infinity
      timer = undefined
      void run()
    }, Math.min(2_147_483_647, Math.max(0, at - Date.now())))
    timer.unref?.()
  }

  async function dispatch(): Promise<number | undefined> {
    const owner = options.owner()
    if (owner === undefined) return undefined
    const { jobs, nextRetryAt } = await options.queue(owner)
    if (disposed || options.owner() !== owner) return undefined
    const [job] = jobs
    if (!job) return nextRetryAt
    const active = () => !disposed && options.owner() === owner && options.isActive(owner, job.revision)
    if (!active()) return undefined
    const authorized = () => active() && options.hasAccess(owner, job)
    let result: CaptureDisposition = authorized() ? await options.verify(job, authorized) : 'invalid'
    if (!active()) return undefined
    if (!authorized()) result = 'invalid'
    try {
      if (!await options.settle(owner, job, result)) return Date.now() + STORE_RETRY_MS
    } catch (error) {
      // Settlement rolled back. Back off durably when the same grant still owns the job.
      if (!active()) return undefined
      if (result === 'retry') throw error
      if (!await options.settle(owner, job, 'retry')) return Date.now() + STORE_RETRY_MS
    }
    return Date.now()
  }

  async function run(): Promise<void> {
    running = true
    let next: number | undefined
    try { next = await dispatch() }
    catch { if (options.owner() !== undefined) next = Date.now() + STORE_RETRY_MS }
    finally {
      running = false
      if (requested) {
        requested = false
        schedule(Date.now())
      } else if (next !== undefined) schedule(next)
    }
  }

  return {
    wake() {
      if (running) requested = true
      else schedule(Date.now())
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
    },
  }
}
