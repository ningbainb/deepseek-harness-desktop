/**
 * Desktop-owned Task Board runner for the durable Host scheduler.
 *
 * It stays inside the public DSH Agent/Session/Workspace APIs: a scheduled
 * task can run only in a workspace already registered by DSH, produces a
 * normal durable session, and reports the canonical TaskRun key back to the
 * Task Board.  It deliberately does not manufacture an Electron-side shell
 * job or accept a renderer-supplied path.
 */

import { createHash } from 'node:crypto'
import { cpus, type CpuInfo } from 'node:os'
import { relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { installModelSelection, type Agent, type AgentRegistry, type AgentSetup } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { freezeMessage, MessageId, type LlmFailure, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent, type SessionHeader, type SessionStore, type TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { SessionTitleService } from '@deepseek-ai/dsh-session-title'
import type { WorkspaceId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { manageQueuedTurnsExplicitly, recoverQueuedTurns } from './recovery.ts'
import { isRoutineModelBudgetFailure, type TrackRoutineModelBudget } from './routine-model-budget.ts'
import {
  canHostSchedulerOwnTask,
  effectiveScheduledTaskIsolation,
  PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE,
  type HostSchedulerTaskOwnership,
  type ScheduledProject,
  type TaskExecutionOutcome,
  type ScheduledTask,
} from './task-scheduler-contract.ts'

export interface DesktopScheduledTask extends ScheduledTask {
  title?: string
}
export interface DesktopScheduledProject extends ScheduledProject {}
export interface DesktopScheduledTaskOwnership extends HostSchedulerTaskOwnership {}

export interface DesktopScheduledRunReference {
  runId: string
  workspaceId: string
  startedAt: number
  resultStatus: string
  runtimeProviderEvidence?: Record<string, unknown>
  sessionId?: string
  finishedAt?: number
  fallbackReason?: string
}

/** Structural counterpart of dsh-task-board's HostScheduledRunInput. */
export interface DesktopScheduledRunInput {
  task: DesktopScheduledTask
  project?: DesktopScheduledProject
  executionKey: string
  run: DesktopScheduledRunReference
}

/** Structural counterpart of Task Board's HostScheduledTaskEligibilityInput. */
export interface DesktopScheduledTaskEligibilityInput {
  task: DesktopScheduledTask
  project?: DesktopScheduledProject
}

export interface DesktopScheduledRunResult {
  kind: 'settled'
  outcome: TaskExecutionOutcome
  error?: string
  sessionId?: string
  workspaceId?: string
  run?: DesktopScheduledRunReference
}

export interface DesktopTaskBoardHostScheduleRunner {
  readonly provider: 'runtime-provider-host-job'
  readonly evidence: Record<string, unknown>
  readonly taskOwnership: DesktopScheduledTaskOwnership
  canOwnTask(input: DesktopScheduledTaskEligibilityInput): boolean | Promise<boolean>
  observeSettled?(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult | undefined>
  canReviewLocally(): Promise<boolean>
  run(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult>
}

export interface DesktopTaskBoardHostScheduleRunnerOptions {
  agents: AgentRegistry
  defaultModel: AgentDefaultModelConfig
  sessions: SessionStore
  workspaceRegistry: WorkspaceRegistry
  /**
   * Present in the Desktop runtime. Look up the deterministic session id
   * before creation so crash recovery can resume the same transcript.
   */
  sessionPersistence?: SessionPersistence
  sessionQuery: SessionQueryEngine
  getSessionTitle?: () => Pick<SessionTitleService, 'get' | 'rename'> | undefined
  /** Resolve only an authorized profile owner to the dedicated routine workspace. */
  personalWorkspace?: (owner: string) => Promise<{ id: string; path: string } | undefined>
  preparePersonalPrompt?: (selection: { provider: string; model: string }, prompt: string) => string | undefined
  trackRoutineBudget?: TrackRoutineModelBudget
  /** Optional budget tracker for non-personal project scheduled tasks (best-effort; never blocks when accounting is unavailable). */
  trackScheduledTaskBudget?: TrackRoutineModelBudget
  now?: () => number
  createSessionId?: (executionKey: string) => string
  availableMemory?: () => number
  sampleCpuBusyRatio?: () => Promise<number | undefined>
  canReviewOnDevice?: () => Promise<boolean>
}

// Headroom for the shared SQLite worker's 192 MiB old and 24 MiB young heaps.
const MIN_LOCAL_REVIEW_MEMORY = 256 * 1024 * 1024

const LOCAL_REVIEW_CPU_SAMPLE_MS = 250
const MAX_LOCAL_REVIEW_CPU_BUSY_RATIO = 0.75

function busyCpuTicks(times: CpuInfo['times']): number {
  return times.user + times.nice + times.sys + times.irq
}

export async function sampleMachineCpuBusyRatio(
  readCpus: () => ReadonlyArray<Pick<CpuInfo, 'times'>> = cpus,
  betweenSamples: () => Promise<void> = () => sleep(LOCAL_REVIEW_CPU_SAMPLE_MS),
): Promise<number | undefined> {
  const before = readCpus()
  if (before.length === 0) return undefined
  await betweenSamples()
  const after = readCpus()
  if (after.length !== before.length) return undefined
  let busy = 0
  let idle = 0
  for (let index = 0; index < before.length; index += 1) {
    const previous = before[index]!.times
    const current = after[index]!.times
    const busyDelta = busyCpuTicks(current) - busyCpuTicks(previous)
    const idleDelta = current.idle - previous.idle
    if (!Number.isFinite(busyDelta) || !Number.isFinite(idleDelta) || busyDelta < 0 || idleDelta < 0) return undefined
    busy += busyDelta
    idle += idleDelta
  }
  const total = busy + idle
  return total > 0 ? busy / total : undefined
}

const PROVIDER_EVIDENCE = Object.freeze({
  providerId: 'dsh-cli-provider-v1',
  supportStatus: 'known-good',
  capabilities: [
    { id: 'host-schedule', status: 'available' },
    { id: 'workspace.register', status: 'available' },
    { id: 'session.create', status: 'available' },
    { id: 'session.observe', status: 'available' },
  ],
  registerWorkspace: 'available',
  createSession: 'available',
  sessionObserve: 'available',
  sessionCwdVerified: true,
  note: 'Desktop background scheduler runs through a registered DSH workspace and durable session.',
})

/**
 * Desktop's runner owns only project-backed shared-workspace tasks. The
 * Task Board publishes this shape to browsers and combines it with the live
 * preflight below before a Host lease or TaskRun is created.
 */
export const DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP = Object.freeze({
  requiresProject: true,
  requiresPrompt: true,
  supportedIsolationModes: ['shared-workspace'] as const,
} satisfies DesktopScheduledTaskOwnership)

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, 500) || 'scheduled task failed'
}

function terminalOutcome(reason: TurnEndReason | undefined): DesktopScheduledRunResult['outcome'] {
  if (reason?.kind === 'completed') return 'succeeded'
  if (reason?.kind === 'aborted') return 'cancelled'
  return 'failed'
}

const SCHEDULED_MESSAGE_PREFIX = 'task-board-scheduled-message-'

interface ScheduledSubmission {
  seq: number
  turn?: number
}

type LegacySubmission = { prompt?: string }

function isLegacySubmission(message: UserMessage, legacy: LegacySubmission): boolean {
  return !message.id?.startsWith(SCHEDULED_MESSAGE_PREFIX) && Array.isArray(message.content)
    && message.content.some(block => block?.type === 'text' && typeof block.text === 'string'
      && (legacy.prompt === undefined || block.text === legacy.prompt))
}

function findScheduledSubmission(
  events: readonly SessionEvent[],
  messageId: MessageId,
  legacy?: LegacySubmission,
): ScheduledSubmission | 'unidentified' | undefined {
  let turn: number | undefined
  let firstTurn: number | undefined
  let observedTurn = false
  let firstUserSubmission: ScheduledSubmission | 'unidentified' | undefined
  for (const event of events) {
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      observedTurn = true
      if (event.type === 'turn/start') {
        turn = event.data.turn
        firstTurn ??= turn
      }
      else if (event.data.turn === turn) turn = undefined
      continue
    }
    if (event.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    const submission = { seq: event.seq, turn }
    if (event.data.id === messageId) return submission
    if (legacy !== undefined && firstUserSubmission === undefined && turn === firstTurn) {
      firstUserSubmission = isLegacySubmission(event.data, legacy) ? submission : 'unidentified'
    }
  }
  // An attempted turn can close before the SDK records its user message.
  return firstUserSubmission ?? (legacy !== undefined && observedTurn ? 'unidentified' : undefined)
}

type InboxAttempt =
  | { kind: 'queued'; id: MessageId; index: number }
  | { kind: 'claimed'; id: MessageId; submission: ScheduledSubmission }
  | { kind: 'cancelled' | 'unidentified' }

function observeScheduledInbox(events: readonly SessionEvent[], messageId: MessageId, legacy: LegacySubmission): InboxAttempt | undefined {
  let firstQueued: UserMessage | undefined
  let turnStarted = false
  for (const event of events) {
    if (event.type === 'turn/start' || event.type === 'turn/end') turnStarted = true
    if (event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-turn') continue
    if (event.data.inserted.some(message => message.id === messageId)) {
      return observeInboxMessage(events, messageId)
    }
    if (!turnStarted) firstQueued ??= event.data.inserted.find(message => message.source.kind === 'user')
  }
  if (firstQueued === undefined) return undefined
  return isLegacySubmission(firstQueued, legacy) ? observeInboxMessage(events, firstQueued.id) : { kind: 'unidentified' }
}

/** Follow only the selected message's position through the SDK's durable inbox splice log. */
function observeInboxMessage(events: readonly SessionEvent[], id: MessageId): InboxAttempt | undefined {
  let turn: number | undefined
  let attempt: InboxAttempt | undefined
  for (const event of events) {
    if (event.type === 'turn/start') turn = event.data.turn
    if (event.type === 'turn/end' && event.data.turn === turn) turn = undefined
    if (event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-turn') continue
    const { start, removedCount = 0, inserted, outcome } = event.data
    if (attempt?.kind === 'queued' && attempt.index >= start) {
      if (attempt.index >= start + removedCount) {
        attempt.index += inserted.length - removedCount
      } else if (inserted.length !== 0) {
        attempt = { kind: 'unidentified' }
      } else if (outcome === 'canceled') {
        attempt = { kind: 'cancelled' }
      } else {
        attempt = { kind: 'claimed', id, submission: { seq: event.seq, turn } }
      }
    }
    const index = inserted.findIndex(message => message.id === id)
    if (index !== -1) attempt = { kind: 'queued', id, index: start + index }
  }
  return attempt
}

function submittedTurnEnd(events: readonly SessionEvent[], submission: ScheduledSubmission): SessionEvent<'turn/end'> | undefined {
  for (const event of events) {
    if (event.seq <= submission.seq || event.type !== 'turn/end') continue
    if (submission.turn === undefined || event.data.turn === submission.turn) return event
  }
  return undefined
}

function failure(input: DesktopScheduledRunInput, error: string): DesktopScheduledRunResult {
  return {
    kind: 'settled',
    outcome: 'failed',
    error,
    workspaceId: input.run.workspaceId,
  }
}

function completeRun(
  input: DesktopScheduledRunInput,
  sessionId: string,
  workspaceId: string,
  outcome: DesktopScheduledRunResult['outcome'],
  finishedAt: number,
  error?: string,
  sessionCwdVerified = true,
): DesktopScheduledRunReference {
  return {
    ...input.run,
    // The scheduler's slot key is the durable idempotency boundary. Never
    // replace it with the transient DSH session id.
    runId: input.executionKey,
    sessionId,
    workspaceId,
    finishedAt,
    resultStatus: outcome === 'succeeded' ? 'awaiting-review' : outcome,
    runtimeProviderEvidence: sessionCwdVerified ? PROVIDER_EVIDENCE : { ...PROVIDER_EVIDENCE, sessionCwdVerified },
    ...(error === undefined ? {} : { fallbackReason: error }),
  }
}

function formatTurnError(input: DesktopScheduledRunInput, failure: LlmFailure): string {
  return input.task.personalRoutineOwner !== undefined && isRoutineModelBudgetFailure(failure.code)
    ? failure.code
    : `${failure.code}: ${failure.message}`.slice(0, 500)
}

function settleTurn(
  input: DesktopScheduledRunInput,
  sessionId: string,
  workspaceId: string,
  now: () => number,
  terminal: SessionEvent<'turn/end'> | undefined,
  state: 'submitted' | 'unrecorded' | 'cancelled',
  sessionCwdVerified = true,
): DesktopScheduledRunResult {
  const reason = terminal?.data.reason
  const observedAt = Math.max(input.run.startedAt, now())
  const finishedAt = terminal && Number.isSafeInteger(terminal.time) && terminal.time >= input.run.startedAt && terminal.time <= observedAt
    ? terminal.time
    : observedAt
  const outcome = state === 'cancelled' ? 'cancelled'
    : state === 'unrecorded' && reason?.kind === 'completed' ? 'failed' : terminalOutcome(reason)
  const error = outcome !== 'failed' ? undefined
    : reason?.kind === 'error' ? formatTurnError(input, reason.error)
    : reason?.kind === 'completed' ? 'scheduled turn ended without recording its user message'
    : `scheduled turn ended with ${reason?.kind ?? 'no terminal outcome'}`
  return {
    kind: 'settled', outcome, sessionId, workspaceId,
    ...(error === undefined ? {} : { error }),
    run: completeRun(input, sessionId, workspaceId, outcome, finishedAt, error, sessionCwdVerified),
  }
}

function sessionIdForExecutionKey(
  executionKey: string,
  createSessionId: (executionKey: string) => string,
): SessionId {
  const value = createSessionId(executionKey).trim()
  if (value === '') throw new Error('scheduled task session id is empty')
  return SessionId(value)
}

function defaultSessionId(executionKey: string): string {
  // Task Board uses executionKey as the durable idempotency boundary. Hash it
  // into a filesystem-safe SessionId so the exact same crash-recovery slot
  // resumes one transcript without leaking task text into a path or log name.
  return `task-board-${executionDigest(executionKey)}`
}

function executionDigest(executionKey: string): string {
  return createHash('sha256').update(executionKey).digest('hex')
}

/**
 * Checks every Desktop-only condition before the Host claims a schedule slot.
 * A false result is intentionally not an execution failure: the task remains
 * for the browser scheduler, which may have a different viable execution
 * path. Workspace and model availability are live Desktop facts.
 */
const AUTOMATION_RESTRICTED_PROVIDERS = new Set(['antigravity-cli'])

async function canDesktopRunnerOwnTask(
  input: DesktopScheduledTaskEligibilityInput,
  ownership: DesktopScheduledTaskOwnership,
  options: DesktopTaskBoardHostScheduleRunnerOptions,
): Promise<boolean> {
  if (!canHostSchedulerOwnTask(ownership, input.task, input.project)) return false
  if (await resolveScheduledWorkspace(input, options) === undefined) return false
  const selection = options.defaultModel.currentSelection()
  const provider = selection.provider.trim()
  return provider !== '' && selection.model.trim() !== '' && !AUTOMATION_RESTRICTED_PROVIDERS.has(provider)
}

async function resolveScheduledWorkspace(
  input: DesktopScheduledTaskEligibilityInput,
  options: DesktopTaskBoardHostScheduleRunnerOptions,
): Promise<{ id: string; path: string } | undefined> {
  const { project, task } = input
  if (task.personalRoutineOwner !== undefined) {
    return options.personalWorkspace?.(task.personalRoutineOwner)
  }
  if (project === undefined) return undefined
  const workspace = options.workspaceRegistry.get(project.workspaceId as WorkspaceId)
  return workspace !== undefined && await workspace.status() === 'ok'
    ? { id: project.workspaceId, path: workspace.path }
    : undefined
}

/**
 * Build a real Host runner. Callers should expose it only after the user has
 * explicitly enabled Desktop background automation; the Task Board otherwise
 * keeps its browser scheduler active.
 */
export function createDesktopTaskBoardHostScheduleRunner(
  options: DesktopTaskBoardHostScheduleRunnerOptions,
): DesktopTaskBoardHostScheduleRunner {
  const now = options.now ?? Date.now
  const availableMemory = options.availableMemory ?? (() => process.availableMemory())
  const sampleCpuBusyRatio = options.sampleCpuBusyRatio ?? sampleMachineCpuBusyRatio
  const canReviewOnDevice = options.canReviewOnDevice ?? (() => Promise.resolve(true))
  const readDevicePermission = async () => {
    try { return await canReviewOnDevice() === true } catch { return false }
  }
  const canReviewWithoutForegroundPressure = () => {
    const freeBytes = availableMemory()
    if (!Number.isFinite(freeBytes) || freeBytes < MIN_LOCAL_REVIEW_MEMORY) return false
    return options.agents.list().every(agent => agent.status === 'idle' && agent.inbox.nextStep.length === 0 && agent.inbox.nextTurn.length === 0)
  }
  const createSessionId = options.createSessionId ?? defaultSessionId
  const taskOwnership = options.personalWorkspace === undefined ? DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP : Object.freeze({
    ...DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP,
    supportsPersonalRoutines: true,
  })

  return Object.freeze({
    provider: 'runtime-provider-host-job' as const,
    evidence: PROVIDER_EVIDENCE,
    taskOwnership,
    canOwnTask: (input: DesktopScheduledTaskEligibilityInput) => canDesktopRunnerOwnTask(input, taskOwnership, options),
    async observeSettled(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult | undefined> {
      const persistence = options.sessionPersistence
      if (!persistence || !canHostSchedulerOwnTask(taskOwnership, input.task, input.project)) return undefined
      const workspace = await resolveScheduledWorkspace(input, options)
      if (!workspace || (input.task.personalRoutineOwner === undefined && input.run.workspaceId !== workspace.id)) return undefined
      const sessionId = sessionIdForExecutionKey(input.executionKey, createSessionId)
      const isOriginalSession = (header: SessionHeader) => header.id === sessionId && !header.isSeeded
        && header.cwd !== undefined && relative(header.cwd, workspace.path) === ''
      const stored = await persistence.stat(sessionId)
      // A legacy read may trigger storage migration. Recovery here only observes the current format.
      if (stored?.formatStatus !== 'current' || !isOriginalSession(stored.header)) return undefined
      const handle = await persistence.open(sessionId, 'read')
      try {
        if (!isOriginalSession(handle.header) || handle.inheritedEventCount !== 0) return undefined
        const { events } = await handle.read()
        const messageId = MessageId(SCHEDULED_MESSAGE_PREFIX + executionDigest(input.executionKey))
        const submission = findScheduledSubmission(events, messageId)
        if (typeof submission !== 'object' || submission.turn === undefined) return undefined
        const terminal = submittedTurnEnd(events, submission)
        if (terminal === undefined || terminal.data.reason.kind === 'interrupted' || terminal.data.reason.kind === 'forked') return undefined
        const current = await resolveScheduledWorkspace(input, options)
        if (current?.id !== workspace.id || relative(current.path, workspace.path) !== '') return undefined
        return settleTurn(input, sessionId, workspace.id, now, terminal, 'submitted')
      } finally {
        await handle.close()
      }
    },
    async canReviewLocally() {
      if (!canReviewWithoutForegroundPressure() || !await readDevicePermission()) return false
      if (!canReviewWithoutForegroundPressure()) return false
      const busyRatio = await sampleCpuBusyRatio().catch(() => undefined)
      return busyRatio !== undefined && busyRatio >= 0 && busyRatio <= MAX_LOCAL_REVIEW_CPU_BUSY_RATIO
        && canReviewWithoutForegroundPressure() && await readDevicePermission() && canReviewWithoutForegroundPressure()
    },
    async run(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult> {
      const project = input.project
      const personalOwner = input.task.personalRoutineOwner
      const personal = personalOwner !== undefined
      const approvedPrompt = input.task.prompt.trim()
      if (!canHostSchedulerOwnTask(taskOwnership, input.task, project)) {
        if (!personal && project === undefined) return failure(input, 'scheduled task has no registered Desktop project')
        if (effectiveScheduledTaskIsolation(input.task, project) === 'git-worktree') {
          return failure(input, 'background scheduling requires a Runtime Provider Worktree adapter; this task requests git-worktree isolation')
        }
        if (approvedPrompt === '') return failure(input, 'scheduled task prompt is empty')
        return failure(input, personal ? 'personal routine workspace is unavailable' : 'scheduled task isolation mode is unsupported')
      }

      if (!personal && options.workspaceRegistry.get(project!.workspaceId as WorkspaceId) === undefined) {
        return failure(input, 'scheduled task workspace is no longer registered')
      }
      const workspace = await resolveScheduledWorkspace(input, options)
      if (!workspace) return failure(input, personal ? 'personal routine workspace is unavailable' : 'scheduled task workspace directory is unavailable')

      let handle: Awaited<ReturnType<AgentRegistry['create']>> | undefined
      let savedSession: SessionId | undefined
      let releaseRoutineBudget: (() => void) | undefined
      try {
        const sessionId = sessionIdForExecutionKey(input.executionKey, createSessionId)
        const messageId = MessageId(SCHEDULED_MESSAGE_PREFIX + executionDigest(input.executionKey))
        // Completed or cancelled work settles from the log without reclaiming
        // an Agent handle or changing unrelated pending messages on disposal.
        const persisted = (await options.sessionPersistence?.stat(sessionId)) !== undefined
        const existing = options.agents.get(sessionId)
        // The query prefers live history. Let an existing owner finish its round before reading the outcome.
        await existing?.whenIdle()
        const previous = persisted || existing !== undefined ? await options.sessionQuery.readSession(sessionId) : undefined
        let queuedId: MessageId | undefined
        if (previous) {
          savedSession = sessionId
          const legacy = { prompt: personal ? undefined : approvedPrompt }
          const submission = findScheduledSubmission(previous.events, messageId, legacy)
          const inbox = typeof submission === 'object' ? undefined : observeScheduledInbox(previous.events, messageId, legacy)
          const cwd = previous.session.cwd
          const sameCwd = cwd !== undefined && relative(cwd, workspace.path) === ''
          const originalWorkspaceId = personal && sameCwd ? workspace.id : input.run.workspaceId
          const sameWorkspace = sameCwd && originalWorkspaceId === workspace.id
          if (typeof submission === 'object') {
            return settleTurn(input, sessionId, originalWorkspaceId, now, submittedTurnEnd(previous.events, submission), 'submitted', sameWorkspace)
          }
          if (inbox?.kind === 'cancelled' || inbox?.kind === 'claimed') {
            const terminal = inbox.kind === 'claimed' ? submittedTurnEnd(previous.events, inbox.submission) : undefined
            return settleTurn(input, sessionId, originalWorkspaceId, now, terminal, inbox.kind === 'cancelled' ? 'cancelled' : 'unrecorded', sameWorkspace)
          }
          if (inbox?.kind === 'unidentified' || (inbox === undefined && submission === 'unidentified')) {
            throw new Error('existing scheduled session contains a submission that cannot be associated with this execution')
          }
          if (options.agents.get(sessionId)) throw new Error('scheduled session already has a live owner')
          if (!sameWorkspace) throw new Error('scheduled task is no longer configured for its original workspace')
          queuedId = inbox?.kind === 'queued' ? inbox.id : undefined
        }
        // A historical result above uses local evidence. Current model
        // availability and outbound policy govern the next submission.
        const selection = options.defaultModel.currentSelection()
        const provider = selection.provider.trim()
        if (provider === '' || selection.model.trim() === '') {
          return failure(input, 'no default DSH model is configured for background automation')
        }
        if (AUTOMATION_RESTRICTED_PROVIDERS.has(provider)) {
          return failure(input, `provider "${provider}" is not permitted for unattended background scheduling`)
        }
        const prompt = personal && options.preparePersonalPrompt !== undefined
          ? options.preparePersonalPrompt(selection, approvedPrompt)
          : approvedPrompt
        if (prompt === undefined) return failure(input, 'personal routine prompt was blocked by the outbound privacy policy')
        if (personalOwner !== undefined && options.trackRoutineBudget !== undefined) {
          try { releaseRoutineBudget = options.trackRoutineBudget(personalOwner, sessionId, input.executionKey) } catch { /* Accounting is unavailable. */ }
          if (releaseRoutineBudget === undefined) throw new Error(PERSONAL_ROUTINE_REQUEST_ALLOWANCE_UNAVAILABLE)
        } else if (personalOwner === undefined && options.trackScheduledTaskBudget !== undefined) {
          try { releaseRoutineBudget = options.trackScheduledTaskBudget('scheduled-task', sessionId, input.executionKey) } catch { /* Accounting is unavailable. */ }
        }

        const agentOptions = {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        }
        const assertReadyToSubmit = (agent: Agent) => {
          if (agent.status !== 'idle') throw new Error('scheduled session is not idle')
          if (previous) {
            const expectedSeq = (previous.events.at(-1)?.seq ?? -1) + 1
            if (agent.session.seq !== expectedSeq || agent.session.header.cwd !== previous.session.cwd) {
              throw new Error('scheduled session changed during recovery')
            }
          }
          const { nextStep, nextTurn } = agent.inbox
          const [queued] = nextTurn
          if (nextStep.length !== 0 || nextTurn.length !== (queuedId === undefined ? 0 : 1) || queued?.id !== queuedId) {
            throw new Error('existing scheduled session contains other pending input')
          }
          if (queued && personal && options.preparePersonalPrompt !== undefined) {
            const [block] = queued.content
            if (queued.content.length !== 1 || block?.type !== 'text'
              || options.preparePersonalPrompt(selection, block.text) !== block.text) {
              throw new Error('queued personal routine prompt no longer passes the outbound privacy policy')
            }
          }
        }
        const setup: AgentSetup = (agentCtx, agent) => {
          manageQueuedTurnsExplicitly(agent)
          // Agent setup is composition-only. The Agent scope owns the
          // selection listeners and unwinds them with the handle lifecycle.
          // The SDK owns durable selection; agentOptions supplies the route.
          installModelSelection(agentCtx)
          if (personal) {
            const reason = 'Personal routines can generate text and cannot run tools.'
            agentCtx.tools.restrict({ allow: [] })
            agentCtx.tools.guard(() => reason)
            agentCtx.on('tools/pre-execute', async () => ({ kind: 'deny', reason }), { prepend: true })
          }
          if (releaseRoutineBudget !== undefined) {
            // A provider's always-retry policy must stop at an accounting denial.
            agentCtx.on('agent/request-error', async ({ failure }, next) =>
              isRoutineModelBudgetFailure(failure.code) ? undefined : next(), { prepend: true })
          }
          // Reject before publication so the SDK can unwind with the original inbox intact.
          return { commit: () => assertReadyToSubmit(agent) }
        }
        handle = previous
          ? await options.agents.resume({
              resumeSessionId: sessionId,
              agentOptions,
              setup,
            })
          : await options.agents.create({
              sessionId,
              meta: { cwd: workspace.path },
              agentOptions,
              setup,
            })
        const { agent } = handle
        assertReadyToSubmit(agent)
        const title = personal ? input.task.title?.trim() : undefined
        if (title) {
          try {
            const titleService = options.getSessionTitle?.()
            if (titleService && titleService.get(agent.session) === undefined) titleService.rename(agent.session, title)
          } catch {
            // An unavailable title must not prevent the approved work from running.
          }
        }
        const firstSequence = agent.session.seq
        if (queuedId !== undefined) {
          if (!recoverQueuedTurns(agent)) throw new Error('scheduled session could not resume its queued prompt')
        } else {
          agent.followup(freezeMessage({
            id: messageId,
            role: 'user',
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'user' },
          }))
        }
        await agent.whenIdle()
        await options.sessions.flush(agent.session)
        const { events } = await options.sessionQuery.readSession(agent.session.id)
        const submittedId = queuedId ?? messageId
        const observed = findScheduledSubmission(events, submittedId)
        const submission = typeof observed === 'object' ? observed : undefined
        const inbox = submission === undefined ? observeInboxMessage(events, submittedId) : undefined
        const boundary = submission ?? (inbox?.kind === 'claimed' ? inbox.submission : { seq: firstSequence - 1 })
        const terminal = submittedTurnEnd(events, boundary)
        return settleTurn(input, agent.id, workspace.id, now, terminal,
          inbox?.kind === 'cancelled' ? 'cancelled' : submission === undefined ? 'unrecorded' : 'submitted')
      } catch (error) {
        const message = boundedError(error)
        const sessionId = handle?.agent.id ?? savedSession
        const workspaceId = handle === undefined ? input.run.workspaceId : workspace.id
        return {
          ...failure(input, message),
          ...(sessionId === undefined
            ? {}
            : {
                sessionId, workspaceId,
                run: completeRun(input, sessionId, workspaceId, 'failed', Math.max(input.run.startedAt, now()), message, handle !== undefined),
              }),
        }
      } finally {
        // Flushing occurs before disposal. The durable transcript is therefore
        // available through DSH's normal session persistence without retaining
        // an idle Agent instance for every cron occurrence.
        await handle?.dispose().catch(() => {})
        releaseRoutineBudget?.()
      }
    },
  })
}
