import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId } from '@ningbainb/dsh-user-scope'
import type { GrowthCaptureJob, GrowthCaptureQueue } from '../src/core/growth-observations.ts'
import { createGrowthCaptureRunner } from '../src/host/growth-capture-runner.ts'

const owner = 'capture-owner' as PrincipalId
const job: GrowthCaptureJob = {
  revision: 3,
  source: { sessionId: 'capture-session', seq: 104, time: 25, inputSeq: 102, inputTime: 22, kind: 'correction' },
  startSeq: 101, startTime: 21, turn: 4, inputDigest: 'a'.repeat(64),
}

function fixture() {
  const state = { owner: owner as PrincipalId | undefined, revision: job.revision, accessible: true }
  const options = {
    owner: () => state.owner,
    isActive: (_owner: PrincipalId, revision: number) => state.revision === revision,
    hasAccess: () => state.accessible,
    queue: vi.fn(async (): Promise<GrowthCaptureQueue> => ({ jobs: [] })),
    verify: vi.fn(async (): Promise<'verified' | 'invalid' | 'retry'> => 'verified'),
    settle: vi.fn(async () => true),
  }
  return { state, options, runner: createGrowthCaptureRunner(options) }
}

describe('conversation growth capture recovery', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 1000 }) })
  afterEach(() => { vi.useRealTimers() })

  it('waits for the due capture and leaves an empty queue idle', async () => {
    const { runner, options } = fixture()
    options.queue.mockResolvedValueOnce({ jobs: [], nextRetryAt: 1250 }).mockResolvedValueOnce({ jobs: [job] })
    runner.wake()
    await vi.advanceTimersByTimeAsync(249)
    expect(options.queue).toHaveBeenCalledOnce()
    expect(options.verify).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(options.verify).toHaveBeenCalledExactlyOnceWith(job, expect.any(Function))
    expect(options.settle).toHaveBeenCalledExactlyOnceWith(owner, job, 'verified')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(options.queue).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    runner.dispose()
  })

  it('uses a durable retry after a failed settlement and coalesces concurrent wakes', async () => {
    const { runner, options } = fixture()
    options.queue.mockResolvedValueOnce({ jobs: [job] })
    options.settle.mockRejectedValueOnce(new Error('transaction was interrupted'))
    runner.wake()
    runner.wake()
    await vi.advanceTimersByTimeAsync(5)
    expect(options.verify).toHaveBeenCalledOnce()
    expect(options.settle).toHaveBeenNthCalledWith(1, owner, job, 'verified')
    expect(options.settle).toHaveBeenNthCalledWith(2, owner, job, 'retry')
    runner.dispose()
  })

  it('does not settle after a consent change during an authoritative read', async () => {
    const { state, runner, options } = fixture()
    options.queue.mockResolvedValueOnce({ jobs: [job] })
    const pending = Promise.withResolvers<'verified'>()
    options.verify.mockReturnValueOnce(pending.promise)
    runner.wake()
    await vi.advanceTimersByTimeAsync(1)
    expect(options.verify).toHaveBeenCalledOnce()
    state.revision++
    pending.resolve('verified')
    await vi.advanceTimersByTimeAsync(1)
    expect(options.settle).not.toHaveBeenCalled()
    runner.dispose()
  })

  it('removes an inaccessible reference without opening the source', async () => {
    const { state, runner, options } = fixture()
    state.accessible = false
    options.queue.mockResolvedValueOnce({ jobs: [job] })
    runner.wake()
    await vi.advanceTimersByTimeAsync(5)
    expect(options.verify).not.toHaveBeenCalled()
    expect(options.settle).toHaveBeenCalledExactlyOnceWith(owner, job, 'invalid')
    runner.dispose()
  })
})
