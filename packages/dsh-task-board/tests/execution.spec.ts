/**
 * Execution-service tests: real dsh session driving — session creation,
 * prompt delivery, rename, and settlement from the watched snapshot.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BoardController } from '../src/core/controller.ts'
import { notifyDesktopExecutionSettled } from '../src/client/desktop-notifications.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import { describe, expect, it, vi } from 'vitest'
import { ExecutionService, type ExecutionEnvironment, type ExecutionEvent, type ExecutionHistoryEvent, type SessionDriver } from '../src/core/execution.ts'
import { createTask, settleExecution, startExecution, withSchedule } from '../src/core/tasks.ts'
import { SchedulerService } from '../src/core/scheduler.ts'

const NOW = 1_700_000_000_000

class FakeEventSource {
  private entries: Array<{ event: ExecutionHistoryEvent }> = []
  private listeners = new Set<() => void>()
  get listenerCount(): number { return this.listeners.size }

  getSnapshot(): { entries: readonly { event: ExecutionHistoryEvent }[] } {
    return { entries: this.entries }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  setTurnEnds(count: number, reason?: string): void {
    this.replace(Array.from({ length: count }, () => ({ event: { type: 'turn/end', data: { reason: { kind: reason } } } })))
  }

  replace(entries: Array<{ event: ExecutionHistoryEvent }>): void {
    this.entries = entries
    for (const fn of [...this.listeners]) fn()
  }
}

/** Controllable SessionDriver fake. */
class FakeDriver implements SessionDriver {
  readonly eventSource = new FakeEventSource()
  renameCalls: string[] = []
  promptCalls: unknown[] = []
  promptResult: { ok: true } | { ok: false; error: unknown } = { ok: true }
  private snapshot: { running: boolean; lastAgentError: string | null; turnEnds: ReadonlyMap<number, number> } = {
    running: false,
    lastAgentError: null,
    turnEnds: new Map(),
  }
  private listeners = new Set<() => void>()
  get listenerCount(): number { return this.listeners.size }

  async rename(title: string): Promise<unknown> {
    this.renameCalls.push(title)
    return { ok: true, value: { title, seq: 1 } }
  }

  async prompt(content: unknown[], _mode: 'queue'): Promise<{ ok: true } | { ok: false; error: unknown }> {
    this.promptCalls.push(content)
    return this.promptResult
  }

  getSnapshot(): { running: boolean; lastAgentError: string | null; turnEnds: ReadonlyMap<number, number> } {
    return this.snapshot
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  setSnapshot(snapshot: { running: boolean; lastAgentError?: string | null; turns?: number; reason?: string }): void {
    const turns = new Map<number, number>()
    for (let i = 1; i <= (snapshot.turns ?? 0); i += 1) turns.set(i, i * 10)
    this.snapshot = { running: snapshot.running, lastAgentError: snapshot.lastAgentError ?? null, turnEnds: turns }
    this.eventSource.setTurnEnds(snapshot.turns ?? 0, snapshot.reason)
    for (const fn of [...this.listeners]) fn()
  }
}

/** Fake env: workspace list, session creation, and one driver per session id. */
function makeEnv(overrides: {
  recentWorkspaceId?: string | undefined
  items?: Array<{ workspaceId: string }>
  promptResult?: { ok: true } | { ok: false; error: unknown }
} = {}) {
  const drivers = new Map<string, FakeDriver>()
  const summaries = new Map<string, { running: boolean; updatedAt?: number }>()
  const connectCalls: string[] = []
  const env: ExecutionEnvironment = {
    sessions: {
      list: {
        getSnapshot: () => ({ phase: 'ready', byId: Object.fromEntries(summaries) }),
        subscribe: () => () => {},
      },
      binding: (id: string) => {
        const driver = drivers.get(id)
        return driver === undefined ? undefined : { session: driver, eventSource: driver.eventSource }
      },
    },
    workspaces: {
      list: {
        getSnapshot: () => ({
          items: overrides.items ?? [{ workspaceId: 'ws-1' }],
          recentWorkspaceId: overrides.recentWorkspaceId,
        }),
      },
      connectWorkspace: async (id: string) => {
        connectCalls.push(id)
        const driver = new FakeDriver()
        if (overrides.promptResult !== undefined) driver.promptResult = overrides.promptResult
        drivers.set('s-1', driver)
        summaries.set('s-1', { running: false })
        return 's-1'
      },
    },
  }
  return { env, drivers, summaries, connectCalls }
}

function sampleTask() {
  return createTask({ title: '写个脚本', description: '', prompt: '写一个 bash 脚本，打印 hello' }, NOW, 'task-1')
}

describe('ExecutionService.run', () => {
  it.each([undefined, 'ws-1'])('does not replay a browser prompt after losing the cursor write (pinned=%s)', async pinnedWorkspace => {
    const due = Math.floor(NOW / 60_000) * 60_000
    let now = due + 500
    let saved = [withSchedule({ ...sampleTask(), pinnedWorkspace }, { enabled: true, cron: '* * * * *', nextRunAt: due }, due)]
    const { env, drivers, summaries } = makeEnv()
    env.sessions.create = async () => {
      const id = 'session-' + (drivers.size + 1)
      drivers.set(id, new FakeDriver())
      summaries.set(id, { running: false })
      return id
    }
    const page = () => new BoardController({
      store: { clear: () => {}, load: () => structuredClone(saved), save: tasks => { saved = structuredClone([...tasks]) } },
      sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
      exec: new ExecutionService(env), now: () => now,
    })
    const first = page()
    await first.start()
    try {
      // The browser has submitted the prompt but its scheduler did not get
      // to persist applyScheduleNextRun before the page closed.
      expect(await first.runTask(saved[0].id, () => true)).toBe(true)
      drivers.get('session-1')!.setSnapshot({ running: false, turns: 1, reason: 'completed' })
      await first.waitForPersistence()
      expect(saved[0]).toMatchObject({ status: 'done', schedule: { nextRunAt: due } })
    } finally { first.dispose() }
    const restored = page()
    await restored.start()
    const scheduler = new SchedulerService({
      tasks: () => restored.getSnapshot().tasks, now: () => now,
      runTask: (id, canStart) => restored.runTask(id, canStart),
      applySchedule: (...args) => restored.applyScheduleNextRun(...args),
    })
    try {
      await scheduler.tick()
      await restored.waitForPersistence()
      expect([...drivers.values()].flatMap(driver => driver.promptCalls)).toHaveLength(1)
      expect(saved[0].schedule).toMatchObject({ nextRunAt: due + 60_000, lastTriggeredAt: due + 500 })
      now += 60_000
      await scheduler.tick()
      expect([...drivers.values()].flatMap(driver => driver.promptCalls)).toHaveLength(2)
      drivers.get('session-2')!.setSnapshot({ running: false, turns: 1, reason: 'completed' })
    } finally { scheduler.dispose(); restored.dispose() }
  })

  it('uses the original workspace for a handoff and refuses to substitute the active one', async () => {
    const task = { ...sampleTask(), pinnedWorkspace: 'original' }
    for (const present of [true, false]) {
      const items = [{ workspaceId: 'current' }, ...(present ? [{ workspaceId: 'original' }] : [])]
      const { env, connectCalls, drivers } = makeEnv({ items, recentWorkspaceId: 'current' })
      const service = new ExecutionService(env)
      const events: ExecutionEvent[] = []
      await service.run(task, startExecution(task, NOW, 'e1').execution, event => { events.push(event) })
      expect(connectCalls).toEqual(present ? ['original'] : [])
      if (!present) expect(events).toMatchObject([{ kind: 'settled', outcome: 'failed' }])
      drivers.get('s-1')?.setSnapshot({ running: false, turns: 1 })
    }
  })

  it('gives concurrent tasks independent sessions instead of sharing a workspace blank', async () => {
    const { env, drivers, connectCalls } = makeEnv()
    let nextId = 0
    env.sessions.create = vi.fn(async () => {
      const id = `execution-${++nextId}`
      drivers.set(id, new FakeDriver())
      return id
    })
    const first = startExecution(sampleTask(), NOW, 'first')
    const second = startExecution({ ...sampleTask(), id: 'task-2' }, NOW, 'second')
    const service = new ExecutionService(env)
    const onFirst = vi.fn()
    const onSecond = vi.fn()
    await Promise.all([service.run(first.task, first.execution, onFirst), service.run(second.task, second.execution, onSecond)])
    expect(connectCalls).toEqual([])
    expect(onFirst).toHaveBeenCalledWith(expect.objectContaining({ kind: 'started', sessionId: 'execution-1' }))
    expect(onSecond).toHaveBeenCalledWith(expect.objectContaining({ kind: 'started', sessionId: 'execution-2' }))
    drivers.get('execution-1')!.setSnapshot({ running: false, turns: 1, reason: 'blocked' })
    expect(onFirst).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'failed' }))
    expect(onSecond).toHaveBeenCalledOnce()
    drivers.get('execution-2')!.setSnapshot({ running: false, turns: 1, reason: 'completed' })
    expect(onSecond).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'succeeded' }))
  })

  it('waits for the session and turn boundary to be saved before sending the prompt', async () => {
    const { env, drivers } = makeEnv()
    const { task, execution } = startExecution(sampleTask(), NOW, 'exec-1')
    let finishAdmission!: (saved: boolean) => void
    const admission = new Promise<boolean>(resolve => { finishAdmission = resolve })
    let reportStarted!: () => void
    const started = new Promise<void>(resolve => { reportStarted = resolve })
    const emitted: unknown[] = []
    const running = new ExecutionService(env).run(task, execution, event => {
      emitted.push(event)
      if (event.kind === 'started') {
        reportStarted()
        return admission
      }
    })
    await started
    expect(drivers.get('s-1')!.promptCalls).toEqual([])
    finishAdmission(false)
    await running
    expect(drivers.get('s-1')!.promptCalls).toEqual([])
    expect(emitted).toMatchObject([{ kind: 'started', turnBoundary: { count: 0 } }, { kind: 'settled', outcome: 'failed' }])
  })

  it('binds the exact title fallback before waiting for admission', async () => {
    const { env, drivers } = makeEnv()
    const title = '  标题 \t'
    const { task, execution } = startExecution({ ...sampleTask(), title, prompt: ' \t\n' }, NOW, 'exec-title')
    const observe = vi.fn((event: ExecutionEvent) => {
      if (event.kind === 'started') task.title = 'Changed during admission'
      return true
    })

    await new ExecutionService(env).run(task, execution, observe)

    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: 'started', workspaceId: 'ws-1', promptDigest: '997f969f33e96c8ea9a240d9ddfbc634dbf82e0f92d15f4c90f662f410d5a19d',
    }))
    expect(drivers.get('s-1')!.promptCalls).toEqual([[{ type: 'text', text: title }]])
  })

  it.each([
    ['unavailable', undefined],
    ['rejects', { subtle: { digest: async () => { throw new Error('unsupported') } } }],
  ])('still dispatches an execution when Web Crypto %s', async (_condition, crypto) => {
    const { env, drivers } = makeEnv()
    const { task, execution } = startExecution(sampleTask(), NOW, 'exec-without-crypto')
    const observe = vi.fn()
    vi.stubGlobal('crypto', crypto)
    try {
      await new ExecutionService(env).run(task, execution, observe)
      const driver = drivers.get('s-1')!
      expect(driver.promptCalls).toEqual([[{ type: 'text', text: task.prompt }]])
      expect(observe.mock.calls[0]?.[0]).not.toHaveProperty('promptDigest')
      driver.setSnapshot({ running: false, turns: 1, reason: 'completed' })
      expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'settled', outcome: 'succeeded' }))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['deleted', 'settled elsewhere', 'moved'])('does not send a prompt after its task is %s while the session opens', async change => {
    const { env, drivers } = makeEnv()
    const release = vi.fn()
    let openSession!: () => void
    const ready = new Promise<void>(resolve => { openSession = resolve })
    let markAcquired!: () => void
    const acquired = new Promise<void>(resolve => { markAcquired = resolve })
    env.sessions.acquire = id => {
      markAcquired()
      return { binding: env.sessions.binding(id)!, ready, release }
    }
    const task = sampleTask()
    let savedTasks = [task]
    let onStoreChange = () => {}
    const notify = vi.fn()
    const board = new BoardController({
      store: { clear: () => { savedTasks = [] }, load: () => savedTasks, save: tasks => { savedTasks = [...tasks] },
        subscribeExternal: listener => { onStoreChange = listener; return () => {} } },
      sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
      exec: new ExecutionService(env),
      onExecutionSettled: notify,
    })
    try {
      await board.start()
      const running = board.runTask(task.id)
      await acquired
      if (change === 'deleted') {
        board.deleteTask(task.id)
      } else if (change === 'moved') {
        board.moveTask(task.id, 'backlog')
      } else {
        const other = savedTasks[0]
        const settled = settleExecution(other, other.executions[0].id, 'succeeded', NOW, undefined)
        savedTasks = [{ ...settled, runs: settled.runs?.map(run => ({ ...run, resultStatus: 'awaiting-review' })) }]
        onStoreChange()
        expect(board.getSnapshot().tasks[0].status).toBe('done')
      }
      openSession()
      await running
      expect(drivers.get('s-1')!.promptCalls).toEqual([])
      if (change === 'deleted') expect(savedTasks).toEqual([])
      if (change === 'settled elsewhere') expect(savedTasks[0]).toMatchObject({ status: 'done', executions: [{ result: 'succeeded' }], runs: [{ resultStatus: 'awaiting-review' }] })
      expect(release).toHaveBeenCalledOnce()
      if (change === 'moved') {
        expect(savedTasks[0]).toMatchObject({ status: 'backlog', executions: [{ result: 'cancelled' }], runs: [{ resultStatus: 'cancelled' }] })
        expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'cancelled' }))
      } else expect(notify).not.toHaveBeenCalled()
    } finally { board.dispose() }
  })

  it.each(['accepted', 'waiting for receipt'])('detaches only the disposed board from a shared live session (%s)', async phase => {
    const { env, drivers } = makeEnv()
    const release = vi.fn()
    const mainView = vi.fn()
    const oldNotice = vi.fn()
    const reopenedNotice = vi.fn()
    let submitted!: () => void
    let acknowledge!: () => void
    const sent = new Promise<void>(resolve => { submitted = resolve })
    const receipt = new Promise<void>(resolve => { acknowledge = resolve })
    const prompt = vi.fn<SessionDriver['prompt']>(async () => {
      submitted()
      if (phase === 'waiting for receipt') await receipt
      return { ok: true }
    })
    env.sessions.acquire = id => {
      const driver = drivers.get(id)!
      driver.prompt = prompt
      driver.subscribe(mainView)
      driver.eventSource.subscribe(mainView)
      return { binding: env.sessions.binding(id)!, ready: Promise.resolve(), release }
    }
    let saved = [sampleTask()]
    const save = vi.fn((tasks: readonly typeof saved[number][]) => { saved = structuredClone([...tasks]) })
    const page = (notice: typeof oldNotice) => new BoardController({
      store: { load: () => structuredClone(saved), save, clear: () => {} },
      sessions: { list: { getSnapshot: () => ({ current: 's-1' }), subscribe: () => () => {} }, open() {} },
      exec: new ExecutionService(env), uuid: () => 'issued', onExecutionSettled: notice,
    })
    const board = page(oldNotice)
    await board.start()
    const launch = board.runTask(saved[0].id)
    await sent
    if (phase === 'accepted') await launch
    const driver = drivers.get('s-1')!
    const before = save.mock.calls.length
    board.dispose()
    board.dispose()
    const releasedAtClose = release.mock.calls.length
    acknowledge()
    await launch
    expect(prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: saved[0].prompt }], 'queue', undefined, 'issued')
    expect([driver.listenerCount, driver.eventSource.listenerCount]).toEqual([1, 1])
    expect(releasedAtClose).toBe(1)
    expect(release).toHaveBeenCalledOnce()
    driver.setSnapshot({ running: false, turns: 1, reason: 'completed' })
    expect(mainView).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenCalledTimes(before)
    expect(oldNotice).not.toHaveBeenCalled()
    const reopened = page(reopenedNotice)
    try {
      await reopened.start()
      await vi.waitFor(() => expect(saved[0].status).toBe('done'))
      expect(reopenedNotice).toHaveBeenCalledOnce()
      expect(prompt).toHaveBeenCalledOnce()
    } finally { reopened.dispose() }
  })

  it.each(['opening', 'saving session', 'deleted', 'renamed', 'replaced', 'bound elsewhere', 'failed edit'])(
    'retires only an unsubmitted manual start owned by this board (%s)', async phase => {
      const { env, drivers } = makeEnv()
      let saved = [sampleTask()]
      let enter!: () => void
      let resume!: () => void
      const blocked = new Promise<void>(resolve => { enter = resolve })
      const pending = new Promise<void>(resolve => { resume = resolve })
      let rejectEdit = false
      env.sessions.create = async workspace => {
        if (phase !== 'saving session') { enter(); await pending }
        return env.workspaces.connectWorkspace(workspace)
      }
      const board = new BoardController({
        store: {
          load: () => structuredClone(saved), clear: () => {},
          save: async tasks => {
            if (rejectEdit) throw new Error('edit failed')
            if (phase === 'saving session' && tasks[0]?.executions[0]?.sessionId) { enter(); await pending }
            saved = structuredClone([...tasks])
          },
        },
        sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
        exec: new ExecutionService(env), uuid: () => 'mine',
      })
      await board.start()
      const launch = board.runTask(saved[0].id)
      await blocked
      if (phase === 'deleted') saved = []
      if (phase === 'renamed') saved = [withSchedule({ ...saved[0], pinnedWorkspace: 'ws-1', title: 'New title' },
        { enabled: true, cron: '* * * * *', nextRunAt: NOW + 60_000 }, NOW)]
      if (phase === 'replaced') saved = [startExecution(sampleTask(), NOW, 'other').task]
      if (phase === 'bound elsewhere') saved[0].executions[0].sessionId = 'another'
      if (phase === 'failed edit') {
        rejectEdit = true
        board.updateTask(saved[0].id, { title: 'Unsaved title' })
        expect(await board.waitForPersistence()).toBe(false)
        rejectEdit = false
      }
      board.dispose()
      resume()
      await launch
      await board.waitForPersistence()
      expect(drivers.get('s-1')!.promptCalls).toEqual([])
      if (phase === 'deleted') expect(saved).toEqual([])
      else if (phase === 'replaced') expect(saved[0]).toMatchObject({ status: 'running', executions: [{ id: 'other' }] })
      else if (phase === 'bound elsewhere') expect(saved[0]).toMatchObject({ status: 'running', executions: [{ id: 'mine', sessionId: 'another' }] })
      else {
        expect(saved[0]).toMatchObject({ status: 'todo', executions: [{ id: 'mine', result: 'cancelled' }] })
        if (phase === 'renamed') expect(saved[0]).toMatchObject({ title: 'New title', schedule: { enabled: true, nextRunAt: NOW + 60_000 } })
        if (phase === 'failed edit') expect(saved[0].title).toBe(sampleTask().title)
      }
    },
  )

  it('releases a pending history read when its board is disposed', async () => {
    const { env, summaries } = makeEnv()
    const { task, execution } = startExecution(sampleTask(), NOW, 'background')
    execution.sessionId = 's-1'
    summaries.set('s-1', { running: false })
    let opened!: () => void
    const ready = new Promise<void>(resolve => { opened = resolve })
    const release = vi.fn()
    env.sessions.acquire = () => ({ binding: { session: new FakeDriver() }, ready, release })
    const save = vi.fn()
    const board = new BoardController({
      store: { load: () => [task], save, clear: () => {} },
      sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
      exec: new ExecutionService(env),
    })
    await board.start()
    board.dispose()
    const releasedAtClose = release.mock.calls.length
    opened()
    await Promise.resolve()
    expect(releasedAtClose).toBe(1)
    expect(release).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })

  it('retains a background Session until the turn settles, then releases it', async () => {
    const { env, drivers } = makeEnv()
    const release = vi.fn()
    const acquire = vi.fn((id: string) => {
      const driver = drivers.get(id)!
      return { binding: { session: driver, eventSource: driver.eventSource }, ready: Promise.resolve(), release }
    })
    env.sessions.acquire = acquire
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    await new ExecutionService(env).run(task, execution, () => {})
    expect(acquire).toHaveBeenCalledWith('s-1')
    expect(release).not.toHaveBeenCalled()
    drivers.get('s-1')?.setSnapshot({ running: false, turns: 1 })
    expect(release).toHaveBeenCalledOnce()
  })

  it('releases an owned Session when its history opening fails', async () => {
    const { env, drivers } = makeEnv()
    const release = vi.fn()
    env.sessions.acquire = (id: string) => {
      const driver = drivers.get(id)!
      return { binding: { session: driver }, ready: Promise.reject(new Error('history failed')), release }
    }
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string }> = []
    await new ExecutionService(env).run(task, execution, event => events.push(event))
    expect(events.at(-1)).toMatchObject({ kind: 'settled', outcome: 'failed' })
    expect(release).toHaveBeenCalledOnce()
  })

  it('creates a session in the recent workspace, sends the task prompt, and settles succeeded on turn completion', async () => {
    const { env, drivers, connectCalls } = makeEnv({ recentWorkspaceId: 'ws-recent' })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: string[] = []
    const promise = service.run(task, execution, event => { events.push(event.kind) })

    await promise
    expect(connectCalls).toEqual(['ws-recent'])
    expect(drivers.get('s-1')?.renameCalls).toEqual(['写个脚本'])
    expect(drivers.get('s-1')?.promptCalls).toEqual([[{ type: 'text', text: '写一个 bash 脚本，打印 hello' }]])
    expect(events).toEqual(['started'])

    // Turn starts…
    drivers.get('s-1')?.setSnapshot({ running: true, turns: 0 })
    // …and completes.
    drivers.get('s-1')?.setSnapshot({ running: false, turns: 1 })
    expect(events).toEqual(['started', 'settled'])
  })

  it('falls back to the task title when the prompt is blank', async () => {
    const { env, drivers } = makeEnv()
    const service = new ExecutionService(env)
    const task = createTask({ title: '只是标题', description: '', prompt: '  ' }, NOW, 'task-2')
    const { execution } = startExecution(task, NOW, 'exec-1')
    const promise = service.run(task, execution, () => {})
    await promise
    expect(drivers.get('s-1')?.promptCalls[0]).toEqual([{ type: 'text', text: '只是标题' }])
  })

  it('settles failed when the agent reports an error', async () => {
    const { env, drivers } = makeEnv()
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string; error?: string }> = []
    const promise = service.run(task, execution, event => { events.push(event) })
    await promise
    drivers.get('s-1')?.setSnapshot({ running: true })
    drivers.get('s-1')?.setSnapshot({ running: false, lastAgentError: '模型调用失败', turns: 1 })
    expect(events.at(-1)).toEqual({
      kind: 'settled', taskId: 'task-1', executionId: 'exec-1', outcome: 'failed', error: '模型调用失败',
    })
  })

  it('settles failed when the prompt is rejected', async () => {
    const { env } = makeEnv({ promptResult: { ok: false, error: { code: 'bad-request', message: 'nope' } } })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string; error?: string }> = []
    await service.run(task, execution, event => { events.push(event) })
    expect(events.at(-1)?.kind).toBe('settled')
    expect(events.at(-1)?.outcome).toBe('failed')
  })

  it('settles a turn that completes while the prompt round-trip is in flight', async () => {
    // A driver whose prompt() advances the turn to completion before it
    // resolves: the watch must catch it without a later subscription change.
    const connected = new FakeDriver()
    const env: ExecutionEnvironment = {
      sessions: {
        list: { getSnapshot: () => ({ phase: 'ready', byId: {} }), subscribe: () => () => {} },
        binding: () => ({ session: connected, eventSource: connected.eventSource }),
      },
      workspaces: {
        list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1' }], recentWorkspaceId: undefined }) },
        connectWorkspace: async () => 's-1',
      },
    }
    connected.prompt = async () => {
      connected.setSnapshot({ running: false, turns: 1 })
      return { ok: true }
    }
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string }> = []
    await service.run(task, execution, event => { events.push(event) })
    expect(events.map(e => e.kind)).toEqual(['started', 'settled'])
    expect(events[1]).toMatchObject({ kind: 'settled', outcome: 'succeeded' })
  })

  it.each(['replaced', 'prepended'])('settles only on a new turn sequence when history is %s', async change => {
    const { env } = makeEnv()
    const events = new FakeEventSource()
    const ending = (seq: number, turn: number, reason: { kind: 'completed' | 'blocked' }): { event: ExecutionHistoryEvent } => ({
      event: { type: 'turn/end', seq, time: NOW, data: { turn, reason } },
    })
    const oldEnd = ending(20, 1, { kind: 'completed' })
    const tail = {
      event: { type: 'turn/start', seq: 21, time: NOW, data: { turn: 2 } },
    }
    events.replace(change === 'replaced' ? [oldEnd, tail] : [tail])
    const bind = env.sessions.binding
    env.sessions.binding = id => {
      const binding = bind(id)
      return binding && { ...binding, eventSource: events }
    }
    const { task, execution } = startExecution(sampleTask(), NOW, 'exec-1')
    const emit = vi.fn()
    await new ExecutionService(env).run(task, execution, emit)
    expect(emit).toHaveBeenCalledOnce()
    if (change === 'prepended') {
      events.replace([oldEnd, tail])
      expect(emit).toHaveBeenCalledOnce()
    }
    const newEnd = ending(22, 2, { kind: 'blocked' })
    events.replace([tail, newEnd])
    expect(emit).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'settled', outcome: 'failed' }))
    events.replace([tail, newEnd, ending(23, 3, { kind: 'completed' })])
    expect(emit).toHaveBeenCalledTimes(2)
  })

  it('settles failed when no workspace is available', async () => {
    const { env } = makeEnv({ items: [], recentWorkspaceId: undefined })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string; error?: string }> = []
    await service.run(task, execution, event => { events.push(event) })
    expect(events.at(-1)).toMatchObject({ kind: 'settled', outcome: 'failed' })
    expect(events.at(-1)?.error).toContain('workspace')
  })

  it('settles failed when the execution session never becomes ready', async () => {
    const env: ExecutionEnvironment = {
      sessions: {
        list: { getSnapshot: () => ({ phase: 'ready', byId: {} }), subscribe: () => () => {} },
        binding: () => undefined,
      },
      workspaces: {
        list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1' }], recentWorkspaceId: undefined }) },
        connectWorkspace: async () => 's-1',
      },
    }
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: Array<{ kind: string; outcome?: string }> = []
    await service.run(task, execution, event => { events.push(event) })
    expect(events.at(-1)).toMatchObject({ kind: 'settled', outcome: 'failed' })
  })

  it('never rejects — thrown wiring failures become settled-failed events', async () => {
    const env: ExecutionEnvironment = {
      sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: {} }), subscribe: () => () => {} }, binding: () => undefined },
      workspaces: {
        list: { getSnapshot: () => ({ items: [], recentWorkspaceId: undefined }) },
        connectWorkspace: async () => { throw new Error('boom') },
      },
    }
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { execution } = startExecution(task, NOW, 'exec-1')
    const events: string[] = []
    await expect(service.run(task, execution, event => { events.push(event.kind) })).resolves.toBeUndefined()
    expect(events).toEqual(['settled'])
  })
})

describe('scheduled execution turn outcomes', () => {
  it('persists the prompt identity and turn boundary before dispatch and across a SQLite reload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-task-turn-boundary-'))
    const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const }
    let ledger = new HostTaskStoreV3(options)
    let board: BoardController | undefined
    try {
      const text = '  生成\r\ncafé \t'
      const task = { ...sampleTask(), prompt: text }
      const promptDigest = '5b98060308235a3096ef28e67409d05b4bc01682d2f5506f45286d483beb08e3'
      await ledger.save([task])
      const { env, drivers } = makeEnv()
      const oldEnd = { type: 'turn/end', seq: 20, time: NOW, data: { reason: { kind: 'completed' } } }
      const newEnd = { type: 'turn/end', seq: 21, time: NOW + 1, data: { reason: { kind: 'blocked' } } }
      let executionAtSessionCreation: unknown
      let executionAtPrompt: unknown
      const prompt = vi.fn<SessionDriver['prompt']>(async () => {
        executionAtPrompt = (await ledger.load()).tasks[0]?.executions.at(-1)
        return { ok: true }
      })
      env.sessions.create = async id => {
        executionAtSessionCreation = (await ledger.load()).tasks[0]?.executions.at(-1)
        const sessionId = await env.workspaces.connectWorkspace(id)
        const driver = drivers.get(sessionId)!
        driver.eventSource.replace([{ event: oldEnd }])
        driver.prompt = prompt
        return sessionId
      }
      board = new BoardController({
        store: { clear: async () => { await ledger.save([]) }, load: async () => (await ledger.load()).tasks,
          save: async tasks => { await ledger.save(tasks) } },
        sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
        exec: new ExecutionService(env),
        uuid: () => 'exec-sqlite',
      })
      await board.start()
      expect(await board.runTask(task.id)).toBe(true)
      expect(executionAtSessionCreation).toMatchObject({ id: 'exec-sqlite' })
      expect(executionAtSessionCreation).not.toHaveProperty('promptDigest')
      expect(executionAtPrompt).toMatchObject({ sessionId: 's-1', workspaceId: 'ws-1', turnBoundary: { seq: 20 }, promptDigest })
      expect(prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text }], 'queue', undefined, 'exec-sqlite')
      board.updateTask(task.id, { prompt: 'Edited after dispatch' })
      expect(await board.waitForPersistence()).toBe(true)
      board.dispose()
      await ledger.close()

      ledger = new HostTaskStoreV3(options)
      const stored = (await ledger.load()).tasks[0]!
      expect(stored.prompt).toBe('Edited after dispatch')
      expect(stored.executions.at(-1)).toMatchObject({ sessionId: 's-1', workspaceId: 'ws-1', turnBoundary: { seq: 20 }, promptDigest })
      const next = makeEnv()
      next.summaries.set('s-1', { running: false })
      const events = [oldEnd]
      const service = new ExecutionService({ ...next.env, history: { loadTail: async () => ({ events }) } })
      expect(await service.reconcile(stored)).toBeUndefined()
      events.push(newEnd)
      expect(await service.reconcile(stored)).toMatchObject({ kind: 'settled', outcome: 'failed' })
    } finally {
      board?.dispose()
      await ledger.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([['aborted', 'cancelled'], ['blocked', 'failed'], ['max-tokens', 'failed']])(
    'uses the explicit %s turn end while watching and after reloading a warm session', async (reason, outcome) => {
      const { env, drivers, summaries } = makeEnv()
      const service = new ExecutionService(env)
      const { execution, task } = startExecution(sampleTask(), NOW, 'slot')
      const events: unknown[] = []
      await service.run(task, execution, event => { events.push(event) })
      drivers.get('s-1')!.setSnapshot({ running: false, turns: 1, reason })
      expect(events.at(-1)).toMatchObject({ kind: 'settled', outcome })
      summaries.set('s-1', { running: false })
      const persisted = { ...task, executions: [{ ...execution, sessionId: 's-1' }] }
      expect(await service.reconcile(persisted)).toMatchObject({ kind: 'settled', outcome })
    })

  it('opens a cold session history on reload, then releases it without sending a prompt', async () => {
    const { env, summaries } = makeEnv()
    summaries.set('s-1', { running: false })
    const driver = new FakeDriver()
    const ready = Promise.resolve().then(() => driver.setSnapshot({ running: false, turns: 1, reason: 'aborted' }))
    const release = vi.fn()
    env.sessions.acquire = () => ({ binding: { session: driver, eventSource: driver.eventSource }, ready, release })
    const { execution, task } = startExecution(sampleTask(), NOW, 'slot')
    const service = new ExecutionService(env)
    expect(await service.reconcile({ ...task, executions: [{ ...execution, sessionId: 's-1' }] }))
      .toMatchObject({ kind: 'settled', outcome: 'cancelled' })
    expect(driver.promptCalls).toEqual([])
    expect(release).toHaveBeenCalledOnce()
  })

  it('only flags a stale browser claim after successfully reading an unchanged idle session', async () => {
    const { env, summaries } = makeEnv()
    const driver = new FakeDriver()
    summaries.set('s-1', { running: false })
    env.sessions.acquire = () => ({ binding: { session: driver, eventSource: driver.eventSource },
      ready: Promise.resolve(), release: vi.fn() })
    const { task, execution } = startExecution(sampleTask(), NOW, 'claim')
    const claimed = { ...task, pinnedWorkspace: 'ws-1', executions: [{ ...execution,
      sessionId: 's-1', browserScheduledAt: NOW, turnBoundary: { seq: 3 } }] }
    driver.eventSource.replace([{ event: { type: 'session/name', seq: 3 } }])
    expect(await new ExecutionService(env).reconcile(claimed)).toBeUndefined()
    expect(await new ExecutionService(env).reconcile(claimed, true)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/interrupted/) })
    driver.eventSource.replace([{ event: { type: 'user/message', seq: 4 } }])
    expect(await new ExecutionService(env).reconcile(claimed, true)).toBeUndefined()
    summaries.set('s-1', { running: true })
    driver.eventSource.replace([{ event: { type: 'session/name', seq: 3 } }])
    expect(await new ExecutionService(env).reconcile(claimed, true)).toBeUndefined()
    expect(driver.promptCalls).toEqual([])
  })

  it('keeps an unreadable cold session pending until a subsequent reconciliation can load it', async () => {
    const { env, summaries } = makeEnv()
    summaries.set('s-1', { running: false })
    const driver = new FakeDriver()
    const release = vi.fn()
    env.sessions.acquire = () => ({ binding: { session: driver, eventSource: driver.eventSource },
      ready: Promise.reject(new Error('session unavailable')), release })
    const { execution, task } = startExecution(sampleTask(), NOW, 'slot')
    const input = { ...task, executions: [{ ...execution, sessionId: 's-1' }] }
    const service = new ExecutionService(env)
    expect(await service.reconcile(input)).toBeUndefined()
    expect(await service.reconcile(input)).toBeUndefined()
    expect(release).toHaveBeenCalledOnce()
    summaries.set('s-1', { running: false, updatedAt: NOW + 1 })
    driver.setSnapshot({ running: false, turns: 1, reason: 'interrupted' })
    env.sessions.acquire = () => ({ binding: { session: driver, eventSource: driver.eventSource }, ready: Promise.resolve(), release })
    expect(await service.reconcile(input)).toMatchObject({ kind: 'settled', outcome: 'failed' })
    expect(release).toHaveBeenCalledTimes(2)
  })

  it.each([['aborted', 'cancelled', 'todo'], ['interrupted', 'failed', 'failed'], ['completed', 'succeeded', 'done']])(
    'restores the latest %s turn from a reopened SQLite ledger and sends the matching notice', async (reason, outcome, status) => {
      const root = await mkdtemp(join(tmpdir(), 'dsh-scheduled-outcome-'))
      const options = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const }
      let store = new HostTaskStoreV3(options)
      let board: BoardController | undefined
      try {
        const { task, execution } = startExecution(sampleTask(), NOW, 'slot')
        await store.save({ tasks: [{ ...task, schedule: { cron: '0 9 * * *', enabled: true, nextRunAt: NOW + 86_400_000, lastTriggeredAt: NOW },
          executions: [{ ...execution, sessionId: 's-1' }] }], projects: [], evidences: [] })
        await store.close()
        store = new HostTaskStoreV3(options)
        const { env, summaries } = makeEnv()
        summaries.set('s-1', { running: false })
        const showNotification = vi.fn()
        board = new BoardController({
          store: { clear: async () => { await store.save([]) }, load: async () => (await store.load()).tasks, save: async tasks => {
            await store.mutate(doc => { doc.tasks = [...tasks]; return { changed: true, result: undefined } })
          } },
          sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open() {} },
          exec: new ExecutionService({ ...env, history: { loadTail: async () => ({ events: [
            { type: 'turn/end', data: { reason: { kind: reason === 'completed' ? 'error' : 'completed' } } },
            { type: 'turn/end', data: { reason: { kind: reason } } },
          ] }) } }),
          onExecutionSettled: event => notifyDesktopExecutionSettled({ showNotification }, event),
        })
        await board.start()
        await vi.waitFor(() => expect(board!.getSnapshot().tasks[0]?.status).not.toBe('running'))
        expect(await board.waitForPersistence()).toBe(true)
        await store.close()
        store = new HostTaskStoreV3(options)
        expect((await store.load()).tasks[0]).toMatchObject({ status, executions: [{ id: 'slot', result: outcome }] })
        if (outcome === 'cancelled') expect(showNotification).not.toHaveBeenCalled()
        else expect(showNotification).toHaveBeenCalledWith(expect.objectContaining({ title: outcome === 'failed' ? 'Task failed' : 'Task completed' }))
      } finally {
        board?.dispose()
        await store.close()
        await rm(root, { recursive: true, force: true })
      }
    })
})

describe('ExecutionService.reconcile', () => {
  it.each(['persisted', 'legacy'])('takes over a %s execution without using the previous turn', async version => {
    const { env, drivers, summaries } = makeEnv()
    const { execution, task } = startExecution(sampleTask(), NOW, 'exec-1')
    const boundary = version === 'persisted' ? { turnBoundary: { seq: 10 } } : {}
    const input = { ...task, executions: [{ ...execution, sessionId: 's-1', ...boundary }] }
    const driver = new FakeDriver()
    drivers.set('s-1', driver)
    summaries.set('s-1', { running: false })
    const oldEnd = { event: { type: 'turn/end', seq: 10, time: NOW - 1, data: { reason: { kind: 'completed' } } } }
    const newEnd = { event: { type: 'turn/end', seq: 12, time: NOW + 1, data: { reason: { kind: 'blocked' } } } }
    driver.eventSource.replace([oldEnd])
    expect(await new ExecutionService(env).reconcile(input)).toBeUndefined()
    driver.eventSource.replace([oldEnd, newEnd])
    expect(await new ExecutionService(env).reconcile(input)).toMatchObject({ kind: 'settled', outcome: 'failed' })
  })

  it('settles a task whose execution session no longer exists', async () => {
    const { env } = makeEnv()
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-gone' })) }
    const event = await service.reconcile(withSession)
    expect(event).toMatchObject({ kind: 'settled', outcome: 'cancelled' })
  })

  it('settles a finished session by its agent error (warm snapshot)', async () => {
    const { env, drivers, summaries } = makeEnv()
    drivers.set('s-1', new FakeDriver())
    summaries.set('s-1', { running: false })
    drivers.get('s-1')!.setSnapshot({ running: false, lastAgentError: 'x', turns: 1 })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = {
      ...running,
      executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })),
    }
    expect(await service.reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'failed' })
  })

  it('settles a finished cold session as succeeded via the list summary', async () => {
    const { env, summaries } = makeEnv()
    summaries.set('s-1', { running: false })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })) }
    expect(await service.reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'succeeded' })
  })

  it('detects failure of a cold session from the raw history tail', async () => {
    const { env, summaries } = makeEnv()
    summaries.set('s-1', { running: false })
    const service = new ExecutionService({
      ...env,
      history: {
        loadTail: async () => ({
          events: [
            { type: 'user/message' },
            { type: 'turn/end', data: { reason: { kind: 'error' } } },
          ],
        }),
      },
    })
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })) }
    expect(await service.reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'failed' })
  })

  it('falls back to succeeded when the history tail has no error turn', async () => {
    const { env, summaries } = makeEnv()
    summaries.set('s-1', { running: false })
    const service = new ExecutionService({
      ...env,
      history: {
        loadTail: async () => ({
          events: [
            { type: 'user/message' },
            { type: 'turn/end', data: { reason: { kind: 'completed' } } },
          ],
        }),
      },
    })
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })) }
    expect(await service.reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'succeeded' })
  })

  it('stays pending while the session is still running', async () => {
    const { env, drivers, summaries } = makeEnv()
    drivers.set('s-1', new FakeDriver())
    summaries.set('s-1', { running: true })
    drivers.get('s-1')!.setSnapshot({ running: true, turns: 1 })
    const service = new ExecutionService(env)
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })) }
    expect(await service.reconcile(withSession)).toBeUndefined()
  })

  it('waits for the session-list baseline before judging a session missing', async () => {
    const { env, summaries } = makeEnv()
    // Baseline not ready yet: even though byId is empty, no cancel verdict.
    const pendingEnv: ExecutionEnvironment = {
      ...env,
      sessions: {
        ...env.sessions,
        list: { getSnapshot: () => ({ phase: 'pending' as const, byId: {} }), subscribe: () => () => {} },
      },
    }
    const service = new ExecutionService(pendingEnv)
    const task = sampleTask()
    const { task: running } = startExecution(task, NOW, 'exec-1')
    const withSession = { ...running, executions: running.executions.map(e => ({ ...e, sessionId: 's-1' })) }
    expect(await service.reconcile(withSession)).toBeUndefined()

    // Once ready with the session present, the finished session settles.
    summaries.set('s-1', { running: false })
    const readyService = new ExecutionService(env)
    expect(await readyService.reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'succeeded' })

    // A ready list without the session is a genuine cancel.
    const missingEnv: ExecutionEnvironment = {
      ...env,
      sessions: {
        ...env.sessions,
        list: { getSnapshot: () => ({ phase: 'ready' as const, byId: {} }), subscribe: () => () => {} },
      },
    }
    expect(await new ExecutionService(missingEnv).reconcile(withSession)).toMatchObject({ kind: 'settled', outcome: 'cancelled' })
  })

  it('ignores tasks with no open execution', async () => {
    const { env } = makeEnv()
    const service = new ExecutionService(env)
    expect(await service.reconcile(sampleTask())).toBeUndefined()
    const { task: running } = startExecution(sampleTask(), NOW, 'exec-1')
    const settled = {
      ...running,
      executions: running.executions.map(e => ({ ...e, endedAt: NOW, result: 'succeeded' as const })),
    }
    expect(await service.reconcile(settled)).toBeUndefined()
  })
})
