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
import { installModelSelection, type AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent, type SessionStore, type TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { WorkspaceId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

export interface DesktopScheduledTask {
  prompt: string
  personalRoutineOwner?: string
  isolationMode?: 'inherit' | 'shared-workspace' | 'git-worktree'
}

export interface DesktopScheduledProject {
  workspaceId: string
  defaultIsolation: 'shared-workspace' | 'git-worktree'
}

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

/** Structural counterpart of Task Board's serialized Host ownership boundary. */
export interface DesktopScheduledTaskOwnership {
  requiresProject: boolean
  supportsPersonalRoutines?: boolean
  requiresPrompt: boolean
  supportedIsolationModes: readonly ('shared-workspace' | 'git-worktree')[]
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
  outcome: 'succeeded' | 'failed' | 'cancelled'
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
  run(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult>
}

export interface DesktopTaskBoardHostScheduleRunnerOptions {
  agents: AgentRegistry
  defaultModel: AgentDefaultModelConfig
  sessions: SessionStore
  workspaceRegistry: WorkspaceRegistry
  /**
   * Present in the Desktop runtime. Listing before creation lets a narrow
   * crash-recovery retry resume the durable session for the same scheduler
   * slot rather than creating a second agent transcript.
   */
  sessionPersistence?: SessionPersistence
  sessionQuery: SessionQueryEngine
  /** Resolve only an authorized profile owner to the dedicated routine workspace. */
  personalWorkspace?: (owner: string) => Promise<{ id: string; path: string } | undefined>
  preparePersonalPrompt?: (selection: { provider: string; model: string }, prompt: string) => string | undefined
  now?: () => number
  createSessionId?: (executionKey: string) => string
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

function terminalReason(events: readonly SessionEvent[], firstSequence: number): TurnEndReason | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined || event.seq < firstSequence) continue
    if (event.type === 'turn/end') return event.data.reason
  }
  return undefined
}

function terminalOutcome(reason: TurnEndReason | undefined): DesktopScheduledRunResult['outcome'] {
  if (reason?.kind === 'completed') return 'succeeded'
  if (reason?.kind === 'aborted') return 'cancelled'
  return 'failed'
}

function hasScheduledPrompt(events: readonly SessionEvent[], prompt: string | undefined): boolean {
  return events.some((event) => {
    if (event.type !== 'user/message') return false
    const message = event.data
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return false
    const source = message.source
    const content = message.content
    if (
      source === null || typeof source !== 'object' || Array.isArray(source)
      || source.kind !== 'user'
      || !Array.isArray(content)
    ) return false
    return content.some((block) => (
      block !== null
      && typeof block === 'object'
      && !Array.isArray(block)
      && block.type === 'text'
      && typeof block.text === 'string'
      && (prompt === undefined || block.text === prompt)
    ))
  })
}

function failure(input: DesktopScheduledRunInput, error: string): DesktopScheduledRunResult {
  return {
    kind: 'settled',
    outcome: 'failed',
    error,
    workspaceId: input.project?.workspaceId ?? input.run.workspaceId,
  }
}

function completeRun(
  input: DesktopScheduledRunInput,
  sessionId: string,
  workspaceId: string,
  outcome: DesktopScheduledRunResult['outcome'],
  now: () => number,
  error?: string,
): DesktopScheduledRunReference {
  return {
    ...input.run,
    // The scheduler's slot key is the durable idempotency boundary. Never
    // replace it with the transient DSH session id.
    runId: input.executionKey,
    sessionId,
    workspaceId,
    finishedAt: now(),
    resultStatus: outcome === 'succeeded' ? 'awaiting-review' : outcome,
    runtimeProviderEvidence: PROVIDER_EVIDENCE,
    ...(error === undefined ? {} : { fallbackReason: error }),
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
  const digest = createHash('sha256').update(executionKey).digest('hex')
  return `task-board-${digest}`
}

/**
 * Checks every Desktop-only condition before the Host claims a schedule slot.
 * A false result is intentionally not an execution failure: the task remains
 * for the browser scheduler, which may have a different viable execution
 * path. Keep this in lockstep with the early guards in `run` below.
 */
const AUTOMATION_RESTRICTED_PROVIDERS = new Set(['antigravity-cli'])

async function canDesktopRunnerOwnTask(
  input: DesktopScheduledTaskEligibilityInput,
  options: DesktopTaskBoardHostScheduleRunnerOptions,
): Promise<boolean> {
  if (input.task.prompt.trim() === '') return false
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
  const isolation = task.isolationMode === 'inherit' || task.isolationMode === undefined
    ? project?.defaultIsolation ?? 'shared-workspace'
    : task.isolationMode
  if (isolation !== 'shared-workspace') return undefined
  if (task.personalRoutineOwner !== undefined) {
    return project === undefined ? options.personalWorkspace?.(task.personalRoutineOwner) : undefined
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
  const createSessionId = options.createSessionId ?? defaultSessionId

  return Object.freeze({
    provider: 'runtime-provider-host-job' as const,
    evidence: PROVIDER_EVIDENCE,
    taskOwnership: options.personalWorkspace === undefined ? DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP : Object.freeze({
      ...DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP,
      supportsPersonalRoutines: true,
    }),
    canOwnTask: (input: DesktopScheduledTaskEligibilityInput) => canDesktopRunnerOwnTask(input, options),
    async run(input: DesktopScheduledRunInput): Promise<DesktopScheduledRunResult> {
      const project = input.project
      const personal = input.task.personalRoutineOwner !== undefined
      if (!personal && project === undefined) {
        return failure(input, 'scheduled task has no registered Desktop project')
      }
      const isolation = input.task.isolationMode === 'inherit' || input.task.isolationMode === undefined
        ? project?.defaultIsolation ?? 'shared-workspace'
        : input.task.isolationMode
      if (isolation === 'git-worktree') {
        return failure(input, 'background scheduling requires a Runtime Provider Worktree adapter; this task requests git-worktree isolation')
      }
      const approvedPrompt = input.task.prompt.trim()
      if (approvedPrompt === '') return failure(input, 'scheduled task prompt is empty')

      if (!personal && options.workspaceRegistry.get(project!.workspaceId as WorkspaceId) === undefined) {
        return failure(input, 'scheduled task workspace is no longer registered')
      }
      const workspace = await resolveScheduledWorkspace(input, options)
      if (!workspace) return failure(input, personal ? 'personal routine workspace is unavailable' : 'scheduled task workspace directory is unavailable')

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

      let handle: Awaited<ReturnType<AgentRegistry['create']>> | undefined
      try {
        const sessionId = sessionIdForExecutionKey(input.executionKey, createSessionId)
        const agentOptions = {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        }
        const setup = (agentCtx: Parameters<NonNullable<Parameters<AgentRegistry['create']>[0]['setup']>>[0]) => {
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
        }
        const persisted = options.sessionPersistence === undefined
          ? false
          // sessionPersistence can arrive from the runtime's peer graph while
          // SessionId is branded by this package's graph. Compare the durable
          // wire value instead of coupling those private TypeScript brands.
          : (await options.sessionPersistence.list()).some(snapshot => String(snapshot.header.id) === String(sessionId))
        handle = persisted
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
        await agent.whenIdle()
        const firstSequence = agent.session.seq
        // A crash can happen after Agent Loop durably accepted the user
        // message, but before Task Board observed and persisted sessionId.
        // This recovery run owns the same SessionId, so never enqueue the
        // prompt a second time. SessionPersistence cold recovery supplies the
        // terminal boundary if the old process stopped mid-turn.
        const promptAlreadyAccepted = persisted
          && hasScheduledPrompt((await options.sessionQuery.readSession(agent.session.id)).events, personal ? undefined : prompt)
        if (!promptAlreadyAccepted) {
          agent.followup(createUserMessage({
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'user' },
          }))
          await agent.whenIdle()
        }
        await options.sessions.flush(agent.session)
        const reason = terminalReason(
          (await options.sessionQuery.readSession(agent.session.id)).events,
          promptAlreadyAccepted ? 0 : firstSequence,
        )
        const outcome = terminalOutcome(reason)
        const error = outcome === 'failed'
          ? reason?.kind === 'error'
            ? `${reason.error.code}: ${reason.error.message}`.slice(0, 500)
            : promptAlreadyAccepted
              ? `scheduled session was already accepted before recovery and ended with ${reason?.kind ?? 'no terminal outcome'}`
              : `scheduled turn ended with ${reason?.kind ?? 'no terminal outcome'}`
          : undefined
        return {
          kind: 'settled',
          outcome,
          ...(error === undefined ? {} : { error }),
          sessionId: agent.id,
          workspaceId: workspace.id,
          run: completeRun(input, agent.id, workspace.id, outcome, now, error),
        }
      } catch (error) {
        const message = boundedError(error)
        const sessionId = handle?.agent.id
        return {
          ...failure(input, message),
          ...(sessionId === undefined
            ? {}
            : {
                sessionId,
                run: completeRun(input, sessionId, workspace.id, 'failed', now, message),
              }),
        }
      } finally {
        // Flushing occurs before disposal. The durable transcript is therefore
        // available through DSH's normal session persistence without retaining
        // an idle Agent instance for every cron occurrence.
        await handle?.dispose().catch(() => {})
      }
    },
  })
}
