import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AgentModel, type AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { createScheduledSessionFixture, replayScheduledSessionFixture, type SessionEvent, type TurnEndReason } from './session-sdk-fixture.ts'

import { createDesktopTaskBoardHostScheduleRunner, sampleMachineCpuBusyRatio, type DesktopTaskBoardHostScheduleRunnerOptions } from '../src/background-scheduler-runner.ts'
import { createQueueRecoveryScheduler } from '../src/recovery.ts'

// The scheduler requires a native absolute path before accepting the workspace.
const projectRoot = resolve('workspace')
const routinesRoot = resolve('routines')

const input = {
  task: { prompt: 'Summarize the current workspace.' },
  project: { workspaceId: 'workspace-1', defaultIsolation: 'shared-workspace' as const },
  executionKey: 'schedule-task-1',
  run: {
    runId: 'schedule-task-1',
    workspaceId: 'workspace-1',
    startedAt: 100,
    resultStatus: 'running',
  },
}

function fixture({
  reason = { kind: 'completed' } as TurnEndReason,
  workspace = true,
  workspaceStatus = 'ok',
  model = true,
  isModelConfigured = () => model,
  persisted = false,
  migrationRequired = false,
  persistenceError = undefined as Error | undefined,
  persistedPrompt = false,
  persistedCwd = projectRoot,
  replayedEvents = undefined as readonly SessionEvent[] | undefined,
  laterTurn = false,
  blankHistory = false,
  queuedMessages = [] as UserMessage[],
  queuedSteps = [] as UserMessage[],
  agentStatus = 'idle',
  availableMemory = undefined as (() => number) | undefined,
  sampleCpuBusyRatio = async (): Promise<number | undefined> => 0.1,
  canReviewOnDevice = undefined as (() => Promise<boolean>) | undefined,
  recoverOnResume = false,
  finishExistingTurn = false,
  skipUserMessage = false,
  reasoningEffort = undefined as string | undefined,
  personalWorkspace = undefined as ((owner: string) => Promise<{ id: string; path: string } | undefined>) | undefined,
  preparePersonalPrompt = undefined as ((selection: { provider: string; model: string }, prompt: string) => string | undefined) | undefined,
  trackRoutineBudget = undefined as DesktopTaskBoardHostScheduleRunnerOptions['trackRoutineBudget'],
  existingTitle = undefined as string | undefined,
  titleError = undefined as Error | undefined,
} = {}) {
  const calls: Record<string, unknown[]> = { create: [], resume: [], followup: [], flush: [], dispose: [], stat: [], list: [], title: [], dispatch: [], open: [], close: [] }
  const events = replayedEvents ? [...replayedEvents] : persisted && !blankHistory ? [
      { seq: 4, type: 'turn/start', data: { turn: 1 } },
      ...(persistedPrompt
        ? [{
            seq: 5,
            type: 'user/message',
            data: {
              content: [{ type: 'text', text: input.task.prompt }],
              source: { kind: 'user' },
            },
          }]
        : []),
      { seq: persistedPrompt ? 6 : 5, type: 'turn/end', data: { turn: 1, reason } },
      ...(laterTurn ? [
        { seq: 7, type: 'turn/start', data: { turn: 2 } },
        { seq: 8, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Follow-up' }] } },
        { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'blocked' } } },
      ] : []),
  ] : []
  const session = { seq: (events.at(-1)?.seq ?? -1) + 1, events, header: { id: 'task-board-session-1', cwd: persistedCwd }, snapshotEvents: () => events }
  const queued = [...queuedMessages]
  const agent = {
    id: 'task-board-session-1',
    session,
    status: agentStatus,
    inbox: {
      nextTurn: queued, nextStep: queuedSteps,
      remove(id: string) {
        const index = queued.findIndex(message => message.id === id)
        if (index === -1) return false
        queued.splice(index, 1)
        return true
      },
    },
    whenIdle: async () => {},
    followup: (message: unknown) => {
      calls.dispatch.push('prompt')
      calls.followup.push(message)
      const turn = laterTurn ? 3 : persisted && !blankHistory ? 2 : 1
      session.events.push(
        { seq: session.seq++, type: 'turn/start', data: { turn } },
        ...(skipUserMessage ? [] : [{ seq: session.seq++, type: 'user/message', data: message }]),
        { seq: session.seq++, type: 'turn/end', data: { turn, reason } },
      )
    },
  }
  const runner = createDesktopTaskBoardHostScheduleRunner({
    agents: {
      list: () => [agent],
      get: () => finishExistingTurn ? {
        whenIdle: async () => {
          await Promise.resolve()
          session.events.push({ seq: session.seq++, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
        },
      } : undefined,
      create: async (options: unknown) => {
        calls.create.push(options)
        return { agent, dispose: async () => { calls.dispose.push(true) } }
      },
      resume: async (options: { setup: (ctx: unknown, agent: unknown) => { commit: () => void } }) => {
        calls.resume.push(options)
        options.setup({ on() {}, tools: { restrict() {}, guard() {} } }, agent).commit()
        if (recoverOnResume) createQueueRecoveryScheduler()(agent as never, 'idle')
        return { agent, dispose: async () => { calls.dispose.push(true) } }
      },
    } as never,
    defaultModel: { currentSelection: () => isModelConfigured() ? ({ provider: 'deepseek', model: 'deepseek-chat',
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(reasoningEffort) }),
    }) : ({ provider: '', model: '' }) } as never,
    sessions: { flush: async (value: unknown) => { calls.flush.push(value); return true } } as never,
    sessionPersistence: {
      stat: async (id: string) => {
        calls.stat.push(id)
        if (persistenceError !== undefined) throw persistenceError
        return persisted && id === session.header.id ? {
          header: session.header, formatStatus: migrationRequired ? 'migration-required' : 'current',
        } : undefined
      },
      open: async (id: string, access: string) => {
        calls.open.push({ id, access })
        return { header: session.header, inheritedEventCount: 0,
          read: async () => ({ events }), close: async () => { calls.close.push(id) },
        }
      },
      list: async () => {
        calls.list.push(true)
        return persisted ? [{ header: session.header }] : []
      },
    } as never,
    sessionQuery: {
      readSession: async () => ({
        session: session.header,
        inheritedEventCount: 0,
        events: session.events,
      }),
    } as never,
    getSessionTitle: () => ({
      get: () => existingTitle === undefined ? undefined : { title: existingTitle },
      rename: (session: { header: { id: string } }, title: string) => {
        calls.title.push({ sessionId: session.header.id, title })
        calls.dispatch.push('title')
        if (titleError !== undefined) throw titleError
        return { title }
      },
    } as never),
    workspaceRegistry: {
      get: () => workspace
        ? { path: projectRoot, status: async () => workspaceStatus }
        : undefined,
    } as never,
    personalWorkspace,
    preparePersonalPrompt,
    trackRoutineBudget,
    availableMemory,
    sampleCpuBusyRatio,
    canReviewOnDevice,
    now: () => 500,
    createSessionId: () => 'task-board-session-1',
  })
  return { calls, runner }
}

describe('Desktop Task Board Host scheduler runner', () => {
  it('allows local recap only with memory headroom and idle, empty agent queues', async () => {
    const enough = () => 512 * 1024 * 1024
    expect(await fixture({ availableMemory: enough }).runner.canReviewLocally()).toBe(true)
    expect(await fixture({ availableMemory: () => 32 * 1024 * 1024 }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ availableMemory: () => NaN }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ availableMemory: enough, agentStatus: 'running' }).runner.canReviewLocally()).toBe(false)
    const queued = createUserMessage({ content: [{ type: 'text', text: 'Queued fixture' }], source: { kind: 'user' } })
    expect(await fixture({ availableMemory: enough, queuedMessages: [queued] }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ availableMemory: enough, queuedSteps: [queued] }).runner.canReviewLocally()).toBe(false)
  })

  it('defers local recap at high measured CPU use and rechecks foreground activity when the sample finishes', async () => {
    const enough = () => 512 * 1024 * 1024
    expect(await fixture({ availableMemory: enough, sampleCpuBusyRatio: async () => 0.91 }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ availableMemory: enough, sampleCpuBusyRatio: async () => undefined }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ availableMemory: enough, sampleCpuBusyRatio: async () => 0.15 }).runner.canReviewLocally()).toBe(true)
    const queuedSteps: UserMessage[] = []
    const { runner } = fixture({
      availableMemory: enough, queuedSteps,
      sampleCpuBusyRatio: async () => {
        queuedSteps.push(createUserMessage({ content: [{ type: 'text', text: 'Foreground input' }], source: { kind: 'user' } }))
        return 0.15
      },
    })
    expect(await runner.canReviewLocally()).toBe(false)
  })

  it('does not sample CPU when the device denies review or its state is unavailable', async () => {
    let sampled = 0
    const preset = {
      availableMemory: () => 512 * 1024 * 1024,
      sampleCpuBusyRatio: async () => { sampled++; return 0.15 },
    }
    expect(await fixture({ ...preset, canReviewOnDevice: async () => false }).runner.canReviewLocally()).toBe(false)
    expect(await fixture({ ...preset, canReviewOnDevice: async () => { throw new Error('Device check disconnected') } })
      .runner.canReviewLocally()).toBe(false)
    expect(sampled).toBe(0)
  })

  it('rechecks the device after sampling, then gives newly queued foreground work priority', async () => {
    const queuedSteps: UserMessage[] = []
    let checks = 0
    const preset = { availableMemory: () => 512 * 1024 * 1024, queuedSteps }
    const lastCheckOnBattery = fixture({ ...preset, canReviewOnDevice: async () => ++checks === 1 })
    expect(await lastCheckOnBattery.runner.canReviewLocally()).toBe(false)
    expect(checks).toBe(2)

    const newForeground = fixture({
      ...preset,
      canReviewOnDevice: async () => {
        if (++checks === 4) {
          queuedSteps.push(createUserMessage({ content: [{ type: 'text', text: 'Foreground input' }], source: { kind: 'user' } }))
        }
        return true
      },
    })
    expect(await newForeground.runner.canReviewLocally()).toBe(false)
    expect(checks).toBe(4)
  })

  it('measures fresh busy time and rejects missing, reset and stalled system counters', async () => {
    const cpu = (user: number, idle: number) => ({ times: { user, idle, nice: 0, sys: 0, irq: 0 } })
    const before = [cpu(300, 1000), cpu(400, 1600)]
    const after = [cpu(325, 1075), cpu(475, 1625)]
    const between = async () => {}
    let ticks = [before, after]
    expect(await sampleMachineCpuBusyRatio(() => ticks.shift() ?? [], between)).toBe(0.5)
    for (const next of [[], before, [cpu(5, 9), after[1]!]]) {
      ticks = [before, next]
      expect(await sampleMachineCpuBusyRatio(() => ticks.shift() ?? [], between)).toBeUndefined()
    }
  })

  it('publishes and applies the same task-scoped ownership boundary before Host admission', async () => {
    const { runner } = fixture()
    expect(runner.taskOwnership).toEqual({
      requiresProject: true,
      requiresPrompt: true,
      supportedIsolationModes: ['shared-workspace'],
    })
    expect(await runner.canOwnTask({ task: input.task, project: input.project })).toBe(true)
    expect(await runner.canOwnTask({ task: input.task })).toBe(false)
    expect(await runner.canOwnTask({
      task: { prompt: input.task.prompt, isolationMode: 'git-worktree' },
      project: input.project,
    })).toBe(false)
    expect(await runner.canOwnTask({
      task: { prompt: input.task.prompt, isolationMode: 'inherit' },
      project: { workspaceId: 'workspace-1', defaultIsolation: 'git-worktree' },
    })).toBe(false)
    expect(await runner.canOwnTask({ task: { prompt: '   ' }, project: input.project })).toBe(false)
    expect(await fixture({ workspace: false }).runner.canOwnTask({ task: input.task, project: input.project })).toBe(false)
    expect(await fixture({ workspaceStatus: 'unavailable' }).runner.canOwnTask({ task: input.task, project: input.project })).toBe(false)
    expect(await fixture({ model: false }).runner.canOwnTask({ task: input.task, project: input.project })).toBe(false)
  })

  it('runs opted-in personal routines in the per-owner workspace without a project', async () => {
    const { calls, runner } = fixture({ personalWorkspace: async (owner?: string) => owner === 'local-owner'
      ? { id: 'routine-workspace', path: routinesRoot } : undefined })
    const task = { prompt: input.task.prompt, personalRoutineOwner: 'local-owner' }
    expect(await runner.canOwnTask({ task })).toBe(true)
    expect(await runner.canOwnTask({ task: { ...task, personalRoutineOwner: 'another-owner' } })).toBe(false)
    expect(await runner.canOwnTask({ task, project: input.project })).toBe(false)
    expect(await runner.run({ ...input, project: undefined, task })).toMatchObject({ outcome: 'succeeded', workspaceId: 'routine-workspace' })
    expect(calls.create).toEqual([expect.objectContaining({ meta: { cwd: routinesRoot } })])
  })

  it.each([false, true])('tracks a personal routine before submission and through disposal (resumed: %s)', async persisted => {
    const personalWorkspace = async () => ({ id: 'routine-workspace', path: projectRoot })
    const release = vi.fn(() => {
      expect(calls.flush).toHaveLength(1)
      expect(calls.dispose).toHaveLength(1)
    })
    const trackRoutineBudget = vi.fn(() => {
      expect(calls.followup).toEqual([])
      return release
    })
    const { calls, runner } = fixture({ personalWorkspace, trackRoutineBudget, persisted, blankHistory: true })
    const task = { ...input.task, personalRoutineOwner: 'local-owner' }

    expect(await runner.run({ ...input, task, project: undefined })).toMatchObject({ outcome: 'succeeded' })
    expect(calls.followup).toHaveLength(1)
    expect(trackRoutineBudget).toHaveBeenCalledExactlyOnceWith('local-owner', 'task-board-session-1', 'schedule-task-1')
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('blocks personal routine submission when accounting is unavailable and keeps project runs independent', async () => {
    const personalWorkspace = async () => ({ id: 'routine-workspace', path: routinesRoot })
    const trackRoutineBudget = vi.fn(() => undefined)
    const { calls, runner } = fixture({ personalWorkspace, trackRoutineBudget })
    const task = { ...input.task, personalRoutineOwner: 'local-owner' }

    expect(await runner.run({ ...input, task, project: undefined })).toMatchObject({
      outcome: 'failed', error: 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE',
    })
    expect(calls.create).toEqual([])
    expect(calls.followup).toEqual([])
    expect(await runner.run(input)).toMatchObject({ outcome: 'succeeded' })
    expect(calls.followup).toHaveLength(1)
    expect(trackRoutineBudget).toHaveBeenCalledTimes(1)
  })

  it('preserves the budget denial code when the SDK records a failed personal routine turn', async () => {
    const code = 'PERSONAL_ROUTINE_REQUEST_ALLOWANCE_EXHAUSTED'
    const { runner } = fixture({
      personalWorkspace: async () => ({ id: 'routine-workspace', path: routinesRoot }),
      trackRoutineBudget: () => () => {},
      reason: { kind: 'error', error: { code, message: 'Routine request allowance exhausted.' } },
    })
    const task = { ...input.task, personalRoutineOwner: 'local-owner' }
    expect(await runner.run({ ...input, task, project: undefined })).toMatchObject({
      outcome: 'failed', error: code, run: { fallbackReason: code },
    })
  })

  it('rejects a personal routine with a ledger project even when no Project object resolves', async () => {
    const { calls, runner } = fixture({ personalWorkspace: async () => ({ id: 'routine-workspace', path: routinesRoot }) })
    const task = { prompt: input.task.prompt, personalRoutineOwner: 'local-owner', projectId: 'removed-project' }
    const candidate = { ...input, project: undefined, task, run: { ...input.run, workspaceId: 'scheduled' } }

    expect(await runner.canOwnTask(candidate)).toBe(false)
    expect(await runner.run(candidate)).toMatchObject({ outcome: 'failed' })
    expect(calls.create).toEqual([])
  })

  it('uses a registered workspace and durable DSH session, then retains the canonical TaskRun key', async () => {
    const { calls, runner } = fixture()
    const result = await runner.run(input)

    expect(result).toMatchObject({
      kind: 'settled',
      outcome: 'succeeded',
      sessionId: 'task-board-session-1',
      workspaceId: 'workspace-1',
      run: {
        runId: 'schedule-task-1',
        resultStatus: 'awaiting-review',
        sessionId: 'task-board-session-1',
        runtimeProviderEvidence: { providerId: 'dsh-cli-provider-v1', sessionCwdVerified: true },
      },
    })
    expect(calls.create).toHaveLength(1)
    expect(calls.create[0]).toMatchObject({
      sessionId: 'task-board-session-1',
      meta: { cwd: projectRoot },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    expect(calls.followup[0]).toMatchObject({
      content: [{ type: 'text', text: 'Summarize the current workspace.' }],
      source: { kind: 'user' },
    })
    expect(calls.flush).toHaveLength(1)
    expect(calls.dispose).toHaveLength(1)
  })

  it('retains default reasoning effort in the route consumed by the official Agent model', async () => {
    const { calls, runner } = fixture({ reasoningEffort: 'high' })
    await runner.run(input)
    const { agentOptions } = calls.create[0] as { agentOptions: AgentOptions }
    const model = new AgentModel(() => ({ pending: null, lastUsed: null }), {} as never, agentOptions)
    expect(model.current()).toEqual({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' })
  })

  it('maps an aborted turn to cancellation and never executes unregistered workspaces', async () => {
    const cancelled = fixture({ reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(await cancelled.runner.run(input)).toMatchObject({ kind: 'settled', outcome: 'cancelled' })

    const unavailable = fixture({ workspace: false })
    expect(await unavailable.runner.run(input)).toMatchObject({
      kind: 'settled',
      outcome: 'failed',
      error: 'scheduled task workspace is no longer registered',
    })
    expect(unavailable.calls.create).toHaveLength(0)
  })

  it('settles the deterministic session from its completed history without publishing an Agent', async () => {
    const { calls, runner } = fixture({ persisted: true, persistedPrompt: true })
    const result = await runner.run(input)

    expect(result).toMatchObject({
      kind: 'settled',
      outcome: 'succeeded',
      sessionId: 'task-board-session-1',
      run: { runId: input.executionKey },
    })
    expect(calls.create).toHaveLength(0)
    expect(calls.resume).toEqual([])
    expect(calls.followup).toHaveLength(0)
    expect(calls.stat).toEqual(['task-board-session-1'])
    expect(calls.list).toEqual([])
  })

  it('reconciles an already completed schedule when the current default model was removed after admission', async () => {
    let modelAvailable = true
    const { calls, runner } = fixture({ persisted: true, persistedPrompt: true, isModelConfigured: () => modelAvailable })

    expect(await runner.canOwnTask(input)).toBe(true)
    modelAvailable = false
    expect(await runner.run(input)).toMatchObject({ outcome: 'succeeded', sessionId: 'task-board-session-1' })
    expect(calls.create).toEqual([])
    expect(calls.resume).toEqual([])
    expect(calls.followup).toEqual([])
  })

  it('observes only a terminal turn for the exact scheduled message using stored read access', async () => {
    const original = fixture()
    await original.runner.run(input)
    const session = createScheduledSessionFixture()
    session.append('turn/start', { turn: 1 })
    session.append('user/message', original.calls.followup[0] as UserMessage, { surfaceOp: 'append' })
    const unresolved = session.snapshotEvents().slice()
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const completedAt = 300
    const completed = session.snapshotEvents().map(event => ({ ...event, time: 100 + event.seq * 100 }))
    const fromStored = (options: Parameters<typeof fixture>[0] = {}) => fixture({
      persisted: true, replayedEvents: completed,
      isModelConfigured: () => { throw new Error('stored result should not consult the model') },
      ...options,
    })
    const { runner, calls } = fromStored()
    expect(await runner.observeSettled!(input)).toMatchObject({
      outcome: 'succeeded', sessionId: 'task-board-session-1', run: { finishedAt: completedAt },
    })
    expect(calls.open).toEqual([{ id: 'task-board-session-1', access: 'read' }])
    expect(calls.close).toEqual(['task-board-session-1'])
    expect([...calls.create, ...calls.resume, ...calls.followup, ...calls.flush]).toEqual([])
    expect(await fromStored().runner.run(input)).toMatchObject({ outcome: 'succeeded', run: { finishedAt: completedAt } })

    for (const options of [
      { replayedEvents: unresolved }, { persisted: false }, { migrationRequired: true }, { persistedCwd: resolve('other-workspace') },
    ]) {
      const unavailable = fromStored(options)
      expect(await unavailable.runner.observeSettled!(input)).toBeUndefined()
      expect([...unavailable.calls.create, ...unavailable.calls.resume, ...unavailable.calls.followup]).toEqual([])
    }
  })

  it('reconciles completed personal work without sending anything through a changed outbound policy', async () => {
    const personalWorkspace = async () => ({ id: 'profile-routines', path: projectRoot })
    const personal = { ...input, task: { ...input.task, personalRoutineOwner: 'owner-1' }, project: undefined }
    const initial = fixture({ personalWorkspace })
    await initial.runner.run(personal)
    const session = createScheduledSessionFixture()
    session.append('turn/start', { turn: 1 })
    session.append('user/message', initial.calls.followup[0] as UserMessage, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const policyChecks: string[] = []
    const restarted = fixture({ personalWorkspace, persisted: true, replayedEvents: session.snapshotEvents(),
      preparePersonalPrompt: (_selection, prompt) => { policyChecks.push(prompt); return undefined },
    })

    expect(await restarted.runner.run(personal)).toMatchObject({ outcome: 'succeeded', sessionId: 'task-board-session-1' })
    expect(policyChecks).toEqual([])
    expect(restarted.calls.followup).toEqual([])
    expect(restarted.calls.resume).toEqual([])
  })

  it('does not open or create a scheduled session when its storage lookup fails', async () => {
    const { calls, runner } = fixture({ persistenceError: new Error('session metadata unavailable') })

    expect(await runner.run(input)).toMatchObject({ outcome: 'failed', error: 'session metadata unavailable' })
    expect(calls.create).toEqual([])
    expect(calls.resume).toEqual([])
    expect(calls.followup).toEqual([])
  })

  it('sets the approved personal routine title before submitting the model prompt', async () => {
    const personalWorkspace = async () => ({ id: 'profile-routines', path: projectRoot })
    const { calls, runner } = fixture({ personalWorkspace })
    const personalTask = { ...input.task, personalRoutineOwner: 'owner-1', title: 'Morning summary' }

    expect(await runner.run({ ...input, task: personalTask, project: undefined })).toMatchObject({ outcome: 'succeeded' })
    expect(calls.title).toEqual([{ sessionId: 'task-board-session-1', title: 'Morning summary' }])
    expect(calls.dispatch).toEqual(['title', 'prompt'])
  })

  it('keeps a title already recorded for the stored personal routine session', async () => {
    const personalWorkspace = async () => ({ id: 'profile-routines', path: projectRoot })
    const { calls, runner } = fixture({ personalWorkspace, persisted: true, blankHistory: true, existingTitle: 'User rename' })
    const personalTask = { ...input.task, personalRoutineOwner: 'owner-1', title: 'Morning summary' }

    expect(await runner.run({ ...input, task: personalTask, project: undefined })).toMatchObject({ outcome: 'succeeded' })
    expect(calls.resume).toHaveLength(1)
    expect(calls.title).toEqual([])
    expect(calls.dispatch).toEqual(['prompt'])
  })

  it('still runs an approved personal routine if its optional title cannot be saved', async () => {
    const personalWorkspace = async () => ({ id: 'profile-routines', path: projectRoot })
    const { calls, runner } = fixture({ personalWorkspace, titleError: new Error('title service unavailable') })
    const personalTask = { ...input.task, personalRoutineOwner: 'owner-1', title: 'Morning summary' }

    expect(await runner.run({ ...input, task: personalTask, project: undefined })).toMatchObject({ outcome: 'succeeded' })
    expect(calls.dispatch).toEqual(['title', 'prompt'])
  })

  it('recovers the original scheduled turn after a prompt edit and a later manual turn', async () => {
    const first = fixture()
    await first.runner.run(input)
    const session = createScheduledSessionFixture()
    session.append('turn/start', { turn: 1 })
    session.append('user/message', first.calls.followup[0] as UserMessage, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Manual follow-up' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'blocked' } })
    const recorded: SessionEvent[] = JSON.parse(JSON.stringify(session.snapshotEvents()))
    const replayed = replayScheduledSessionFixture(session, recorded)
    const edited = { ...input, task: { prompt: 'Edited prompt for the next occurrence.' } }
    const resumed = fixture({ persisted: true, replayedEvents: replayed.snapshotEvents() })

    expect(await resumed.runner.run(edited)).toMatchObject({ outcome: 'succeeded', sessionId: 'task-board-session-1' })
    expect(resumed.calls.followup).toEqual([])
  })

  it('does not resend into a legacy session whose original prompt can no longer be matched', async () => {
    const { calls, runner } = fixture({ persisted: true, persistedPrompt: true })
    const edited = { ...input, task: { prompt: 'Edited legacy task.' } }

    expect(await runner.run(edited)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/cannot be associated/u) })
    expect(calls.followup).toEqual([])
  })

  it('settles the matching legacy turn before a later manual turn', async () => {
    const { calls, runner } = fixture({ persisted: true, persistedPrompt: true, laterTurn: true })

    expect(await runner.run(input)).toMatchObject({ outcome: 'succeeded' })
    expect(calls.followup).toEqual([])
  })

  it('does not enqueue a second attempt after a persisted turn closed before accepting a user message', async () => {
    const { calls, runner } = fixture({ persisted: true, reason: { kind: 'blocked' } })
    expect(await runner.run(input)).toMatchObject({ outcome: 'failed' })
    expect(calls.followup).toEqual([])
  })

  it('can submit into a persisted blank and identifies the slot independently of prompt text', async () => {
    const initial = fixture()
    await initial.runner.run(input)
    const blank = fixture({ persisted: true, blankHistory: true })
    await expect(blank.runner.run({ ...input, task: { prompt: 'Edited while still blank.' } })).resolves.toMatchObject({ outcome: 'succeeded' })
    expect(blank.calls.followup).toEqual([expect.objectContaining({
      id: (initial.calls.followup[0] as { id: string }).id,
      content: [{ type: 'text', text: 'Edited while still blank.' }],
    })])
  })

  it.each(['pending', 'cancelled'] as const)('recovers a %s durable inbox entry without replacing its message', async phase => {
    const initial = fixture()
    await initial.runner.run(input)
    const message = initial.calls.followup[0] as UserMessage
    const session = createScheduledSessionFixture()
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    if (phase === 'cancelled') session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' })
    const resumed = fixture({ persisted: true, replayedEvents: session.snapshotEvents(), queuedMessages: phase === 'pending' ? [message] : [], recoverOnResume: true })
    const result = await resumed.runner.run({ ...input, task: { prompt: 'Different prompt after restart.' } })
    expect(result.outcome).toBe(phase === 'pending' ? 'succeeded' : 'cancelled')
    expect(resumed.calls.followup).toEqual(phase === 'pending' ? [message] : [])
    expect(resumed.calls.create).toEqual([])
    expect(resumed.calls.resume).toEqual(phase === 'pending' ? [expect.objectContaining({
      resumeSessionId: 'task-board-session-1',
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })] : [])
  })

  it.each([false, true])('keeps a resumed session from dispatching into the old workspace (queued: %s)', async queued => {
    const initial = fixture()
    await initial.runner.run(input)
    const message = initial.calls.followup[0] as UserMessage
    const session = createScheduledSessionFixture()
    if (queued) session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    const resumed = fixture({
      persisted: true, persistedCwd: resolve('old-workspace'), replayedEvents: session.snapshotEvents(),
      queuedMessages: queued ? [message] : [], recoverOnResume: true,
    })
    expect(await resumed.runner.run(input)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/original workspace/u) })
    expect(resumed.calls.followup).toEqual([])
  })

  it('checks the queued personal prompt before the general idle recovery can send it', async () => {
    const personalWorkspace = async () => ({ id: 'routine-workspace', path: routinesRoot })
    const task = { ...input.task, personalRoutineOwner: 'local-owner' }
    const routine = { ...input, task, project: undefined, run: { ...input.run, workspaceId: 'scheduled' } }
    const initial = fixture({ personalWorkspace })
    await initial.runner.run(routine)
    const message = initial.calls.followup[0] as UserMessage
    const session = createScheduledSessionFixture()
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    const resumed = fixture({
      persisted: true, persistedCwd: routinesRoot, replayedEvents: session.snapshotEvents(),
      queuedMessages: [message], recoverOnResume: true, personalWorkspace,
      preparePersonalPrompt: (_selection, prompt) => prompt === task.prompt ? undefined : prompt,
    })
    const edited = { ...routine, task: { ...task, prompt: 'Updated personal routine.' } }
    expect(await resumed.runner.run(edited)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/outbound privacy policy/u) })
    expect(resumed.calls.followup).toEqual([])
  })

  it('settles a completed historical attempt in its original workspace without reopening the queue', async () => {
    const { calls, runner } = fixture({ persisted: true, persistedPrompt: true, persistedCwd: resolve('old-workspace') })
    const project = { ...input.project, workspaceId: 'new-workspace' }
    expect(await runner.run({ ...input, project })).toMatchObject({
      outcome: 'succeeded', workspaceId: input.run.workspaceId,
      run: { workspaceId: input.run.workspaceId, runtimeProviderEvidence: { sessionCwdVerified: false } },
    })
    expect(calls.resume).toEqual([])
  })

  it('awaits an active owner of the same scheduled session before settling its history', async () => {
    const initial = fixture()
    await initial.runner.run(input)
    const session = createScheduledSessionFixture()
    session.append('turn/start', { turn: 1 })
    session.append('user/message', initial.calls.followup[0] as UserMessage, { surfaceOp: 'append' })
    const { calls, runner } = fixture({ persisted: true, replayedEvents: session.snapshotEvents(), finishExistingTurn: true })
    expect(await runner.run(input)).toMatchObject({ outcome: 'succeeded' })
    expect(calls.resume).toEqual([])
    expect(calls.followup).toEqual([])
  })

  it('does not submit or dispose an apparently blank session with unrelated next-step input', async () => {
    const unrelated = createUserMessage({ content: [{ type: 'text', text: 'Manual draft' }], source: { kind: 'user' } })
    const session = createScheduledSessionFixture()
    session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [unrelated] })
    const { calls, runner } = fixture({ persisted: true, replayedEvents: session.snapshotEvents(), queuedSteps: [unrelated] })
    expect(await runner.run(input)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/pending input/u) })
    expect(calls.followup).toEqual([])
    expect(calls.dispose).toEqual([])
  })

  it('does not attribute a later legacy message to a first turn that ended without one', async () => {
    const session = createScheduledSessionFixture()
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } })
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: input.task.prompt }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const { runner, calls } = fixture({ persisted: true, replayedEvents: session.snapshotEvents() })
    expect(await runner.run(input)).toMatchObject({ outcome: 'failed' })
    expect(calls.followup).toEqual([])
  })

  it('does not report a completed turn as success when the new prompt was never recorded', async () => {
    const { runner } = fixture({ skipUserMessage: true })
    expect(await runner.run(input)).toMatchObject({ outcome: 'failed' })
  })

  it('fails safely rather than silently converting a Git Worktree task into a shared-directory run', async () => {
    const { calls, runner } = fixture()
    const result = await runner.run({
      ...input,
      task: { prompt: input.task.prompt, isolationMode: 'git-worktree' },
    })
    expect(result).toMatchObject({ kind: 'settled', outcome: 'failed' })
    expect(result.error).toMatch(/Worktree adapter/u)
    expect(calls.create).toHaveLength(0)
  })

  it('rejects automation-restricted providers in both eligibility and run', async () => {
    const restricted = createDesktopTaskBoardHostScheduleRunner({
      agents: {
        get: () => undefined,
        create: async () => { throw new Error('should not spawn') },
        resume: async () => { throw new Error('should not resume') },
      } as never,
      defaultModel: { currentSelection: () => ({ provider: 'antigravity-cli', model: 'gemini-pro' }) } as never,
      sessions: { flush: async () => true } as never,
      sessionPersistence: { stat: async () => undefined } as never,
      sessionQuery: { readSession: async () => ({ session: { id: 'x' }, inheritedEventCount: 0, events: [] }) } as never,
      workspaceRegistry: { get: () => ({ path: projectRoot, status: async () => 'ok' }) } as never,
    })
    expect(await restricted.canOwnTask({ task: input.task, project: input.project })).toBe(false)
    const result = await restricted.run(input)
    expect(result).toMatchObject({
      kind: 'settled',
      outcome: 'failed',
      error: 'provider "antigravity-cli" is not permitted for unattended background scheduling',
    })
  })
})
