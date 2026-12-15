/**
 * Controller tests: orchestration — persistence, view state, navigation
 * awareness, and the full run loop (running → started(sessionId) → settled).
 */
import { describe, expect, it, vi } from 'vitest'
import { BoardController, type ControllerDeps } from '../src/core/controller.ts'
import { InMemoryEvidenceStore } from '../src/core/evidence.ts'
import { ExecutionService, type ExecutionEvent } from '../src/core/execution.ts'
import { EvidenceReviewService } from '../src/core/review.ts'
import { createProject, type Evidence, type TaskRunReference } from '../src/core/runs.ts'
import { InMemoryTaskStore, type TaskStore } from '../src/core/store.ts'
import { createLedgerDocumentV3, TaskLedgerV3ConflictError } from '../src/core/store-v3.ts'
import { createTask, startExecution, type TaskRecord } from '../src/core/tasks.ts'

const NOW = 1_700_000_000_000
let nextId = 0
const uuid = (): string => { nextId += 1; return `id-${nextId}` }

/** Flush pending microtasks (async controller paths). */
const flush = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 0) })

/** Controllable sessions face (selection + open). */
class FakeSessions {
  readyIds: readonly string[] | undefined
  current: string | undefined = undefined
  openCalls: string[] = []
  private listeners = new Set<() => void>()
  list = {
    getSnapshot: () => ({ current: this.current, readyIds: this.readyIds }),
    subscribe: (fn: () => void): (() => void) => {
      this.listeners.add(fn)
      return () => { this.listeners.delete(fn) }
    },
  }
  open(id: string): void {
    this.openCalls.push(id)
    this.setCurrent(id)
  }
  setCurrent(id: string | undefined): void {
    this.current = id
    for (const fn of [...this.listeners]) fn()
  }
}

/** Controllable ExecutionService stub: captures run calls, fires events on demand. */
class StubExec {
  runCalls: Array<{ taskId: string; executionId: string; fire: (event: ExecutionEvent) => void }> = []
  reconcileResult: ExecutionEvent | undefined = undefined
  async run(task: { id: string }, execution: { id: string }, onEvent: (event: ExecutionEvent) => void): Promise<void> {
    this.runCalls.push({ taskId: task.id, executionId: execution.id, fire: onEvent })
  }
  reconcile(): ExecutionEvent | undefined {
    return this.reconcileResult
  }
}

function makeController(stub = new StubExec()) {
  const sessions = new FakeSessions()
  const store = new InMemoryTaskStore()
  const deps: ControllerDeps = {
    store,
    exec: stub as unknown as ExecutionService,
    sessions,
    now: () => NOW,
    uuid,
  }
  const controller = new BoardController(deps)
  controller.start()
  return { controller, sessions, store, stub }
}

it('rebases a new task once when the Host saves an unrelated edit during creation', async () => {
  const original = createTask({ title: 'Original', description: '', prompt: 'Run' }, NOW, 'existing')
  const remote = { ...original, title: 'Edited in another window' }
  const current = createLedgerDocumentV3({ tasks: [remote], revision: 2, updatedAt: NOW })
  const save = vi.fn<TaskStore['save']>()
    .mockRejectedValueOnce(new TaskLedgerV3ConflictError(current))
    .mockResolvedValueOnce(undefined)
  const load = vi.fn()
    .mockResolvedValueOnce([original])
    .mockResolvedValueOnce([remote])
  const controller = new BoardController({
    store: { load, save, clear: vi.fn() },
    exec: new StubExec() as unknown as ExecutionService,
    sessions: new FakeSessions(),
    now: () => NOW,
    uuid,
  })
  await controller.start()
  const created = controller.createTask({ title: 'New draft', description: '', prompt: 'Review it' })
  expect(created).toBeDefined()
  expect(await controller.waitForPersistence()).toBe(true)
  expect(load).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[1]?.[0]).toEqual([remote, created])
  expect(controller.getSnapshot().tasks).toEqual([remote, created])
  controller.dispose()
})

function seedTask(store: InMemoryTaskStore, overrides: Partial<Parameters<typeof createTask>[0] & { id: string }> = {}) {
  const task = createTask(
    { title: '任务A', description: '描述', prompt: 'prompt A', ...overrides },
    NOW,
    overrides.id ?? 'task-a',
  )
  store.save([task])
  return task
}

describe('BoardController lifecycle', () => {
  it('loads the persisted ledger on start', () => {
    const { controller, store } = makeController()
    seedTask(store)
    const reloaded = new BoardController({
      store, exec: new StubExec() as unknown as ExecutionService,
      sessions: new FakeSessions(), now: () => NOW, uuid,
    })
    reloaded.start()
    expect(reloaded.getSnapshot().tasks.map(task => task.id)).toEqual(['task-a'])
  })

  it('dispose unsubscribes (no more notifications)', () => {
    const { controller, sessions } = makeController()
    let count = 0
    controller.subscribe(() => { count += 1 })
    controller.dispose()
    sessions.setCurrent('s-1')
    expect(count).toBe(0)
  })
})

describe('task mutations', () => {
  it('creates, persists, and rejects blank titles', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: ' 新任务 ', description: '', prompt: '' })
    expect(task).toBeDefined()
    expect(controller.getSnapshot().tasks).toHaveLength(1)
    expect(store.load()[0].title).toBe('新任务')
    expect(controller.createTask({ title: '   ', description: '', prompt: '' })).toBeUndefined()
  })

  it('deletes and clears the selection when the selected task is removed', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.openTask(task.id)
    controller.deleteTask(task.id)
    expect(controller.getSnapshot().tasks).toHaveLength(0)
    expect(controller.getSnapshot().selectedTaskId).toBeUndefined()
    expect(store.load()).toEqual([])
  })

  it('updates and moves tasks with persistence', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.updateTask(task.id, { title: 'y' })
    controller.moveTask(task.id, 'backlog')
    const persisted = store.load()[0]
    expect(persisted.title).toBe('y')
    expect(persisted.status).toBe('backlog')
  })
})

describe('execution notifications', () => {
  it('emits a bounded host event when a live task succeeds or fails', async () => {
    const stub = new StubExec()
    const events: unknown[] = []
    const notified = new BoardController({
      store: new InMemoryTaskStore(),
      exec: stub as unknown as ExecutionService,
      sessions: new FakeSessions(),
      now: () => NOW,
      uuid,
      onExecutionSettled: event => { events.push(event) },
    })
    notified.start()
    const notifyingTask = notified.createTask({ title: 'Notify me', description: '', prompt: '' })!
    await notified.runTask(notifyingTask.id)
    const run = stub.runCalls.at(-1)!
    run.fire({
      kind: 'settled',
      taskId: notifyingTask.id,
      executionId: run.executionId,
      outcome: 'failed',
      error: 'boom',
    })
    await flush()
    expect(events).toEqual([{
      taskId: notifyingTask.id,
      title: 'Notify me',
      executionId: run.executionId,
      outcome: 'failed',
      error: 'boom',
    }])
    notified.dispose()
  })
})

describe('view state', () => {
  it('toggles the board and reflects it in the snapshot', () => {
    const { controller } = makeController()
    expect(controller.getSnapshot().boardOpen).toBe(false)
    controller.openBoard()
    expect(controller.getSnapshot().boardOpen).toBe(true)
    controller.openBoard() // idempotent
    expect(controller.getSnapshot().boardOpen).toBe(true)
    controller.closeBoard()
    expect(controller.getSnapshot().boardOpen).toBe(false)
    controller.toggleBoard()
    expect(controller.getSnapshot().boardOpen).toBe(true)
  })

  it('keeps an early board open through initial catalog restoration only', () => {
    const { controller, sessions } = makeController()
    controller.openBoard()
    sessions.readyIds = ['saved', 'another']
    sessions.setCurrent(undefined)
    sessions.setCurrent('saved')
    expect(controller.getSnapshot().boardOpen).toBe(true)
    sessions.setCurrent('another')
    expect(controller.getSnapshot().boardOpen).toBe(false)
    sessions.setCurrent(undefined)
    controller.openBoard()
    sessions.setCurrent('saved')
    expect(controller.getSnapshot().boardOpen).toBe(false)
  })

  it('closes the board on creation even before any selection has settled', () => {
    const { controller, sessions } = makeController()
    sessions.readyIds = []
    controller.openBoard()
    sessions.readyIds = ['new']
    sessions.setCurrent('new')
    expect(controller.getSnapshot().boardOpen).toBe(false)
  })

  it('closes the board when the user navigates to a session', () => {
    const { controller, sessions } = makeController()
    sessions.setCurrent('s-1')
    controller.openBoard()
    expect(controller.getSnapshot().boardOpen).toBe(true)
    sessions.setCurrent('s-2')
    expect(controller.getSnapshot().boardOpen).toBe(false)
  })

  it('closes the board when a new session is started (selection cleared)', () => {
    const { controller, sessions } = makeController()
    sessions.setCurrent('s-1')
    controller.openBoard()
    sessions.setCurrent(undefined)
    expect(controller.getSnapshot().boardOpen).toBe(false)
  })

  it('stays open on unrelated session-list changes (status updates of the same selection)', () => {
    const { controller, sessions } = makeController()
    sessions.setCurrent('s-1')
    controller.openBoard()
    // A notification with an unchanged selection must not close the board.
    for (const fn of [...(sessions as unknown as { listeners: Set<() => void> }).listeners]) fn()
    expect(controller.getSnapshot().boardOpen).toBe(true)
  })

  it('openTask/closeTask manage the selection', () => {
    const { controller } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.openTask(task.id)
    expect(controller.getSnapshot().selectedTaskId).toBe(task.id)
    controller.closeTask()
    expect(controller.getSnapshot().selectedTaskId).toBeUndefined()
  })

  it('openSession selects the session on the runtime', () => {
    const { controller, sessions } = makeController()
    controller.openSession('exec-session')
    expect(sessions.openCalls).toEqual(['exec-session'])
  })

  it('reveals an already selected session only after explicit navigation succeeds', () => {
    const { controller, sessions } = makeController()
    sessions.setCurrent('current')
    controller.openBoard()
    vi.spyOn(sessions, 'open').mockImplementationOnce(() => { throw Error('missing session') })
    expect(() => controller.openSession('gone')).toThrow('missing session')
    expect(controller.getSnapshot().boardOpen).toBe(true)
    controller.openSession('current')
    expect(controller.getSnapshot().boardOpen).toBe(false)
  })
})

describe('run loop', () => {
  it('does not open a browser agent when a Host mutation wins execution admission', async () => {
    const task = createTask({ title: 'race', description: '', prompt: 'run' }, NOW, 'task-race')
    let current: TaskRecord[] = [task]
    let markSaveStarted: () => void = () => {}
    const saveStarted = new Promise<void>(resolve => { markSaveStarted = resolve })
    let allowHostConflict: () => void = () => {}
    const hostConflict = new Promise<void>(resolve => { allowHostConflict = resolve })
    const store: TaskStore = {
      load: async () => structuredClone(current),
      save: async () => {
        markSaveStarted()
        await hostConflict
        throw new Error('task-board v3 ledger revision conflict')
      },
      clear: async () => {},
    }
    const stub = new StubExec()
    const controller = new BoardController({
      store,
      exec: stub as unknown as ExecutionService,
      sessions: new FakeSessions(),
      now: () => NOW,
      uuid,
    })
    await controller.start()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const attempt = controller.runTask(task.id)
      await saveStarted
      // A concurrent Host mutation gets the durable running record first.
      current = [startExecution(task, NOW + 1, 'host-run').task]
      allowHostConflict()

      expect(await attempt).toBe(false)
      expect(stub.runCalls).toHaveLength(0)
      expect(controller.getSnapshot().tasks[0]).toMatchObject({
        id: task.id,
        status: 'running',
        executions: [{ id: 'host-run' }],
      })
    } finally {
      error.mockRestore()
    }
  })

  it('moves to running, attaches the session id, and settles on completion', async () => {
    const stub = new StubExec()
    const { controller, store, stub: exec } = makeController(stub)
    const task = controller.createTask({ title: '任务A', description: '', prompt: '干活' })!
    const taskId = task.id

    await controller.runTask(taskId)
    expect(exec.runCalls).toHaveLength(1)
    expect(exec.runCalls[0].taskId).toBe(taskId)
    const executionId = exec.runCalls[0].executionId
    expect(store.load()[0].status).toBe('running')

    // The execution service reports the session…
    exec.runCalls[0].fire({ kind: 'started', taskId, executionId, sessionId: 's-9' })
    expect(store.load()[0].executions[0].sessionId).toBe('s-9')
    expect(store.load()[0].status).toBe('running')

    // A second run call while running is ignored.
    await controller.runTask(taskId)
    expect(exec.runCalls).toHaveLength(1)

    // …and settles it.
    exec.runCalls[0].fire({ kind: 'settled', taskId, executionId, outcome: 'succeeded' })
    expect(store.load()[0].status).toBe('done')
    expect(store.load()[0].executions[0].result).toBe('succeeded')
  })

  it('settles failed tasks into the failed column', async () => {
    const stub = new StubExec()
    const { controller, store, stub: exec } = makeController(stub)
    const task = controller.createTask({ title: '任务A', description: '', prompt: '干活' })!
    await controller.runTask(task.id)
    exec.runCalls[0].fire({ kind: 'settled', taskId: task.id, executionId: exec.runCalls[0].executionId, outcome: 'failed', error: 'boom' })
    expect(store.load()[0].status).toBe('failed')
    expect(store.load()[0].executions[0].error).toBe('boom')
  })

  it('rerunTask launches a new attempt for a settled task', async () => {
    const stub = new StubExec()
    const { controller, stub: exec } = makeController(stub)
    const task = controller.createTask({ title: '任务A', description: '', prompt: '干活' })!
    await controller.runTask(task.id)
    exec.runCalls[0].fire({ kind: 'settled', taskId: task.id, executionId: exec.runCalls[0].executionId, outcome: 'failed' })
    expect(controller.getSnapshot().tasks[0].status).toBe('failed')
    await controller.rerunTask(task.id)
    expect(controller.getSnapshot().tasks[0].status).toBe('running')
    expect(exec.runCalls).toHaveLength(2)
  })

  it('reconciles running tasks left over from a previous load', async () => {
    const stub = new StubExec()
    stub.reconcileResult = { kind: 'settled', taskId: 'task-a', executionId: 'e1', outcome: 'cancelled', error: 'gone' }
    const { controller, store } = makeController(stub)
    const task = seedTask(store, { id: 'task-a' })
    store.save([{ ...task, status: 'running', executions: [{ id: 'e1', sessionId: 's-1', startedAt: NOW, endedAt: undefined, result: undefined, error: undefined }] }])
    const reloaded = new BoardController({
      store, exec: stub as unknown as ExecutionService,
      sessions: new FakeSessions(), now: () => NOW, uuid,
    })
    reloaded.start()
    await flush()
    expect(reloaded.getSnapshot().tasks[0].status).toBe('todo')
  })

  it('saves review evidence for a shared run settled after reopening the board', async () => {
    const store = new InMemoryTaskStore()
    const evidenceStore = new InMemoryEvidenceStore()
    const { task } = startExecution(seedTask(store), NOW, 'recovered-run')
    const run = {
      runId: 'recovered-run', workspaceId: 'shared-workspace', sessionId: 'previous-session',
      startedAt: NOW, resultStatus: 'running' as const, runtimeProviderEvidence: {},
    }
    store.save([{ ...task, executions: [{ ...task.executions[0], sessionId: run.sessionId, workspaceId: run.workspaceId }], runs: [run] }])
    const stub = new StubExec()
    stub.reconcileResult = { kind: 'settled', taskId: task.id, executionId: run.runId, outcome: 'succeeded' }
    const controller = new BoardController({
      store, evidenceStore, exec: stub as unknown as ExecutionService,
      sessions: new FakeSessions(), now: () => NOW + 10, uuid,
    })
    try {
      controller.start()
      await flush()
      await controller.waitForPersistence()
      expect(stub.runCalls).toHaveLength(0)
      expect(store.load()[0]).toMatchObject({ status: 'done', executions: [{ result: 'succeeded' }] })
      expect(evidenceStore.list()).toMatchObject([{
        evidenceId: 'ev-recovered-run', runId: run.runId, sessionId: 'previous-session',
        workspaceId: 'shared-workspace', resultStatus: 'awaiting-review', diffSource: 'unavailable',
      }])
      expect(store.load()[0].runs?.[0].evidenceId).toBe('ev-recovered-run')
      expect(controller.getLatestEvidence(task.id)?.evidenceId).toBe('ev-recovered-run')
    } finally { controller.dispose() }
  })

  it('settles an orphaned running execution on the next session-list change', async () => {
    const stub = new StubExec()
    stub.reconcileResult = { kind: 'settled', taskId: 'task-a', executionId: 'e1', outcome: 'cancelled', error: 'gone' }
    const store = new InMemoryTaskStore()
    const task = seedTask(store, { id: 'task-a' })
    store.save([{ ...task, status: 'running', executions: [{ id: 'e1', sessionId: 's-1', startedAt: NOW, endedAt: undefined, result: undefined, error: undefined }] }])
    const sessions = new FakeSessions()
    const controller = new BoardController({
      store, exec: stub as unknown as ExecutionService,
      sessions, now: () => NOW, uuid, reconcileDebounceMs: 0,
    })
    // Start resolves while the exec still reports nothing to settle…
    stub.reconcileResult = undefined
    controller.start()
    await flush()
    expect(controller.getSnapshot().tasks[0].status).toBe('running')
    // …then a later list change settles the orphan without a page reload.
    stub.reconcileResult = { kind: 'settled', taskId: 'task-a', executionId: 'e1', outcome: 'cancelled', error: 'gone' }
    sessions.setCurrent('s-new')
    await flush()
    await flush()
    expect(controller.getSnapshot().tasks[0].status).toBe('todo')
  })

  it('coalesces a burst of session-list changes into one reconcile pass', async () => {
    let reconcileCalls = 0
    const stub = {
      runCalls: [],
      run: async () => {},
      reconcile: () => { reconcileCalls += 1; return undefined },
    }
    const store = new InMemoryTaskStore()
    const task = seedTask(store, { id: 'task-a' })
    store.save([{ ...task, status: 'running', executions: [{ id: 'e1', sessionId: 's-1', startedAt: NOW, endedAt: undefined, result: undefined, error: undefined }] }])
    const sessions = new FakeSessions()
    const controller = new BoardController({
      store, exec: stub as unknown as ExecutionService,
      sessions, now: () => NOW, uuid, reconcileDebounceMs: 20,
    })
    controller.start()
    await flush()
    const before = reconcileCalls
    for (let i = 0; i < 5; i += 1) sessions.setCurrent('s-' + i)
    await new Promise(resolve => { setTimeout(resolve, 50) })
    expect(reconcileCalls - before).toBe(1)
  })

  it('keeps a page-launched run running on list updates; only the watch settles it', async () => {
    const stub = new StubExec()
    const { controller, sessions, store, stub: exec } = makeController(stub)
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    // Start a run; attach its session id.
    await controller.runTask(task.id)
    const executionId = exec.runCalls[0].executionId
    exec.runCalls[0].fire({ kind: 'started', taskId: task.id, executionId, sessionId: 's-1' })
    expect(store.load()[0].status).toBe('running')

    // A session-list notification (the executing session appearing in the
    // list while its turn has not started yet) must NOT settle the run via
    // reconciliation: a freshly created session is idle, not completed.
    stub.reconcileResult = { kind: 'settled', taskId: task.id, executionId, outcome: 'succeeded' }
    sessions.setCurrent('s-2')
    await flush()
    expect(store.load()[0].status).toBe('running')

    // The live watch settles on the turn boundary.
    exec.runCalls[0].fire({ kind: 'settled', taskId: task.id, executionId, outcome: 'succeeded' })
    expect(store.load()[0].status).toBe('done')
    expect(store.load()[0].executions[0].result).toBe('succeeded')
  })

  it('attaches blocked Worktree Run and Evidence references without shared execution', async () => {
    const store = new InMemoryTaskStore()
    const stub = new StubExec()
    const project = createProject({ id: 'project-1', name: 'repo', workspaceId: 'workspace-1', defaultIsolation: 'git-worktree' })
    const controller = new BoardController({
      store,
      exec: stub as unknown as ExecutionService,
      sessions: new FakeSessions(),
      now: () => NOW,
      uuid,
      worktreeExecution: {
        resolveProject: () => project,
        runTask: async (_task, execution) => ({
          mode: 'blocked',
          run: {
            runId: execution.runId ?? execution.id,
            workspaceId: project.workspaceId,
            worktreeId: 'wt-blocked',
            baseRevision: 'base',
            startedAt: execution.startedAt,
            finishedAt: NOW,
            resultStatus: 'failed',
            evidenceId: `ev-${execution.id}`,
            fallbackReason: 'provider CWD drift',
            runtimeProviderEvidence: { createSession: 'available', sessionCwdVerified: false },
          },
          evidenceId: `ev-${execution.id}`,
          fallbackReason: 'provider CWD drift',
          capabilityEvidence: { createSession: 'available', sessionCwdVerified: false },
          resultStatus: 'failed',
        }),
      },
    })
    controller.start()
    const task = controller.createTask({ title: 'isolated', description: '', prompt: 'run', projectId: project.id, isolationMode: 'git-worktree' })!
    await controller.runTask(task.id)
    const persisted = store.load()[0]
    expect(persisted.status).toBe('failed')
    expect(persisted.runs?.at(-1)).toMatchObject({ worktreeId: 'wt-blocked', resultStatus: 'failed', fallbackReason: 'provider CWD drift' })
    expect(persisted.runs?.at(-1)?.evidenceId).toMatch(/^ev-/u)
    expect(stub.runCalls).toHaveLength(0)
  })

  it('uses Worktree restart reconciliation and attaches the final Evidence without shared replay', async () => {
    const store = new InMemoryTaskStore()
    const base = createTask({ title: 'resume', description: '', prompt: 'do not replay', projectId: 'project-1', isolationMode: 'git-worktree' }, NOW, 'task-resume')
    const run: TaskRunReference = {
      runId: 'run-resume', sessionId: 'session-1', workspaceId: 'workspace-1', worktreeId: 'wt-1',
      baseRevision: 'base', startedAt: NOW, resultStatus: 'running', runtimeProviderEvidence: {},
    }
    store.save([{ ...base, status: 'running', runs: [run], executions: [{ id: 'run-resume', runId: 'run-resume', sessionId: 'session-1', workspaceId: 'workspace-1', startedAt: NOW, endedAt: undefined, result: undefined, error: undefined }] }])
    let sharedReconciles = 0
    let worktreeReconciles = 0
    const controller = new BoardController({
      store,
      exec: { run: async () => {}, reconcile: () => { sharedReconciles += 1; return undefined } } as unknown as ExecutionService,
      sessions: new FakeSessions(),
      now: () => NOW + 10,
      uuid,
      worktreeExecution: {
        runTask: async () => { throw new Error('must not replay') },
        reconcileTask: async (_task, execution) => {
          worktreeReconciles += 1
          return {
            mode: 'git-worktree',
            run: { ...run, finishedAt: NOW + 10, finalRevision: 'final', resultStatus: 'awaiting-review', evidenceId: 'ev-run-resume' },
            evidenceId: 'ev-run-resume',
            capabilityEvidence: {},
            sessionId: execution.sessionId,
            resultStatus: 'awaiting-review',
          }
        },
      },
    })
    controller.start()
    await flush()
    await flush()
    const persisted = store.load()[0]
    expect(worktreeReconciles).toBe(1)
    expect(sharedReconciles).toBe(0)
    expect(persisted.status).toBe('done')
    expect(persisted.runs?.[0]).toMatchObject({ resultStatus: 'awaiting-review', evidenceId: 'ev-run-resume', finalRevision: 'final' })
  })
})

describe('review state synchronization', () => {
  it('keeps the TaskRun status aligned through commit, merge, keep, and discard', async () => {
    const store = new InMemoryTaskStore()
    const evidenceStore = new InMemoryEvidenceStore()
    const base = createTask({ title: 'review', description: '', prompt: '' }, NOW, 'task-review')
    const run: TaskRunReference = {
      runId: 'run-review', workspaceId: 'workspace-1', worktreeId: 'wt-1', startedAt: NOW,
      finishedAt: NOW, resultStatus: 'awaiting-review', evidenceId: 'ev-review', runtimeProviderEvidence: {},
    }
    store.save([{ ...base, status: 'done', runs: [run] }])
    const evidence: Evidence = {
      evidenceId: 'ev-review', runId: run.runId, workspaceId: run.workspaceId, worktreeId: run.worktreeId,
      changedFiles: [], additions: 0, deletions: 0, clean: false, dirty: true,
      resultStatus: 'awaiting-review', startedAt: NOW, finishedAt: NOW,
      diffSource: 'git-graph', runtimeProviderEvidence: {}, audit: [],
    }
    evidenceStore.put(evidence)
    const reviewService = new EvidenceReviewService({
      store: evidenceStore,
      worktrees: {
        commitWorktree: async () => ({ ok: true, value: { revision: 'commit' } }),
        mergeWorktree: async () => ({ ok: true, value: { revision: 'merge' } }),
        removeWorktree: async () => ({ ok: true, value: {} }),
      },
      now: () => NOW + 1,
    })
    const controller = new BoardController({
      store, evidenceStore, reviewService,
      exec: new StubExec() as unknown as ExecutionService,
      sessions: new FakeSessions(), now: () => NOW + 1, uuid,
    })
    controller.start()
    await controller.commitEvidence('ev-review', 'accept')
    expect(store.load()[0].runs?.[0].resultStatus).toBe('accepted')
    await controller.mergeEvidence('ev-review', 'main')
    expect(store.load()[0].runs?.[0].resultStatus).toBe('accepted')
    await controller.keepEvidence('ev-review')
    expect(store.load()[0].runs?.[0].resultStatus).toBe('kept')
    await controller.discardEvidence('ev-review', true)
    expect(store.load()[0].runs?.[0].resultStatus).toBe('discarded')
    expect(evidenceStore.get('ev-review')?.audit.map(entry => entry.action)).toEqual(['commit', 'merge', 'keep', 'discard'])
  })
})

describe('scheduling', () => {
  it('setSchedule enables a rule and computes the next run instant', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    expect(controller.setSchedule(task.id, { enabled: true, cron: '* * * * *' })).toBe(true)
    const persisted = store.load()[0]
    expect(persisted.schedule?.enabled).toBe(true)
    expect(persisted.schedule?.cron).toBe('* * * * *')
    expect(persisted.schedule?.nextRunAt).toBeDefined()
  })

  it('rejects blank or invalid cron expressions without touching state', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    expect(controller.setSchedule(task.id, { enabled: true, cron: 'not a cron' })).toBe(false)
    expect(controller.setSchedule(task.id, { enabled: true, cron: '   ' })).toBe(false)
    expect(controller.setSchedule(task.id, { enabled: true })).toBe(false) // no existing cron → blank → rejected
    expect(store.load()[0].schedule).toBeUndefined()
  })

  it('disabling a rule clears the next run instant but keeps the cron', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.setSchedule(task.id, { enabled: true, cron: '* * * * *' })
    expect(controller.setSchedule(task.id, { enabled: false })).toBe(true)
    const persisted = store.load()[0]
    expect(persisted.schedule?.enabled).toBe(false)
    expect(persisted.schedule?.cron).toBe('* * * * *')
    expect(persisted.schedule?.nextRunAt).toBeUndefined()
  })

  it('recomputes the next run when the cron changes while enabled', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.setSchedule(task.id, { enabled: true, cron: '* * * * *' })
    const first = store.load()[0].schedule?.nextRunAt
    controller.setSchedule(task.id, { cron: '*/5 * * * *' })
    const second = store.load()[0].schedule?.nextRunAt
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
  })

  it('applyScheduleNextRun rolls the schedule forward for the scheduler', () => {
    const { controller, store } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    controller.setSchedule(task.id, { enabled: true, cron: '* * * * *' })
    controller.applyScheduleNextRun(task.id, 1_234_567_890, 1_234_500_000)
    const persisted = store.load()[0]
    expect(persisted.schedule?.nextRunAt).toBe(1_234_567_890)
    expect(persisted.schedule?.lastTriggeredAt).toBe(1_234_500_000)
  })

  it('applyScheduleNextRun is a no-op for tasks without a schedule rule', () => {
    const { controller } = makeController()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    expect(() => controller.applyScheduleNextRun(task.id, 1, 2)).not.toThrow()
    expect(controller.getSnapshot().tasks[0].schedule).toBeUndefined()
  })
})

/** Store that can simulate a sibling tab writing the ledger. */
class ExternalAwareStore extends InMemoryTaskStore {
  listeners = new Set<() => void>()
  subscribeExternal(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  /** Simulate another tab persisting a new ledger document. */
  writeFromElsewhere(tasks: readonly TaskRecord[]): void {
    this.save(tasks)
    for (const listener of [...this.listeners]) listener()
  }
}

function hostScheduledRunningTask(input: { id?: string; title?: string; runId?: string } = {}): TaskRecord {
  const id = input.id ?? 'host-task'
  const runId = input.runId ?? 'schedule-host-task-1'
  const task = createTask({ title: input.title ?? 'Host scheduled task', description: '', prompt: 'run' }, NOW, id)
  const providerEvidence = {
    providerId: 'dsh-cli-provider-v1',
    capabilities: [{ id: 'host-schedule', status: 'available' as const }],
    createSession: 'available' as const,
  }
  return {
    ...task,
    status: 'running',
    updatedAt: NOW + 1,
    executions: [{
      id: runId,
      runId,
      workspaceId: 'workspace-host',
      sessionId: 'session-host',
      startedAt: NOW + 1,
      endedAt: undefined,
      result: undefined,
      error: undefined,
    }],
    runs: [{
      runId,
      workspaceId: 'workspace-host',
      startedAt: NOW + 1,
      resultStatus: 'running',
      runtimeProviderEvidence: providerEvidence,
    }],
    schedule: {
      enabled: true,
      cron: '* * * * *',
      nextRunAt: NOW + 60_000,
      lastTriggeredAt: NOW,
      lastRunId: runId,
      lastScheduledAt: NOW,
      lease: { ownerId: 'host-1', acquiredAt: NOW, renewedAt: NOW, expiresAt: NOW + 90_000 },
      providerEvidence,
    },
  }
}

function settledHostScheduledTask(
  running: TaskRecord,
  outcome: 'succeeded' | 'failed' | 'cancelled',
  error?: string,
): TaskRecord {
  const finishedAt = NOW + 2
  const runId = running.schedule!.lastRunId!
  return {
    ...running,
    status: outcome === 'succeeded' ? 'done' : outcome === 'failed' ? 'failed' : 'todo',
    updatedAt: finishedAt,
    executions: running.executions.map(execution => (execution.runId ?? execution.id) !== runId
      ? execution
      : {
          ...execution,
          finishedAt,
          endedAt: finishedAt,
          result: outcome,
          ...(error === undefined ? {} : { error }),
        }),
    runs: (running.runs ?? []).map(run => run.runId !== runId
      ? run
      : {
          ...run,
          finishedAt,
          resultStatus: outcome === 'succeeded' ? 'awaiting-review' : outcome,
          ...(error === undefined ? {} : { fallbackReason: error }),
        }),
  }
}

describe('external (cross-tab) ledger changes', () => {
  function makeWithExternalStore(onExecutionSettled?: ControllerDeps['onExecutionSettled']) {
    const sessions = new FakeSessions()
    const store = new ExternalAwareStore()
    const controller = new BoardController({
      store,
      exec: new StubExec() as unknown as ExecutionService,
      sessions,
      now: () => NOW,
      uuid,
      ...(onExecutionSettled === undefined ? {} : { onExecutionSettled }),
    })
    controller.start()
    return { controller, sessions, store }
  }

  it('reloads the ledger when a sibling tab deletes a task', () => {
    const { controller, store } = makeWithExternalStore()
    const task = controller.createTask({ title: 'x', description: '', prompt: '' })!
    expect(controller.getSnapshot().tasks.map(t => t.id)).toEqual([task.id])
    // Another tab deletes the task and persists; this tab must drop it too,
    // so its scheduler can never fire (or write back) the deleted task.
    store.writeFromElsewhere([])
    expect(controller.getSnapshot().tasks).toHaveLength(0)
    expect(store.load()).toEqual([])
  })

  it('reloads a task created in a sibling tab', () => {
    const { controller, store } = makeWithExternalStore()
    expect(controller.getSnapshot().tasks).toHaveLength(0)
    const task = createTask({ title: '从别的标签页创建', description: '', prompt: '' }, NOW, 'other-tab')
    store.writeFromElsewhere([task])
    expect(controller.getSnapshot().tasks.map(t => t.id)).toEqual(['other-tab'])
  })

  it('emits the exact settled event for a Host-scheduled external terminal transition without writing it back', () => {
    const events: unknown[] = []
    const { controller, store } = makeWithExternalStore(event => { events.push(event) })
    const running = hostScheduledRunningTask({ title: 'Host terminal notification', runId: 'schedule-host-terminal-1' })
    store.writeFromElsewhere([running])
    const save = vi.spyOn(store, 'save')

    store.writeFromElsewhere([settledHostScheduledTask(running, 'failed', 'provider stopped')])

    expect(events).toEqual([{
      taskId: running.id,
      title: 'Host terminal notification',
      executionId: 'schedule-host-terminal-1',
      outcome: 'failed',
      error: 'provider stopped',
    }])
    // The one save is the simulated Host write. Client notification delivery
    // must never write an externally authoritative terminal snapshot back.
    expect(save).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('does not notify for an initial Host terminal snapshot or duplicate/replayed SSE transitions', () => {
    const initialStore = new ExternalAwareStore()
    const initialTerminal = settledHostScheduledTask(hostScheduledRunningTask({ id: 'initial-host' }), 'succeeded')
    initialStore.save([initialTerminal])
    const initialEvents: unknown[] = []
    const initial = new BoardController({
      store: initialStore,
      exec: new StubExec() as unknown as ExecutionService,
      sessions: new FakeSessions(),
      now: () => NOW,
      uuid,
      onExecutionSettled: event => { initialEvents.push(event) },
    })
    initial.start()
    expect(initialEvents).toEqual([])
    initial.dispose()

    const events: unknown[] = []
    const { controller, store } = makeWithExternalStore(event => { events.push(event) })
    const running = hostScheduledRunningTask({ id: 'replayed-host', runId: 'schedule-host-replayed-1' })
    const terminal = settledHostScheduledTask(running, 'succeeded')
    store.writeFromElsewhere([running])
    store.writeFromElsewhere([terminal])
    // A reconnect can replay an old running snapshot before sending the same
    // terminal document again. State still reloads, but delivery is once/run.
    store.writeFromElsewhere([running])
    store.writeFromElsewhere([terminal])
    expect(events).toEqual([{
      taskId: 'replayed-host',
      title: 'Host scheduled task',
      executionId: 'schedule-host-replayed-1',
      outcome: 'succeeded',
    }])
    controller.dispose()
  })

  it('does not infer a Host notification for a manually launched external run', () => {
    const events: unknown[] = []
    const { controller, store } = makeWithExternalStore(event => { events.push(event) })
    const base = createTask({ title: 'Manual task', description: '', prompt: 'run' }, NOW, 'manual-task')
    const running = startExecution(base, NOW + 1, 'manual-run').task
    const terminal: TaskRecord = {
      ...running,
      status: 'failed',
      executions: running.executions.map(execution => ({
        ...execution,
        finishedAt: NOW + 2,
        endedAt: NOW + 2,
        result: 'failed',
        error: 'manual failure',
      })),
    }
    store.writeFromElsewhere([running])
    store.writeFromElsewhere([terminal])
    expect(events).toEqual([])
    controller.dispose()
  })

  it('keeps a sibling-tab edit made while reconcile is in flight', async () => {
    let resolveReconcile: ((event: ExecutionEvent | undefined) => void) | undefined
    let reconcileCalls = 0
    const stub = {
      reconcile: (): Promise<ExecutionEvent | undefined> => {
        reconcileCalls += 1
        // The startup pass finds the orphan but has nothing to settle yet;
        // every later call stays parked until the test resolves it.
        if (reconcileCalls === 1) return Promise.resolve(undefined)
        return new Promise(resolve => { resolveReconcile = resolve })
      },
    }
    const store = new ExternalAwareStore()
    const sessions = new FakeSessions()
    const orphan = seedTask(store, { id: 'task-a', title: '旧标题' })
    const running = {
      ...orphan,
      status: 'running' as const,
      executions: [{ id: 'e1', sessionId: 's-1', startedAt: NOW, endedAt: undefined, result: undefined, error: undefined }],
    }
    store.save([running])
    const controller = new BoardController({
      store, exec: stub as unknown as ExecutionService, sessions, now: () => NOW, uuid, reconcileDebounceMs: 0,
    })
    controller.start()
    await flush()
    expect(reconcileCalls).toBe(1)
    expect(controller.getSnapshot().tasks[0].status).toBe('running')

    // A session-list change starts the reconcile we want to race.
    sessions.setCurrent('s-new')
    await flush()
    expect(reconcileCalls).toBe(2)
    expect(resolveReconcile).toBeDefined()

    // While reconcile awaits, a sibling tab renames the task and this tab
    // reloads the ledger through the storage event.
    store.writeFromElsewhere([{ ...running, title: '外部新标题', updatedAt: NOW + 1 }])
    expect(controller.getSnapshot().tasks[0].title).toBe('外部新标题')

    // The settle event computed from the pre-edit snapshot arrives late.
    resolveReconcile!({ kind: 'settled', taskId: 'task-a', executionId: 'e1', outcome: 'cancelled', error: 'gone' })
    await flush()
    await flush()

    const settled = controller.getSnapshot().tasks[0]
    expect(settled.title).toBe('外部新标题')
    expect(settled.status).toBe('todo')
    expect(settled.executions[0]).toMatchObject({ id: 'e1', result: 'cancelled', error: 'gone' })
    const persisted = store.load()[0]
    expect(persisted.title).toBe('外部新标题')
    expect(JSON.stringify(store.load())).not.toContain('旧标题')
  })

  it('stops reacting to external changes after dispose', () => {
    const { controller, store } = makeWithExternalStore()
    let notified = 0
    controller.subscribe(() => { notified += 1 })
    controller.dispose()
    store.writeFromElsewhere([])
    expect(notified).toBe(0)
  })
})
