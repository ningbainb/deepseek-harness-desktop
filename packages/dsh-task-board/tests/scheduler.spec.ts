/**
 * Scheduler tests: the schedule heartbeat — due triggering, roll-forward,
 * gates (ready/disposed/disabled), and tab-visibility recovery. Drives
 * `tick` directly (no real timers).
 */
import { describe, expect, it } from 'vitest'
import { SchedulerService, type SchedulerDeps } from '../src/core/scheduler.ts'
import { createTask, withSchedule, type TaskRecord } from '../src/core/tasks.ts'

/** Local-time ms epoch helper. */
function at(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/** A task carrying an armed schedule rule. */
function scheduledTask(id: string, cron: string, nextRunAt: number | undefined, enabled = true): TaskRecord {
  const base = createTask({ title: id, description: '', prompt: '' }, at(2026, 1, 1, 0, 0), `t-${id}`)
  return withSchedule(base, { enabled, cron, nextRunAt, lastTriggeredAt: undefined }, at(2026, 1, 1, 0, 0))
}

interface Harness {
  scheduler: SchedulerService
  runs: string[]
  applied: Array<{ id: string; nextRunAt: number | undefined; lastTriggeredAt: number | undefined }>
  setTasks(tasks: TaskRecord[]): void
  setNow(ms: number): void
  setReady(ready: boolean): void
}

/** Build a scheduler with a controllable task list, clock, and ready gate. */
function makeHarness(overrides: Partial<SchedulerDeps> = {}): Harness {
  let tasks: TaskRecord[] = []
  let now = at(2026, 1, 1, 10, 0, 30)
  let ready = true
  const runs: string[] = []
  const applied: Array<{ id: string; nextRunAt: number | undefined; lastTriggeredAt: number | undefined }> = []
  const scheduler = new SchedulerService({
    tasks: () => tasks,
    now: () => now,
    runTask: async id => { runs.push(id); return true },
    applySchedule: (id, nextRunAt, lastTriggeredAt) => {
      applied.push({ id, nextRunAt, lastTriggeredAt })
      // Keep the in-memory task list consistent with what a controller would
      // persist, so a second tick sees the rolled-forward rule.
      tasks = tasks.map(task => task.id === id
        ? { ...task, schedule: { ...task.schedule!, nextRunAt, lastTriggeredAt } }
        : task)
    },
    ready: () => ready,
    ...overrides,
  })
  return {
    scheduler, runs, applied,
    setTasks: value => { tasks = value },
    setNow: value => { now = value },
    setReady: value => { ready = value },
  }
}

describe('SchedulerService.tick', () => {
  it('skips a missed workspace routine before its next occurrence, then runs once on time', async () => {
    const h = makeHarness()
    const due = at(2026, 1, 1, 9, 0)
    const task = withSchedule(scheduledTask('daily', '0 9 * * *', due), { misfirePolicy: 'skip' }, due)
    h.setTasks([{ ...task, pinnedWorkspace: 'finance' }])
    h.setNow(at(2026, 1, 2, 8, 0))
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied[0]).toEqual({ id: task.id, nextRunAt: at(2026, 1, 2, 9, 0), lastTriggeredAt: undefined })
    h.setNow(at(2026, 1, 2, 9, 0, 56))
    await h.scheduler.tick()
    await h.scheduler.tick()
    expect(h.runs).toEqual([task.id])
  })

  it('rolls a committed browser claim forward after restart without re-dispatching the same slot', async () => {
    const h = makeHarness()
    const due = at(2026, 1, 1, 10, 0)
    const task = { ...scheduledTask('daily', '0 10 * * *', due), pinnedWorkspace: 'finance' }
    const execution = { id: 'claim', sessionId: 'actual', browserScheduledAt: due, startedAt: due + 100,
      endedAt: undefined, result: undefined, error: undefined }
    h.setTasks([{ ...task, status: 'running', executions: [execution] }])
    await h.scheduler.tick()
    expect(h.applied).toEqual([])
    h.setTasks([{ ...task, status: 'done', executions: [{ ...execution, endedAt: due + 200, result: 'succeeded' }] }])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([{ id: task.id, nextRunAt: at(2026, 1, 2, 10, 0), lastTriggeredAt: due + 100 }])
  })

  it('keeps an explicitly personal routine in the Host even during browser fallback', async () => {
    const h = makeHarness()
    h.setTasks([{ ...scheduledTask('personal', '* * * * *', at(2026, 1, 1, 10, 0)), personalRoutineOwner: 'profile-owner' }])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
  })

  it('triggers a due task and rolls its schedule forward to the next cron match', async () => {
    const h = makeHarness()
    // Due at 10:00:00; tick runs at 10:00:30.
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
    expect(h.applied).toHaveLength(1)
    expect(h.applied[0].nextRunAt).toBe(at(2026, 1, 1, 10, 1, 0))
    expect(h.applied[0].lastTriggeredAt).toBe(at(2026, 1, 1, 10, 0, 30))
  })

  it('keeps the due slot when the run is rejected and retries on the next tick', async () => {
    let accept = false
    const h = makeHarness({ runTask: async id => { h.runs.push(id); return accept } })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    await h.scheduler.tick()
    // Rejected: the run was attempted but the schedule did not advance.
    expect(h.runs).toEqual(['t-a'])
    expect(h.applied).toEqual([])
    // Still due, so the next tick retries and now applies the roll-forward.
    accept = true
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a', 't-a'])
    expect(h.applied).toHaveLength(1)
    expect(h.applied[0].nextRunAt).toBe(at(2026, 1, 1, 10, 1, 0))
  })

  it.each([undefined, 'skip'] as const)('skips a sleep gap with policy %s and preserves the last trigger', async misfirePolicy => {
    const h = makeHarness()
    const lastTriggeredAt = at(2026, 1, 1, 9, 55)
    const task = scheduledTask('a', '*/5 * * * *', at(2026, 1, 1, 10, 0))
    h.setTasks([withSchedule(task, { lastTriggeredAt, misfirePolicy }, lastTriggeredAt)])
    h.setNow(at(2026, 1, 1, 12, 17))
    await h.scheduler.tick()
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([{ id: 't-a', nextRunAt: at(2026, 1, 1, 12, 20), lastTriggeredAt }])
    h.setNow(at(2026, 1, 1, 12, 20))
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
  })

  it('coalesces a sleep gap to one accepted run for an explicit run-once rule', async () => {
    const h = makeHarness()
    const due = at(2026, 1, 1, 10, 0)
    const now = at(2026, 1, 1, 12, 17)
    h.setTasks([withSchedule(scheduledTask('a', '*/5 * * * *', due), { misfirePolicy: 'run-once' }, due)])
    h.setNow(now)
    await h.scheduler.tick()
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
    expect(h.applied).toEqual([{ id: 't-a', nextRunAt: at(2026, 1, 1, 12, 20), lastTriggeredAt: now }])
  })

  it('rolls */5 schedules to the next 5-minute boundary', async () => {
    const h = makeHarness()
    h.setNow(at(2026, 1, 1, 10, 3, 0))
    h.setTasks([scheduledTask('a', '*/5 * * * *', at(2026, 1, 1, 10, 0, 0))])
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
    expect(h.applied[0].nextRunAt).toBe(at(2026, 1, 1, 10, 5, 0))
  })

  it('does not trigger before the due instant', async () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 1, 0))])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
  })

  it('ignores disabled rules and tasks without a schedule', async () => {
    const h = makeHarness()
    h.setTasks([
      scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0), false),
      createTask({ title: 'b', description: '', prompt: '' }, at(2026, 1, 1, 0, 0), 't-b'),
    ])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
  })

  it('recomputes a missing next-run instant instead of firing immediately', async () => {
    const h = makeHarness()
    // Enabled but nextRunAt lost (repaired/legacy data): recompute + wait.
    h.setTasks([scheduledTask('a', '*/5 * * * *', undefined)])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([{ id: 't-a', nextRunAt: at(2026, 1, 1, 10, 5, 0), lastTriggeredAt: undefined }])
    // The repaired rule is now armed for the future.
    await h.scheduler.tick()
    expect(h.applied).toHaveLength(1)
  })

  it('persists the next leap-day slot when repairing a missing cursor after reopening', async () => {
    const h = makeHarness()
    const now = Date.UTC(2025, 5, 1)
    h.setNow(now)
    h.setTasks([withSchedule(scheduledTask('leap', '0 0 29 2 *', undefined), { timezone: 'Pacific/Kiritimati' }, now)])
    await h.scheduler.tick()
    expect(h.applied).toEqual([{ id: 't-leap', nextRunAt: Date.UTC(2028, 1, 28, 10), lastTriggeredAt: undefined }])
    await h.scheduler.tick()
    expect(h.applied).toHaveLength(1)
    expect(h.runs).toEqual([])
  })

  it('skips rules whose cron cannot be recomputed', async () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', 'not a cron', undefined)])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
  })

  it('does not double-fire within consecutive ticks (schedule rolled forward)', async () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    await h.scheduler.tick()
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
    expect(h.applied).toHaveLength(1)
  })

  it('no-ops while the ready gate is closed, then fires once it opens', async () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    h.setReady(false)
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
    h.setReady(true)
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
  })

  it('yields a live browser fallback when Host ownership becomes active', async () => {
    let clientMayRun = false
    const h = makeHarness({ canRun: async () => clientMayRun })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
    clientMayRun = true
    await h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
  })

  it('keeps the browser ticker for unowned tasks while skipping one Host-owned task', async () => {
    const checked: string[] = []
    const h = makeHarness({
      canRunTask: async task => {
        checked.push(task.id)
        return task.id !== 't-host-owned'
      },
    })
    h.setTasks([
      scheduledTask('host-owned', '* * * * *', at(2026, 1, 1, 10, 0, 0)),
      scheduledTask('browser-owned', '* * * * *', at(2026, 1, 1, 10, 0, 0)),
    ])

    await h.scheduler.tick()

    expect(checked).toEqual(['t-host-owned', 't-browser-owned'])
    expect(h.runs).toEqual(['t-browser-owned'])
    expect(h.applied.map(entry => entry.id)).toEqual(['t-browser-owned'])
  })

  it('does not start a task disabled while checking Host ownership', async () => {
    let resume!: (allowed: boolean) => void
    const h = makeHarness({
      canRunTask: () => new Promise(resolve => { resume = resolve }),
    })
    const due = at(2026, 1, 1, 10, 0)
    h.setTasks([scheduledTask('a', '* * * * *', due)])
    const tick = h.scheduler.tick()
    h.setTasks([scheduledTask('a', '* * * * *', undefined, false)])
    resume(true)
    await tick
    expect(h.runs).toEqual([])
    expect(h.applied).toEqual([])
  })

  it('keeps a replacement schedule when an earlier scheduled run returns', async () => {
    let finish!: (accepted: boolean) => void
    const h = makeHarness({
      runTask: () => new Promise(resolve => { finish = resolve }),
    })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0))])
    const tick = h.scheduler.tick()
    h.setTasks([scheduledTask('a', '0 12 * * *', at(2026, 1, 1, 12, 0))])
    finish(true)
    await tick
    expect(h.applied).toEqual([])
    h.setNow(at(2026, 1, 1, 10, 1))
    await h.scheduler.tick()
    expect(h.applied).toEqual([])
  })

  it('serializes overlapping async ticks so a due slot is not admitted twice', async () => {
    let resolveRun: (() => void) | undefined
    const h = makeHarness({
      runTask: async id => {
        h.runs.push(id)
        await new Promise<void>(resolve => { resolveRun = resolve })
        return true
      },
    })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    const first = h.scheduler.tick()
    await Promise.resolve()
    const second = h.scheduler.tick()
    expect(h.runs).toEqual(['t-a'])
    resolveRun!()
    await Promise.all([first, second])
    expect(h.applied).toHaveLength(1)
  })

  it('does not overwrite a newer page or probe the next task when dispatch returns after disposal', async () => {
    let finish!: (accepted: boolean) => void
    const probes: string[] = []
    const h = makeHarness({
      canRunTask: task => { probes.push(task.id); return true },
      runTask: () => new Promise(resolve => { finish = resolve }),
    })
    const due = at(2026, 1, 1, 10, 0)
    h.setTasks([scheduledTask('a', '* * * * *', due), scheduledTask('b', '* * * * *', due)])
    const tick = h.scheduler.tick()
    await Promise.resolve()
    h.scheduler.dispose()
    finish(true)
    await tick
    expect(h.applied).toEqual([])
    expect(probes).toEqual(['t-a'])
  })

  it('stops triggering after dispose', async () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    h.scheduler.dispose()
    await h.scheduler.tick()
    expect(h.runs).toEqual([])
  })
})

describe('SchedulerService lifecycle', () => {
  it('start performs an immediate catch-up tick', () => {
    const h = makeHarness()
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 0, 0))])
    h.scheduler.start()
    h.scheduler.dispose()
    expect(h.runs).toEqual(['t-a'])
  })

  it('ticks on tab-visibility recovery through the environment listener', () => {
    let listener: (() => void) | undefined
    const environment: SchedulerDeps['environment'] = {
      addEventListener: (_type, fn) => { listener = fn },
      removeEventListener: () => { listener = undefined },
    }
    const h = makeHarness({ environment })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 1, 0))])
    h.scheduler.start() // 10:00:30 → due 10:01:00, not due yet
    h.setNow(at(2026, 1, 1, 10, 1, 30))
    listener!() // visibilitychange → immediate tick → due
    h.scheduler.dispose()
    expect(h.runs).toEqual(['t-a'])
    expect(listener).toBeUndefined() // listener unregistered on dispose
  })
})

/** Scheduler cleanup: the controlled ticker's shutdown contract. */
describe('SchedulerService controlled ticker', () => {
  it('start arms exactly one interval; a second start is a no-op (single-instance guard)', () => {
    const setCalls: number[] = []
    const clearCalls: number[] = []
    const originalSet = globalThis.setInterval
    const originalClear = globalThis.clearInterval
    globalThis.setInterval = ((_fn: (...args: unknown[]) => void, ms?: number) => {
      setCalls.push(ms ?? 0)
      return 42 as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval
    globalThis.clearInterval = ((id: number) => { clearCalls.push(id) }) as unknown as typeof clearInterval
    try {
      const h = makeHarness()
      h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 1, 0))])
      h.scheduler.start()
      h.scheduler.start() // second arm while running must not stack a second interval
      expect(setCalls).toHaveLength(1)
      h.scheduler.dispose()
      expect(clearCalls).toEqual([42])
    } finally {
      globalThis.setInterval = originalSet
      globalThis.clearInterval = originalClear
    }
  })

  it('stop clears the timer and unregisters the environment listener, and is idempotent', () => {
    let addCount = 0
    let removeCount = 0
    const environment: SchedulerDeps['environment'] = {
      addEventListener: (_type, fn) => { void fn; addCount += 1 },
      removeEventListener: () => { removeCount += 1 },
    }
    const h = makeHarness({ environment })
    h.scheduler.start()
    expect(addCount).toBe(1)
    h.scheduler.stop()
    h.scheduler.stop() // second stop: no extra teardown on an already-cleared ticker
    h.scheduler.stop()
    expect(removeCount).toBe(1)
    expect(h.runs).toEqual([])
  })

  it('stop unregisters the live visibility listener (no recovery tick after stop)', () => {
    let listener: (() => void) | undefined
    let removeCount = 0
    const environment: SchedulerDeps['environment'] = {
      addEventListener: (_type, fn) => { listener = fn },
      removeEventListener: () => { removeCount += 1 },
    }
    const h = makeHarness({ environment })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 1, 0))])
    h.scheduler.start()
    expect(listener).toBeDefined()
    h.setNow(at(2026, 1, 1, 10, 2, 0))
    h.scheduler.stop()
    expect(removeCount).toBe(1)
  })

  it('an in-flight visibility listener no-ops once the ticker is stopped (terminal)', () => {
    let listener: (() => void) | undefined
    const environment: SchedulerDeps['environment'] = {
      addEventListener: (_type, fn) => { listener = fn },
      removeEventListener: () => {},
    }
    const h = makeHarness({ environment })
    h.setTasks([scheduledTask('a', '* * * * *', at(2026, 1, 1, 10, 1, 0))])
    h.scheduler.start()
    h.setNow(at(2026, 1, 1, 10, 2, 0))
    h.scheduler.stop()
    listener!() // stale captured listener firing after stop must not trigger a run
    expect(h.runs).toEqual([])
  })

  it('start after stop stays inert (stop is terminal, no timer is re-armed)', () => {
    let removeCount = 0
    const environment: SchedulerDeps['environment'] = {
      addEventListener: () => {},
      removeEventListener: () => { removeCount += 1 },
    }
    const h = makeHarness({ environment })
    h.scheduler.start()
    h.scheduler.stop()
    const before = removeCount
    h.scheduler.start() // terminal stop: re-start must not re-arm a timer/listener
    expect(removeCount).toBe(before)
    h.scheduler.stop()
    expect(removeCount).toBe(before)
  })

  it('dispose is idempotent and clears the timer exactly once', () => {
    const clearCalls: number[] = []
    const originalSet = globalThis.setInterval
    const originalClear = globalThis.clearInterval
    globalThis.setInterval = ((_fn: (...args: unknown[]) => void) => 7 as unknown as ReturnType<typeof setInterval>) as typeof setInterval
    globalThis.clearInterval = ((id: number) => { clearCalls.push(id) }) as unknown as typeof clearInterval
    try {
      const h = makeHarness()
      h.scheduler.start()
      h.scheduler.dispose()
      h.scheduler.dispose()
      expect(clearCalls).toEqual([7])
    } finally {
      globalThis.setInterval = originalSet
      globalThis.clearInterval = originalClear
    }
  })
})
