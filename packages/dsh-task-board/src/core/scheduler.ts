/**
 * Browser-side scheduler: the heartbeat behind scheduled task runs.
 *
 * The board is a pure client plugin with no server channel, so "定时任务"
 * lives in the tab: a timer ticks every minute (plus immediately on tab
 * visibility recovery) and triggers any task whose `schedule.nextRunAt` is
 * due, rolling the schedule forward to the next cron match before triggering
 * so the same tick never double-fires. Missed runs are skipped, never queued:
 * a task still running at its due instant is skipped by the controller's
 * runTask guard and simply waits for the next cron match.
 *
 * The ticker is controlled: `start` arms a single interval guarded by an
 * idempotence check (a second start while running is a no-op, so wiring can
 * never leak a duplicate timer), and `stop`/`dispose` clear the timer and
 * drop the environment listeners. The board unmount path calls stop/dispose,
 * so no interval or listener outlives the board.
 *
 * Framework-free: all runtime access flows through the injected deps
 * (structural faces), so tests drive ticks directly without timers.
 */
import { advanceDueSlot, nextRunAtMsInTimeZone } from './schedule.ts'
import type { TaskRecord } from './tasks.ts'

/** Everything the scheduler needs from its host (the board controller). */
export interface SchedulerDeps {
  /** Read the current task ledger (the controller snapshot). */
  tasks(): readonly TaskRecord[]
  /** Clock; defaults to Date.now in the controller wiring. */
  now(): number
  /** Trigger one task's real execution (the controller's runTask); resolves
   *  true when the run was accepted, false when rejected (e.g. the task is
   *  already running). */
  runTask(id: string, canStart?: () => boolean): Promise<boolean>
  /** Persist a rolled-forward schedule (next due + this trigger instant). */
  applySchedule(id: string, nextRunAt: number | undefined, lastTriggeredAt: number | undefined): void
  /** Tick cadence; defaults to 60_000 ms. */
  tickMs?: number
  /**
   * Gate: while false the tick no-ops (e.g. the session list baseline has not
   * arrived on page load, so executions would fail). Defaults to always ready.
   */
  ready?: () => boolean
  /**
   * Optional asynchronous admission gate. The Desktop client uses this to
   * yield a live browser ticker if the fixed Host status route starts
   * reporting durable scheduler ownership after page bootstrap.
   */
  canRun?: () => boolean | Promise<boolean>
  /**
   * Optional per-task admission gate. The Desktop Host scheduler uses this
   * instead of disabling the entire browser ticker: false means the Host has
   * published ownership of this one task, while every other task remains a
   * normal browser schedule.
   */
  canRunTask?: (task: TaskRecord) => boolean | Promise<boolean>
  /** Environment listeners for tab-visibility recovery (browser only). */
  environment?: {
    addEventListener(type: 'visibilitychange', listener: () => void): void
    removeEventListener(type: 'visibilitychange', listener: () => void): void
  }
}
/**
 * The schedule heartbeat (see module doc). `tick` is public so tests and
 * callers can drive a check without waiting for the interval.
 */
export class SchedulerService {
  private timer: ReturnType<typeof setInterval> | undefined
  private environmentListener: (() => void) | undefined
  private disposed = false
  private started = false
  private ticking = false

  /** @param deps - tasks/clock/trigger/apply faces (see {@link SchedulerDeps}). */
  constructor(private readonly deps: SchedulerDeps) {}

  /**
   * Start ticking: one immediate check (catch-up after reload) + the interval.
   * Single-instance: a second start while already armed is a no-op, so a
   * re-entrant mount can never stack a duplicate timer.
   */
  start(): void {
    if (this.disposed) return
    if (this.started) return
    this.started = true
    // Immediate catch-up tick: schedules whose due instant passed while the
    // tab was closed are triggered as soon as the runtime is ready.
    this.tick()
    this.timer = setInterval(() => { this.tick() }, this.deps.tickMs ?? 60_000)
    if (this.deps.environment !== undefined) {
      this.environmentListener = () => { this.tick() }
      this.deps.environment.addEventListener('visibilitychange', this.environmentListener)
    }
  }

  /**
   * Stop ticking and drop listeners (idempotent). Preferred shutdown verb for
   * callers that treat the scheduler as a controlled ticker; `dispose` is an
   * alias.
   */
  stop(): void {
    this.dispose()
  }

  /** Stop ticking and drop listeners (idempotent). */
  dispose(): void {
    if (this.disposed && this.timer === undefined && this.environmentListener === undefined) return
    this.disposed = true
    this.started = false
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.environmentListener !== undefined && this.deps.environment !== undefined) {
      this.deps.environment.removeEventListener('visibilitychange', this.environmentListener)
      this.environmentListener = undefined
    }
  }

  /**
   * Check every enabled schedule and trigger the due ones. Idempotent per
   * task per tick: the schedule is rolled forward only after runTask accepts
   * the run, so a rejected run keeps its due slot and is retried on the next
   * tick instead of being silently dropped.
   */
  async tick(): Promise<void> {
    if (this.disposed || this.ticking) return
    this.ticking = true
    try {
      if (this.deps.ready !== undefined && !this.deps.ready()) return
      if (this.deps.canRun !== undefined && !await this.deps.canRun()) return
      // A Host ownership probe can suspend briefly. Never dispatch after the
      // board has been unloaded while that probe was in flight.
      if (this.disposed) return
      const now = this.deps.now()
      for (const task of this.deps.tasks()) {
        const schedule = task.schedule
        if (task.personalRoutineOwner !== undefined || schedule === undefined || !schedule.enabled) continue
        if (schedule.nextRunAt !== undefined && schedule.nextRunAt > now) continue
        if (this.deps.canRunTask !== undefined && !await this.deps.canRunTask(task)) continue
        // A Host ownership probe can suspend briefly. Never dispatch or roll
        // a browser-owned cursor after this board was unloaded in flight.
        if (this.disposed) return
        // The Host check and the run can each span an edit, a disable, or a
        // ledger reload. Compare rule values because a reload clones tasks.
        const scheduleIsCurrent = () => {
          const current = this.deps.tasks().find(candidate => candidate.id === task.id)
          const rule = current?.schedule
          return current?.personalRoutineOwner === undefined && rule?.enabled === true
            && rule.cron === schedule.cron && rule.timezone === schedule.timezone
            && rule.misfirePolicy === schedule.misfirePolicy && rule.nextRunAt === schedule.nextRunAt
            && rule.lastTriggeredAt === schedule.lastTriggeredAt
        }
        if (!scheduleIsCurrent()) continue
        if (schedule.nextRunAt === undefined) {
          // Missing next-run instant (repaired/legacy data): recompute from the
          // cron expression and wait; an unparseable expression is skipped.
          const repaired = nextRunAtMsInTimeZone(schedule.cron, now, schedule.timezone)
          if (repaired === undefined) continue
          this.deps.applySchedule(task.id, repaired, undefined)
          continue
        }
        const due = schedule.nextRunAt
        // A browser may close after dispatch but before the schedule rolls forward.
        // Never invalidate another live tab's authorization during session creation.
        const claim = task.pinnedWorkspace && task.executions.find(run => run.browserScheduledAt === due)
        if (claim && task.status === 'running') continue
        const checkedAt = this.deps.now()
        const { missed, nextRunAt: next } = advanceDueSlot(schedule.cron, due, checkedAt, schedule.timezone)
        if (claim) {
          this.deps.applySchedule(task.id, next, claim.startedAt)
          continue
        }
        // Approved workspace routines skip stale slots even when the next daily
        // or weekly occurrence is still in the future. Allow one tick plus jitter.
        const tooLate = () => task.pinnedWorkspace && schedule.misfirePolicy === 'skip'
          && this.deps.now() - due > (this.deps.tickMs ?? 60_000) + 5_000
        if (tooLate() || (missed && schedule.misfirePolicy !== 'run-once')) {
          this.deps.applySchedule(task.id, next, schedule.lastTriggeredAt)
          continue
        }
        const accepted = await this.deps.runTask(task.id, () => !this.disposed && scheduleIsCurrent())
        if (accepted && scheduleIsCurrent()) this.deps.applySchedule(task.id, next, checkedAt)
      }
    } finally {
      this.ticking = false
    }
  }
}
