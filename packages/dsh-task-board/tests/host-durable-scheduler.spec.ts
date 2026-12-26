import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { collectEvidence } from '../src/core/evidence.ts'
import { createProject, createTaskRunReference, type Project } from '../src/core/runs.ts'
import { createTask, settleExecution, startExecution, withSchedule, withStatus, type TaskRecord } from '../src/core/tasks.ts'
import {
  HostDurableScheduler,
  canHostSchedulerOwnTask,
  isHostSchedulerActive,
  scheduledExecutionKey,
  type HostScheduledRunInput,
  type HostScheduledRunResult,
  type HostScheduledTaskRunner,
} from '../src/host/durable-scheduler.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function at(hour: number, minute: number, second = 0): number {
  return new Date(2026, 0, 1, hour, minute, second).getTime()
}

function scheduledTask(input: {
  id?: string
  cron?: string
  nextRunAt?: number
  status?: TaskRecord['status']
  misfirePolicy?: 'skip' | 'run-once'
  runningPolicy?: 'skip' | 'queue-next'
} = {}): TaskRecord {
  const base = createTask({ title: 'scheduled', description: '', prompt: 'run' }, at(9, 0), input.id ?? 'task-1')
  const status = input.status === undefined ? base : withStatus(base, input.status, at(9, 0))
  return withSchedule(status, {
    enabled: true,
    cron: input.cron ?? '* * * * *',
    nextRunAt: input.nextRunAt ?? at(10, 0),
    lastTriggeredAt: undefined,
    timezone: 'UTC',
    ...(input.misfirePolicy === undefined ? {} : { misfirePolicy: input.misfirePolicy }),
    ...(input.runningPolicy === undefined ? {} : { runningPolicy: input.runningPolicy }),
  }, at(9, 0))
}

/** A running record that was actually admitted by a prior Host cron slot. */
function hostRunningScheduledTask(input: { id?: string; ownerId?: string; runningPolicy?: 'skip' | 'queue-next' } = {}): TaskRecord {
  const task = scheduledTask({ id: input.id, runningPolicy: input.runningPolicy })
  const scheduledAt = at(9, 59)
  const executionKey = scheduledExecutionKey(task.id, scheduledAt)
  const opened = startExecution(task, scheduledAt, executionKey)
  return withSchedule({
    ...opened.task,
    runs: [createTaskRunReference({
      runId: executionKey,
      workspaceId: 'scheduled',
      startedAt: scheduledAt,
      resultStatus: 'running',
    })],
  }, {
    enabled: true,
    cron: '* * * * *',
    nextRunAt: at(10, 0),
    lastTriggeredAt: scheduledAt,
    lastScheduledAt: scheduledAt,
    lastRunId: executionKey,
    lease: {
      ownerId: input.ownerId ?? 'host-skip',
      acquiredAt: scheduledAt,
      renewedAt: scheduledAt,
      expiresAt: at(10, 0),
    },
    providerEvidence: { capabilities: [{ id: 'host-schedule', status: 'available' }] },
    timezone: 'UTC',
    ...(input.runningPolicy === undefined ? {} : { runningPolicy: input.runningPolicy }),
  }, scheduledAt)
}

async function makeStore(tasks: TaskRecord[], now: () => number, projects: Project[] = []): Promise<HostTaskStoreV3> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-scheduler-'))
  roots.push(root)
  const store = new HostTaskStoreV3({ path: join(root, 'tasks-v3.json'), now, randomId: () => 'scheduler' })
  await store.save({ projects, tasks, evidences: [] })
  return store
}

const TEST_HOST_OWNERSHIP = Object.freeze({
  requiresProject: false,
  requiresPrompt: false,
  supportedIsolationModes: ['shared-workspace', 'git-worktree'] as const,
})

function runner(
  calls: HostScheduledRunInput[],
  canOwnTask: HostScheduledTaskRunner['canOwnTask'] = async () => true,
): HostScheduledTaskRunner {
  return {
    provider: 'task-board-host',
    evidence: { capabilities: [{ id: 'host-schedule', status: 'available' }], note: 'fake host runner' },
    taskOwnership: TEST_HOST_OWNERSHIP,
    canOwnTask,
    run: async input => {
      calls.push(input)
      return { kind: 'settled', outcome: 'succeeded' }
    },
  }
}

describe('HostDurableScheduler', () => {
  it('dispatches admitted work before passing an idle tick to the local review', async () => {
    const now = () => at(10, 0, 30)
    const store = await makeStore([scheduledTask()], now)
    const calls: HostScheduledRunInput[] = []
    const idleResults: boolean[] = []
    let canReview = false
    const scheduler = new HostDurableScheduler({
      store, ownerId: 'recap-host', now,
      runner: { ...runner(calls), canReviewLocally: () => canReview },
      reviewWhenIdle: async allowed => { idleResults.push(await allowed()) },
    })
    try {
      await scheduler.tick()
      await scheduler.drain()
      expect(calls).toHaveLength(1)
      expect(idleResults).toEqual([])
      await scheduler.tick()
      canReview = true
      await scheduler.tick()
      expect(calls).toHaveLength(1)
      expect(idleResults).toEqual([false, true])
    } finally {
      await scheduler.dispose()
      await store.close()
    }
  })

  it('rejects an idle admission that finishes after the Host scheduler is disposed', async () => {
    const now = () => at(10, 0, 30)
    const store = await makeStore([], now)
    let begin!: () => void
    let complete!: (allowed: boolean) => void
    const started = new Promise<void>(resolve => { begin = resolve })
    const capacity = new Promise<boolean>(resolve => { complete = resolve })
    const results: boolean[] = []
    const scheduler = new HostDurableScheduler({
      store, ownerId: 'recap-disposal-host', now,
      runner: { ...runner([]), canReviewLocally: () => {
        begin()
        return capacity
      } },
      reviewWhenIdle: async allowed => { results.push(await allowed()) },
    })
    const ticking = scheduler.tick()
    try {
      await started
      const shutdown = scheduler.dispose()
      complete(true)
      await Promise.all([ticking, shutdown])
      expect(results).toEqual([false])
    } finally {
      complete(false)
      await ticking
      await scheduler.dispose()
      await store.close()
    }
  })

  it('accepts a complete Project literal in the public ownership check', () => {
    expect(canHostSchedulerOwnTask(
      { requiresProject: true, requiresPrompt: true, supportedIsolationModes: ['shared-workspace'] },
      { prompt: 'Prepare a summary', projectId: 'project', isolationMode: 'inherit' },
      { id: 'project', name: 'Project', workspaceId: 'workspace', defaultIsolation: 'shared-workspace' },
    )).toBe(true)
  })

  it('repairs a leap-day cursor in the durable ledger and dispatches it after reopening', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-leap-day-'))
    roots.push(root)
    let now = Date.UTC(2025, 5, 1)
    const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
    const first = new HostTaskStoreV3(options)
    const calls: HostScheduledRunInput[] = []
    const due = Date.UTC(2028, 1, 28, 10)
    try {
      const task = withSchedule(scheduledTask({ cron: '0 0 29 2 *' }), { nextRunAt: undefined, timezone: 'Pacific/Kiritimati' }, now)
      await first.save({ projects: [], evidences: [], tasks: [task] })
      await new HostDurableScheduler({ store: first, ownerId: 'first', now: options.now, runner: runner(calls) }).tick()
      expect((await first.load()).tasks[0]?.schedule?.nextRunAt).toBe(due)
      expect(calls).toHaveLength(0)
    } finally { await first.close() }

    now = due
    const reopened = new HostTaskStoreV3(options)
    try {
      const scheduler = new HostDurableScheduler({ store: reopened, ownerId: 'second', now: options.now, runner: runner(calls) })
      await scheduler.tick()
      await scheduler.drain()
      expect(calls.map(call => call.scheduledAt)).toEqual([due])
      expect((await reopened.load()).tasks[0]?.schedule?.nextRunAt).toBe(Date.UTC(2032, 1, 28, 10))
    } finally { await reopened.close() }
  })

  it('atomically advances the cron cursor and persists its deterministic TaskRun before invoking the runner', async () => {
    let now = at(10, 0, 30)
    const store = await makeStore([scheduledTask()], () => now)
    const calls: HostScheduledRunInput[] = []
    let persistedBeforeRunner: TaskRecord | undefined
    const scheduler = new HostDurableScheduler({
      store,
      ownerId: 'host-a',
      now: () => now,
      runner: {
        ...runner(calls),
        run: async input => {
          persistedBeforeRunner = (await store.load()).tasks[0]
          calls.push(input)
          return { kind: 'settled', outcome: 'succeeded' }
        },
      },
    })

    await scheduler.tick()
    await scheduler.drain()

    const key = scheduledExecutionKey('task-1', at(10, 0))
    expect(calls.map(call => call.executionKey)).toEqual([key])
    expect(persistedBeforeRunner?.schedule?.nextRunAt).toBe(at(10, 1))
    expect(persistedBeforeRunner?.schedule?.lastScheduledAt).toBe(at(10, 0))
    expect(persistedBeforeRunner?.runs?.map(run => run.runId)).toContain(key)
    expect((await store.load()).tasks[0]?.runs?.find(run => run.runId === key)?.resultStatus).toBe('awaiting-review')

    await scheduler.tick()
    await scheduler.drain()
    expect(calls).toHaveLength(1)
  })

  it('claims only runner-eligible tasks and leaves no-project, worktree, blank, and live-preflight failures for the browser', async () => {
    const now = at(10, 0, 10)
    const shared = createProject({ id: 'project-shared', name: 'shared', workspaceId: 'workspace-shared' })
    const worktree = createProject({ id: 'project-worktree', name: 'worktree', workspaceId: 'workspace-worktree', defaultIsolation: 'git-worktree' })
    const unavailable = createProject({ id: 'project-unavailable', name: 'unavailable', workspaceId: 'workspace-unavailable' })
    const tasks: TaskRecord[] = [
      scheduledTask({ id: 'no-project' }),
      { ...scheduledTask({ id: 'explicit-worktree' }), projectId: worktree.id, isolationMode: 'git-worktree' },
      { ...scheduledTask({ id: 'inherited-worktree' }), projectId: worktree.id, isolationMode: 'inherit' },
      { ...scheduledTask({ id: 'blank-prompt' }), projectId: shared.id, prompt: '   ' },
      { ...scheduledTask({ id: 'unavailable-workspace' }), projectId: unavailable.id, isolationMode: 'shared-workspace' },
      { ...scheduledTask({ id: 'shared-host-task' }), projectId: shared.id, isolationMode: 'shared-workspace' },
    ]
    const store = await makeStore(tasks, () => now, [shared, worktree, unavailable])
    const calls: HostScheduledRunInput[] = []
    const scheduler = new HostDurableScheduler({
      store,
      ownerId: 'desktop-host',
      now: () => now,
      runner: {
        ...runner(calls),
        taskOwnership: {
          requiresProject: true,
          requiresPrompt: true,
          supportedIsolationModes: ['shared-workspace'],
        },
        canOwnTask: async ({ project }) => project?.workspaceId !== 'workspace-unavailable',
      },
    })

    await scheduler.tick()
    await scheduler.drain()

    expect(scheduler.status()).toMatchObject({
      available: true,
      mode: 'host',
      ownedTaskIds: ['shared-host-task'],
    })
    expect(calls.map(call => call.task.id)).toEqual(['shared-host-task'])
    const persisted = await store.load()
    for (const id of ['no-project', 'explicit-worktree', 'inherited-worktree', 'blank-prompt', 'unavailable-workspace']) {
      const task = persisted.tasks.find(candidate => candidate.id === id)!
      expect(task.executions).toEqual([])
      expect(task.runs).toBeUndefined()
      expect(task.schedule?.lease).toBeUndefined()
      expect(task.schedule?.lastFailure).toBeUndefined()
      expect(task.schedule?.nextRunAt).toBe(at(10, 0))
    }
  })

  it('does not write a Host lease or cursor over a browser execution that won the admission race', async () => {
    const now = at(10, 0, 10)
    const scheduled = scheduledTask({ id: 'browser-won' })
    const opened = startExecution(scheduled, now, 'browser-run')
    const browserRunning: TaskRecord = {
      ...opened.task,
      runs: [createTaskRunReference({
        runId: 'browser-run',
        workspaceId: 'shared',
        startedAt: now,
        resultStatus: 'running',
      })],
    }
    const store = await makeStore([browserRunning], () => now)
    const calls: HostScheduledRunInput[] = []
    const scheduler = new HostDurableScheduler({ store, ownerId: 'host-after-browser', now: () => now, runner: runner(calls) })
    const before = await store.load()

    await scheduler.tick()
    await scheduler.drain()

    const after = await store.load()
    expect(calls).toHaveLength(0)
    expect(after.revision).toBe(before.revision)
    expect(after.tasks).toEqual(before.tasks)
    expect(scheduler.status().ownedTaskIds).toEqual([])

    // The browser's settlement still uses the same revision, so its normal
    // optimistic write succeeds instead of being stranded behind Host churn.
    const settled = {
      ...after,
      tasks: after.tasks.map(task => task.id === browserRunning.id
        ? settleExecution(task, 'browser-run', 'succeeded', now + 1, undefined)
        : task),
    }
    const saved = await store.save(settled)
    expect(saved.tasks[0]).toMatchObject({ status: 'done', executions: [{ id: 'browser-run', result: 'succeeded' }] })
  })

  it('advances a settled browser slot without dispatching it again after Host ownership returns', async () => {
    const due = at(10, 0)
    let now = due + 5_000
    const project = createProject({ id: 'project', name: 'shared', workspaceId: 'ws' })
    const task = { ...scheduledTask(), projectId: project.id }
    const browser = startExecution(task, due + 500, 'browser-run')
    browser.execution.browserScheduledAt = due
    browser.execution.sessionId = 'browser-session'
    const finished = settleExecution(browser.task, browser.execution.id, 'succeeded', due + 1_000, undefined)
    const store = await makeStore([finished], () => now, [project])
    const calls: HostScheduledRunInput[] = []
    const scheduler = new HostDurableScheduler({ store, ownerId: 'takeover', now: () => now, runner: runner(calls) })
    try {
      expect((await store.load()).tasks[0].schedule).toMatchObject({ enabled: true, nextRunAt: due })
      await scheduler.tick()
      await scheduler.drain()
      expect(calls).toHaveLength(0)
      expect((await store.load()).tasks[0]).toMatchObject({
        schedule: { nextRunAt: due + 60_000, lastTriggeredAt: due + 500 },
        executions: [{ id: 'browser-run', result: 'succeeded', browserScheduledAt: due }],
      })
      now += 60_000
      await scheduler.tick()
      await scheduler.drain()
      expect(calls.map(input => input.scheduledAt)).toEqual([due + 60_000])
    } finally { await scheduler.dispose(); await store.close() }
  })

  it('retains the deterministic execution key when a provider reports an internal run id', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const scheduler = new HostDurableScheduler({
      store,
      ownerId: 'host-key',
      now: () => now,
      runner: {
        ...runner([]),
        run: async () => ({
          kind: 'settled',
          outcome: 'succeeded',
          sessionId: 'session-provider',
          run: createTaskRunReference({
            runId: 'provider-internal-id',
            workspaceId: 'provider-workspace',
            startedAt: now,
            resultStatus: 'awaiting-review',
            runtimeProviderEvidence: { note: 'provider completed the run' },
          }),
        }),
      },
    })

    await scheduler.tick()
    await scheduler.drain()

    const key = scheduledExecutionKey('task-1', at(10, 0))
    const task = (await store.load()).tasks[0]!
    expect(task.runs?.map(run => run.runId)).toEqual([key])
    expect(task.runs?.[0]).toMatchObject({ runId: key, sessionId: 'session-provider', workspaceId: 'provider-workspace' })
    expect(task.executions[0]).toMatchObject({ runId: key, sessionId: 'session-provider', result: 'succeeded' })
  })

  it('persists all eligible lease changes in one ledger revision per tick', async () => {
    const now = at(9, 1)
    const first = scheduledTask({ nextRunAt: at(11, 0) })
    const second = scheduledTask({ id: 'second-task', nextRunAt: at(11, 0) })
    const store = await makeStore([first, second], () => now)
    const before = await store.load()
    const scheduler = new HostDurableScheduler({ store, ownerId: 'host', now: () => now, runner: runner([]) })

    await scheduler.tick()

    const after = await store.load()
    expect(after.revision).toBe(before.revision + 1)
    expect(after.tasks.every(task => task.schedule?.lease !== undefined)).toBe(true)
    expect(after.tasks.map(task => task.updatedAt)).toEqual(before.tasks.map(task => task.updatedAt))
  })

  it('rechecks eligibility after a concurrent ledger edit before claiming the task', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const calls: HostScheduledRunInput[] = []
    let changed = false
    const scheduler = new HostDurableScheduler({
      store, ownerId: 'host', now: () => now,
      runner: runner(calls, async ({ task }) => {
        if (!changed) {
          changed = true
          await store.mutate(document => {
            document.tasks[0] = withSchedule(task, { nextRunAt: at(10, 1) }, now)
            return { result: undefined }
          })
        }
        return true
      }),
    })
    await scheduler.tick()
    expect(calls).toHaveLength(0)
    expect((await store.load()).tasks[0]?.schedule?.nextRunAt).toBe(at(10, 1))
    now = at(10, 1, 10)
    await scheduler.tick()
    await scheduler.drain()
    expect(calls).toHaveLength(1)
  })

  it('allows live eligibility to read the ledger without blocking its own lease write', async () => {
    const now = at(9, 0)
    const store = await makeStore([scheduledTask({ nextRunAt: at(11, 0) })], () => now)
    const scheduler = new HostDurableScheduler({
      store, ownerId: 'host', now: () => now,
      runner: runner([], async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          return await Promise.race([
            store.load().then(() => true),
            new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 500) }),
          ])
        } finally { clearTimeout(timer) }
      }),
    })
    await scheduler.tick()
    expect((await store.load()).tasks[0]?.schedule?.lease?.ownerId).toBe('host')
  })

  it('renews its own lease, rejects a live competing owner, and permits takeover after expiry', async () => {
    let now = at(9, 0)
    const store = await makeStore([scheduledTask({ nextRunAt: at(11, 0) })], () => now)
    const firstCalls: HostScheduledRunInput[] = []
    const secondCalls: HostScheduledRunInput[] = []
    const first = new HostDurableScheduler({ store, ownerId: 'host-a', now: () => now, tickMs: 1, leaseMs: 1_000, runner: runner(firstCalls) })
    const second = new HostDurableScheduler({ store, ownerId: 'host-b', now: () => now, tickMs: 1, leaseMs: 1_000, runner: runner(secondCalls) })

    await first.tick()
    expect((await store.load()).tasks[0]?.schedule?.lease).toMatchObject({ ownerId: 'host-a', acquiredAt: now, expiresAt: now + 1_000 })
    now += 500
    await first.tick()
    const renewed = (await store.load()).tasks[0]
    expect(renewed?.schedule?.lease?.expiresAt).toBe(now + 1_000)
    expect(renewed?.updatedAt).toBe(at(9, 0))
    now += 501
    await second.tick()
    expect((await store.load()).tasks[0]?.schedule?.lease?.ownerId).toBe('host-a')
    now += 500
    await second.tick()
    const takenOver = (await store.load()).tasks[0]
    expect(takenOver?.schedule?.lease?.ownerId).toBe('host-b')
    expect(takenOver?.updatedAt).toBe(at(9, 0))
    expect(firstCalls).toHaveLength(0)
    expect(secondCalls).toHaveLength(0)
  })

  it('skips a sleep gap by default but explicitly coalesces one run for run-once', async () => {
    const now = at(10, 5, 10)
    const skipStore = await makeStore([scheduledTask()], () => now)
    const skipCalls: HostScheduledRunInput[] = []
    const skip = new HostDurableScheduler({ store: skipStore, ownerId: 'host-skip', now: () => now, runner: runner(skipCalls) })
    await skip.tick()
    await skip.drain()
    expect(skipCalls).toHaveLength(0)
    expect((await skipStore.load()).tasks[0]?.schedule?.nextRunAt).toBe(at(10, 6))

    const onceStore = await makeStore([scheduledTask({ misfirePolicy: 'run-once' })], () => now)
    const onceCalls: HostScheduledRunInput[] = []
    const once = new HostDurableScheduler({ store: onceStore, ownerId: 'host-once', now: () => now, runner: runner(onceCalls) })
    await once.tick()
    await once.drain()
    expect(onceCalls.map(call => call.executionKey)).toEqual([scheduledExecutionKey('task-1', at(10, 0))])
    expect((await onceStore.load()).tasks[0]?.schedule?.nextRunAt).toBe(at(10, 6))
  })

  it('skips a running task or records exactly one queue-next slot for later dispatch', async () => {
    let now = at(10, 0, 10)
    const skipStore = await makeStore([hostRunningScheduledTask()], () => now)
    const skipCalls: HostScheduledRunInput[] = []
    const skip = new HostDurableScheduler({ store: skipStore, ownerId: 'host-skip', now: () => now, runner: runner(skipCalls) })
    await skip.tick()
    expect(skipCalls).toHaveLength(0)
    expect((await skipStore.load()).tasks[0]?.schedule).toMatchObject({ nextRunAt: at(10, 1) })
    expect((await skipStore.load()).tasks[0]?.schedule?.queuedAt).toBeUndefined()

    const queueStore = await makeStore([hostRunningScheduledTask({ ownerId: 'host-queue', runningPolicy: 'queue-next' })], () => now)
    const queueCalls: HostScheduledRunInput[] = []
    const queue = new HostDurableScheduler({ store: queueStore, ownerId: 'host-queue', now: () => now, runner: runner(queueCalls) })
    await queue.tick()
    expect((await queueStore.load()).tasks[0]?.schedule).toMatchObject({ nextRunAt: at(10, 1), queuedAt: at(10, 0) })
    const queuedAt = now
    now = at(10, 0, 40)
    await queue.tick()
    const waiting = (await queueStore.load()).tasks[0]
    expect(waiting?.updatedAt).toBe(queuedAt)
    expect(waiting?.schedule?.lease?.renewedAt).toBe(now)
    now = at(10, 3, 10)
    await queue.tick()
    const advanced = (await queueStore.load()).tasks[0]
    expect(advanced?.schedule).toMatchObject({ nextRunAt: at(10, 4), queuedAt: at(10, 0) })
    expect(advanced?.updatedAt).toBe(now)
    await queueStore.mutate(document => {
      document.tasks = document.tasks.map(task => {
        if (task.id !== 'task-1') return task
        const previousKey = scheduledExecutionKey(task.id, at(9, 59))
        const settled = settleExecution(task, previousKey, 'succeeded', now, undefined)
        return {
          ...settled,
          runs: settled.runs?.map(run => run.runId === previousKey
            ? { ...run, resultStatus: 'awaiting-review', finishedAt: now }
            : run),
        }
      })
      return { result: undefined }
    })
    await queue.tick()
    await queue.drain()
    expect(queueCalls.map(call => call.scheduledAt)).toEqual([at(10, 0)])
  })

  it('records a bounded failure without retrying the same persisted slot', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let calls = 0
    const scheduler = new HostDurableScheduler({
      store,
      ownerId: 'host-fail',
      now: () => now,
      runner: { ...runner([]), run: async () => { calls += 1; throw new Error('provider unavailable') } },
    })
    await scheduler.tick()
    await scheduler.drain()
    await scheduler.tick()
    await scheduler.drain()
    expect(calls).toBe(1)
    expect((await store.load()).tasks[0]?.schedule?.lastFailure).toMatchObject({
      executionKey: scheduledExecutionKey('task-1', at(10, 0)),
      message: 'provider unavailable',
    })
  })

  it('bounds a provider failure before it reaches durable execution and schedule state', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const scheduler = new HostDurableScheduler({
      store,
      ownerId: 'host-bounded-error',
      now: () => now,
      runner: { ...runner([]), run: async () => ({ kind: 'settled', outcome: 'failed', error: `line-one\n${'x'.repeat(700)}` }) },
    })
    await scheduler.tick()
    await scheduler.drain()

    const task = (await store.load()).tasks[0]!
    expect(task.executions[0]?.error).toHaveLength(500)
    expect(task.executions[0]?.error).not.toContain('\n')
    expect(task.schedule?.lastFailure?.message).toHaveLength(500)
  })

  it('takes over an admitted but unstarted slot with the same deterministic key after lease expiry', async () => {
    let now = at(10, 0, 10)
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-scheduler-restart-'))
    roots.push(root)
    const path = join(root, 'tasks-v3.json')
    const store = new HostTaskStoreV3({ path, now: () => now, randomId: () => 'scheduler-restart' })
    await store.save({ projects: [], tasks: [scheduledTask()], evidences: [] })
    const firstCalls: HostScheduledRunInput[] = []
    const first = new HostDurableScheduler({
      store,
      ownerId: 'host-before-crash',
      now: () => now,
      tickMs: 1,
      leaseMs: 1_000,
      runner: {
        ...runner(firstCalls),
        // Simulates a process that reached a provider but died before it could
        // persist the provider's Session id or a terminal result.
        run: async input => {
          firstCalls.push(input)
          return { kind: 'accepted' }
        },
      },
    })
    await first.tick()
    await first.drain()

    const key = scheduledExecutionKey('task-1', at(10, 0))
    // A fresh Host process has no in-memory queue or lease state. Re-open the
    // atomic v3 file before trying the expired-owner takeover.
    const restartedStore = new HostTaskStoreV3({ path, now: () => now, randomId: () => 'scheduler-restarted' })
    const admitted = (await restartedStore.load()).tasks[0]!
    expect(admitted.schedule).toMatchObject({ lastRunId: key, lastScheduledAt: at(10, 0) })
    expect(admitted.executions).toHaveLength(1)
    expect(admitted.executions[0]?.hostDispatchId).toBe(firstCalls[0]?.execution.hostDispatchId)
    expect(admitted.executions[0]?.hostDispatchId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(admitted.runs).toHaveLength(1)
    expect(admitted.executions[0]?.sessionId).toBeUndefined()
    expect(admitted.runs?.[0]?.sessionId).toBeUndefined()

    now += 1_001
    const recoveredCalls: HostScheduledRunInput[] = []
    const recovered = new HostDurableScheduler({
      store: restartedStore,
      ownerId: 'host-after-crash',
      now: () => now,
      tickMs: 1,
      leaseMs: 1_000,
      runner: runner(recoveredCalls),
    })
    await recovered.tick()
    await recovered.drain()

    expect(firstCalls.map(call => call.executionKey)).toEqual([key])
    expect(recoveredCalls.map(call => call.executionKey)).toEqual([key])
    const settled = (await restartedStore.load()).tasks[0]!
    expect(settled.schedule?.lease?.ownerId).toBe('host-after-crash')
    expect(settled.executions).toHaveLength(1)
    expect(settled.runs).toHaveLength(1)
    expect(settled.runs?.[0]).toMatchObject({ runId: key, resultStatus: 'awaiting-review' })
  })

  it('settles the expired Host admission from historical evidence when new dispatch is unavailable', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask(), scheduledTask({ id: 'ordinary-pending' })], () => now)
    const first = new HostDurableScheduler({
      store, now: () => now, ownerId: 'original-host', tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([], ({ task }) => task.id === 'task-1'), run: async () => ({ kind: 'accepted' }) },
    })
    await first.tick()
    await first.drain()
    await first.dispose()
    const before = await store.load()
    const [admitted, waiting] = before.tasks
    const finishedAt = now + 200
    const observeSettled = vi.fn(async ({ run }: HostScheduledRunInput) => ({
      kind: 'settled' as const, outcome: 'succeeded' as const, sessionId: 'recorded-session',
      run: { ...run, finishedAt, resultStatus: 'awaiting-review' as const },
    }))
    const dispatched: HostScheduledRunInput[] = []
    const fallback = { ...runner(dispatched, () => false), observeSettled }
    const replacement = new HostDurableScheduler({
      store, now: () => now, ownerId: 'restarted-host', tickMs: 1, leaseMs: 1_000,
      runner: fallback,
    })

    await replacement.tick()
    expect(observeSettled).not.toHaveBeenCalled()
    now += 1_001
    await replacement.tick()
    await replacement.drain()
    expect(observeSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      executionKey: admitted.schedule?.lastRunId, execution: admitted.executions[0], run: admitted.runs?.[0],
    }))
    expect(dispatched).toEqual([])
    expect(replacement.status()).toMatchObject({ ownedTaskIds: [] })
    const after = await store.load()
    expect(after.tasks[0].executions).toEqual([
      expect.objectContaining({ result: 'succeeded', sessionId: 'recorded-session', finishedAt, endedAt: finishedAt,
        hostDispatchId: admitted.executions[0].hostDispatchId }),
    ])
    expect(after.tasks[0].runs).toEqual([expect.objectContaining({ resultStatus: 'awaiting-review', finishedAt })])
    expect(after.tasks[0].updatedAt).toBe(now)
    expect(after.tasks[0].schedule?.lease).toEqual(admitted.schedule?.lease)
    expect(after.tasks[1]).toEqual(waiting)
    await replacement.tick()
    expect(observeSettled).toHaveBeenCalledOnce()
  })

  it('discards a historical result if another Host takes over while it is being read', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const first = new HostDurableScheduler({
      store, now: () => now, ownerId: 'first-host', tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([]), run: async () => ({ kind: 'accepted' }) },
    })
    await first.tick()
    await first.drain()
    await first.dispose()

    now += 1_001
    let beginReading!: () => void
    let finishReading!: (result: Extract<HostScheduledRunResult, { kind: 'settled' }>) => void
    const started = new Promise<void>(resolve => { beginReading = resolve })
    const received = new Promise<Extract<HostScheduledRunResult, { kind: 'settled' }>>(resolve => { finishReading = resolve })
    const observer = new HostDurableScheduler({
      store, now: () => now, ownerId: 'observer', tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([], () => false), observeSettled: () => { beginReading(); return received } },
    })
    const read = observer.tick()
    await started
    const newHost = new HostDurableScheduler({
      store, now: () => now, ownerId: 'new-host', tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([]), run: async () => ({ kind: 'accepted' }) },
    })
    await newHost.tick()
    await newHost.drain()
    const ownership = await store.load()
    expect(ownership.tasks[0].schedule?.lease?.ownerId).toBe('new-host')
    finishReading({ kind: 'settled', outcome: 'succeeded', sessionId: 'old-dispatch-session' })
    await read
    expect(await store.load()).toEqual(ownership)
  })

  it.each(['while pending', 'after settlement'])('ignores the old Host result %s for a reclaimed slot', async phase => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finishOld!: (result: HostScheduledRunResult) => void
    let finishNew!: (result: HostScheduledRunResult) => void
    const oldResult = new Promise<HostScheduledRunResult>(resolve => { finishOld = resolve })
    const newResult = new Promise<HostScheduledRunResult>(resolve => { finishNew = resolve })
    const seen: HostScheduledRunInput[] = []
    const scheduler = (ownerId: string, result: Promise<HostScheduledRunResult>) => new HostDurableScheduler({
      store, ownerId, now: () => now, tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([]), run: async input => { seen.push(input); return result } },
    })
    const oldHost = scheduler('host-before-expiry', oldResult)
    const newHost = scheduler('host-after-expiry', newResult)
    await oldHost.tick()
    now += 1_001
    await newHost.tick()
    expect(seen).toHaveLength(2)
    expect(seen[0].executionKey).toBe(seen[1].executionKey)
    expect(seen[0].execution.hostDispatchId).not.toBe(seen[1].execution.hostDispatchId)

    if (phase === 'after settlement') {
      finishNew({ kind: 'settled', outcome: 'succeeded', sessionId: 'new-session' })
      await newHost.drain()
    }
    const before = await store.load()
    finishOld({ kind: 'settled', outcome: 'failed', sessionId: 'old-session', error: 'old owner failed' })
    await oldHost.drain()
    expect(await store.load()).toEqual(before)
    if (phase === 'while pending') {
      finishNew({ kind: 'settled', outcome: 'succeeded', sessionId: 'new-session' })
      await newHost.drain()
    }
    const task = (await store.load()).tasks[0]!
    expect(task.executions).toEqual([expect.objectContaining({ result: 'succeeded', sessionId: 'new-session' })])
    expect(task.runs).toEqual([expect.objectContaining({ resultStatus: 'awaiting-review', sessionId: 'new-session' })])
    expect(task.schedule?.lastFailure).toBeUndefined()
  })

  it('keeps an identified session with its provider when only the rule lease passes to another Host', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const host = new HostDurableScheduler({
      store, ownerId: 'first', now: () => now, tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([]), run: async () => result },
    })
    await host.tick()
    await store.mutate(document => {
      const task = document.tasks[0]!
      const references = { workspaceId: 'provider-workspace', sessionId: 'provider-session' }
      document.tasks[0] = { ...task,
        executions: task.executions.map(execution => ({ ...execution, ...references })),
        runs: task.runs?.map(run => ({ ...run, ...references })),
      }
      return { result: undefined }
    })
    const secondCalls: HostScheduledRunInput[] = []
    const second = new HostDurableScheduler({
      store, ownerId: 'second', now: () => now, tickMs: 1, leaseMs: 1_000, runner: runner(secondCalls),
    })
    now += 1_001
    await second.tick()
    expect(secondCalls).toEqual([])
    expect((await store.load()).tasks[0]?.schedule?.lease?.ownerId).toBe('second')
    finish({ kind: 'settled', outcome: 'succeeded' })
    await host.drain()
    const task = (await store.load()).tasks[0]!
    expect(task.executions[0]).toMatchObject({ result: 'succeeded', workspaceId: 'provider-workspace', sessionId: 'provider-session' })
    expect(task.runs?.[0]).toMatchObject({ resultStatus: 'awaiting-review', workspaceId: 'provider-workspace', sessionId: 'provider-session' })
  })

  it('settles an active run without modifying a schedule edited during the run', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const host = new HostDurableScheduler({
      store, ownerId: 'active-host', now: () => now,
      runner: { ...runner([]), run: async () => result },
    })
    await host.tick()
    await store.mutate(document => {
      const current = document.tasks[0]!
      document.tasks[0] = withSchedule(current, {
        cron: '0 13 * * *', nextRunAt: at(13, 0), enabled: false,
        lease: undefined, lastTriggeredAt: undefined, lastRunId: undefined, lastScheduledAt: undefined,
      }, now)
      return { result: undefined }
    })
    const edited = (await store.load()).tasks[0]!.schedule
    finish({ kind: 'settled', outcome: 'failed', error: 'previous schedule failed' })
    await host.drain()
    const task = (await store.load()).tasks[0]!
    expect(task.executions[0]).toMatchObject({ result: 'failed', error: 'previous schedule failed' })
    expect(task.schedule).toEqual(edited)
  })

  it('uses the explicit result workspace and session for both saved records', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const host = new HostDurableScheduler({
      store, ownerId: 'host-result', now: () => now,
      runner: { ...runner([]), run: async input => ({
        kind: 'settled', outcome: 'succeeded', workspaceId: 'actual-workspace', sessionId: 'actual-session',
        run: { ...input.run, runId: 'provider-internal', workspaceId: 'older-workspace', sessionId: 'older-session' },
      }) },
    })
    await host.tick()
    await host.drain()
    const task = (await store.load()).tasks[0]!
    expect(task.executions[0]).toMatchObject({ workspaceId: 'actual-workspace', sessionId: 'actual-session' })
    expect(task.runs?.[0]).toMatchObject({ runId: task.executions[0].id, workspaceId: 'actual-workspace', sessionId: 'actual-session' })
  })

  it.each(['omits', 'replaces'])('keeps Host dispatch ownership when a current client save %s its marker', async edit => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const host = new HostDurableScheduler({
      store, ownerId: 'host-edit', now: () => now,
      runner: { ...runner([]), run: async () => result },
    })
    await host.tick()
    const current = await store.load()
    const execution = current.tasks[0].executions[0]
    const hostDispatchId = execution.hostDispatchId
    current.tasks[0].title = 'Edited by client'
    if (edit === 'omits') delete execution.hostDispatchId
    else execution.hostDispatchId = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
    await store.save(current)
    expect((await store.load()).tasks[0].executions[0].hostDispatchId).toBe(hostDispatchId)
    finish({ kind: 'settled', outcome: 'succeeded' })
    await host.drain()
    expect((await store.load()).tasks[0]).toMatchObject({ title: 'Edited by client', executions: [{ result: 'succeeded' }] })
  })

  it.each(['succeeded', 'failed'] as const)('preserves a %s provider result after a temporary ledger write error', async outcome => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const calls: HostScheduledRunInput[] = []
    const host = new HostDurableScheduler({
      store, ownerId: 'host-retry', now: () => now,
      runner: { ...runner([]), run: async input => { calls.push(input); return result } },
    })
    await host.tick()
    const completedAt = now
    vi.spyOn(store, 'mutate')
      .mockRejectedValueOnce(new Error('temporary ledger write error'))
      .mockRejectedValueOnce(new Error('first retry also could not write'))
    finish({ kind: 'settled', outcome, sessionId: 'provider-session', ...(outcome === 'failed' ? { error: 'actual provider failure' } : {}) })
    await host.drain()
    const pending = (await store.load()).tasks[0]
    expect(pending.status).toBe('running')
    expect(pending.executions[0].result).toBeUndefined()
    expect(pending.schedule?.lastFailure).toBeUndefined()

    now += 2_000
    await host.tick()
    const retryPending = (await store.load()).tasks[0]
    expect(retryPending.executions[0].result).toBeUndefined()
    expect(retryPending.schedule?.lease?.renewedAt).toBe(now)
    now += 2_000
    await host.tick()
    await host.drain()
    const settled = (await store.load()).tasks[0]
    expect(calls).toHaveLength(1)
    expect(settled.executions[0]).toMatchObject({ result: outcome, sessionId: 'provider-session', finishedAt: completedAt })
    expect(settled.runs?.[0]).toMatchObject({ sessionId: 'provider-session', finishedAt: completedAt })
    if (outcome === 'failed') expect(settled.schedule?.lastFailure).toMatchObject({ message: 'actual provider failure', at: completedAt })
    else expect(settled.schedule?.lastFailure).toBeUndefined()
  })

  it('publishes the original receipt after a real SQLite revision conflict and an intervening rule edit', async () => {
    const now = at(10, 0, 10)
    const root = await mkdtemp(join(tmpdir(), 'dsh-scheduled-receipt-retry-'))
    roots.push(root)
    const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
    const store = new HostTaskStoreV3(options)
    const peer = new HostTaskStoreV3(options)
    try {
      await store.save([scheduledTask()])
      let finish!: (result: HostScheduledRunResult) => void
      const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
      let launches = 0
      const host = new HostDurableScheduler({
        store, ownerId: 'host-sqlite', now: () => now,
        runner: { ...runner([]), run: async () => { launches++; return result } },
      })
      await host.tick()
      const mutate = store.mutate.bind(store)
      vi.spyOn(store, 'mutate').mockImplementationOnce(operation => mutate(async document => {
        const outcome = await operation(document)
        await peer.mutate(latest => {
          const task = { ...latest.tasks[0], title: 'Edited on another Host' }
          latest.tasks[0] = withSchedule(task, { enabled: false, lastRunId: undefined, lastScheduledAt: undefined }, now)
          return { result: undefined }
        })
        return outcome
      }))
      const evidence = collectEvidence({
        evidenceId: 'sqlite-provider-evidence', runId: scheduledExecutionKey('task-1', at(10, 0)),
        workspaceId: 'scheduled', sessionId: 'sqlite-provider-session', startedAt: now, finishedAt: now,
        resultStatus: 'awaiting-review',
      })
      finish({ kind: 'settled', outcome: 'succeeded', sessionId: 'sqlite-provider-session', evidence })
      await host.drain()
      const pending = (await peer.load()).tasks[0]
      expect(pending.title).toBe('Edited on another Host')
      expect(pending.executions[0].result).toBeUndefined()
      await host.tick()
      const saved = await peer.load()
      const settled = saved.tasks[0]
      expect(launches).toBe(1)
      expect(settled.title).toBe('Edited on another Host')
      expect(settled.schedule).toEqual(pending.schedule)
      expect(settled.executions[0]).toMatchObject({ result: 'succeeded', sessionId: 'sqlite-provider-session' })
      expect(settled.runs?.[0].evidenceId).toBe(evidence.evidenceId)
      expect(saved.evidences).toEqual([expect.objectContaining({ evidenceId: evidence.evidenceId, runId: evidence.runId })])
    } finally {
      await store.close()
      await peer.close()
    }
  })

  it.each(['already pending', 'returned after stop'])('flushes a stopped scheduler receipt that was %s', async phase => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const host = new HostDurableScheduler({
      store, ownerId: 'host-stopped', now: () => now,
      runner: { ...runner([]), run: async () => result },
    })
    await host.tick()
    vi.spyOn(store, 'mutate').mockRejectedValueOnce(new Error('temporary ledger write error'))
    if (phase === 'returned after stop') await host.dispose()
    finish({ kind: 'settled', outcome: 'succeeded', sessionId: 'session-at-stop' })
    await host.drain()
    if (phase === 'already pending') await host.dispose()
    expect((await store.load()).tasks[0].executions[0]).toMatchObject({ result: 'succeeded', sessionId: 'session-at-stop' })
  })

  it('discards a queued receipt if a new Host settled the same slot during the outage', async () => {
    let now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const oldHost = new HostDurableScheduler({
      store, ownerId: 'old', now: () => now, tickMs: 1, leaseMs: 1_000,
      runner: { ...runner([]), run: async () => result },
    })
    await oldHost.tick()
    vi.spyOn(store, 'mutate').mockRejectedValueOnce(new Error('temporary ledger write error'))
    finish({ kind: 'settled', outcome: 'failed', error: 'superseded outcome' })
    await oldHost.drain()
    now += 1_001
    const calls: HostScheduledRunInput[] = []
    const newHost = new HostDurableScheduler({ store, ownerId: 'new', now: () => now, tickMs: 1, leaseMs: 1_000, runner: runner(calls) })
    await newHost.tick()
    await newHost.drain()
    expect(calls).toHaveLength(1)
    const before = await store.load()
    expect(before.tasks[0].executions[0].result).toBe('succeeded')
    await oldHost.dispose()
    expect(await store.load()).toEqual(before)
  })

  it('waits for an already returned receipt before finishing disposal', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    let finish!: (result: HostScheduledRunResult) => void
    const result = new Promise<HostScheduledRunResult>(resolve => { finish = resolve })
    const host = new HostDurableScheduler({
      store, ownerId: 'host-closing-store', now: () => now,
      runner: { ...runner([]), run: async () => result },
    })
    await host.tick()
    let writeStarted!: () => void
    const writing = new Promise<void>(resolve => { writeStarted = resolve })
    let allowFailure!: () => void
    const failure = new Promise<void>(resolve => { allowFailure = resolve })
    vi.spyOn(store, 'mutate').mockImplementationOnce(async () => {
      writeStarted()
      await failure
      throw new Error('temporary ledger write error')
    })
    finish({ kind: 'settled', outcome: 'succeeded' })
    await writing
    let disposed = false
    const stopping = host.dispose().then(() => { disposed = true })
    await Promise.resolve()
    const closedEarly = disposed
    allowFailure()
    await stopping
    await host.drain()
    expect(closedEarly).toBe(false)
    expect((await store.load()).tasks[0].executions[0].result).toBe('succeeded')
  })

  it('completes an already admitted dispatch if the scheduler stops during the commit', async () => {
    const now = at(10, 0, 10)
    const store = await makeStore([scheduledTask()], () => now)
    const calls: HostScheduledRunInput[] = []
    const host = new HostDurableScheduler({ store, ownerId: 'stopping-host', now: () => now, runner: runner(calls) })
    const unsubscribe = store.subscribe(document => {
      if (document.tasks[0].executions.length > 0) void host.dispose()
    })
    try {
      await host.tick()
      await host.drain()
      expect(calls).toHaveLength(1)
      expect((await store.load()).tasks[0].executions[0].result).toBe('succeeded')
    } finally { unsubscribe() }
  })

  it('uses fake timers and exposes explicit Host/client ownership status', async () => {
    let armed: (() => void) | undefined
    const timers = {
      setInterval: (callback: () => void) => { armed = callback; return 'timer' },
      clearInterval: (handle: unknown) => { expect(handle).toBe('timer'); armed = undefined },
    }
    const store = await makeStore([], () => at(9, 0))
    const active = new HostDurableScheduler({ store, ownerId: 'host-a', timers, runner: runner([]) })
    const fallback = new HostDurableScheduler({ store, ownerId: 'host-b' })
    await active.tick()
    expect(isHostSchedulerActive(active.status())).toBe(true)
    expect(isHostSchedulerActive(fallback.status())).toBe(false)
    active.start()
    expect(armed).toBeDefined()
    active.dispose()
    expect(armed).toBeUndefined()
  })
})
