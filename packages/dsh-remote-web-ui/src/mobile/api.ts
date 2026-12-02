/**
 * Mobile-surface business API: the handful of host RPC methods the
 * simplified surface needs. Types come from the harness apiproxy contract
 * (type-only imports; the wire schemas stay in the bundle only through the
 * rpc/mux layers).
 */

import type {
  HistoryEntry,
  SessionModels,
  SessionProjectionsBlock,
  SessionSummary,
  WorkspaceView,
} from '../mobile-contract.ts'
import { callUnary, mintRpcId, RpcCallError } from './rpc.ts'
import type { WorkbenchService, WorkbenchSnapshot } from '../workbench/types.ts'
import { hasPromptReceipt } from './prompt-receipt.ts'
import type { MobileImage } from '../mobile-images.ts'

/** One session.list page. */
export interface SessionPage {
  items: SessionSummary[]
  /** Continuation cursor; undefined once the tail is reached. */
  nextCursor?: string
  hasMore: boolean
}

/** The session.create result (the id is the commit the caller navigates to). */
export interface CreatedSession {
  sessionId: string
  /** The composition the new session runs (echoed so the caller can label it). */
  agentPreset?: string
}

/** One history page (already bounded to whole messages by the host). */
export interface HistoryPage {
  events: HistoryEntry[]
  hasMore: boolean
  /**
   * Projection baseline riding the tail page (permissions select etc.);
   * absent when the deployment mounts no projection registry.
   */
  projections?: SessionProjectionsBlock
}

/** Read-only display preferences the plugin answers locally on `/m/api`. */
export interface MobilePreferences {
  /** Plain Enter sends the drafted prompt (false: Enter inserts a newline). */
  mobileEnterToSend: boolean
}

/** The workspace roster (session ids come back per workspace). */
export async function listWorkspaces(signal?: AbortSignal): Promise<WorkspaceView[]> {
  const { items } = await callUnary<{ items: WorkspaceView[] }>('workspace.list', {}, signal)
  return items
}

/** Read-only mobile display preferences (answered by the plugin, not the host proxy). */
export async function fetchMobilePreferences(): Promise<MobilePreferences> {
  return await callUnary<MobilePreferences>('mobile.preferences', {})
}

/** One session.list page; omit the cursor for the first page. */
export async function listSessions(cursor?: string): Promise<SessionPage> {
  return await callUnary<SessionPage>('session.list', cursor === undefined ? {} : { cursor })
}

/** Create a blank session in an already authorized workspace. */
export async function createSession(
  options: { workspaceId: string },
): Promise<CreatedSession> {
  return await callUnary<CreatedSession>('session.create', options)
}

/** One history window; omit beforeSeq for the tail page, pass a signal to abort. */
export async function history(
  sessionId: string,
  beforeSeq?: number,
  maxMessages = 30,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  return await callUnary<HistoryPage>('session.history', {
    sessionId,
    maxMessages,
    ...(beforeSeq !== undefined ? { beforeSeq } : {}),
  }, signal)
}

// Text never leaves this tab except through the authorized Host. An uncertain
// attempt keeps its identity until a Host receipt or durable event settles it.
const uncertain = new Map<string, { id: string; mode: 'queue' | 'steer' }>()
const active = new Map<string, Promise<void>>()

export function prompt(sessionId: string, text: string, mode: 'queue' | 'steer' = 'queue', images: readonly MobileImage[] = []): Promise<void> {
  const key = JSON.stringify([sessionId, text, images])
  const running = active.get(key)
  if (running) return running
  const previous = uncertain.get(key)
  const requestId = previous?.id ?? mintRpcId()
  const submit = async () => {
    if (previous !== undefined) {
      const tail = await history(sessionId, undefined, 12, AbortSignal.timeout(15_000))
      if (hasPromptReceipt(tail.events, requestId)) {
        uncertain.delete(key)
        return
      }
      if (previous.mode !== mode) throw new Error('Retry using the original send mode / 请以最初选择的方式重试')
    } else if (uncertain.size >= 64 || [...uncertain.keys()].reduce((sum, value) => sum + value.length, key.length) > 12 * 1024 * 1024) {
      throw new Error('Too many unconfirmed messages / 待确认的消息过多')
    }
    uncertain.set(key, { id: requestId, mode })
    const value = await callUnary<{ accepted: true }>('session.prompt', {
      sessionId, mode, content: [...(text ? [{ type: 'text', text }] : []), ...images],
    }, AbortSignal.timeout(30_000), requestId)
    if (value?.accepted !== true) throw new Error('Missing Host receipt / 缺少主机回执')
    uncertain.delete(key)
  }
  const promise = submit().finally(() => { active.delete(key) })
  active.set(key, promise)
  return promise
}

/** Send one slash command line (e.g. `/permission workspace-write`). */
export async function sendCommand(sessionId: string, line: string): Promise<unknown> {
  return await callUnary<unknown>('session.prompt', {
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: line }],
  })
}

/** Fresh advisory model directory for one session (current + groups + failures). */
export async function models(sessionId: string): Promise<SessionModels> {
  return await callUnary<SessionModels>('session.models', { sessionId })
}

/** Select the complete model selection (provider/model/reasoning effort) for a session. */
export async function selectModel(
  sessionId: string,
  selection: { provider: string; model: string; reasoningEffort?: string },
): Promise<{ selected: { provider: string; model: string; reasoningEffort?: string } }> {
  return await callUnary<{ selected: { provider: string; model: string; reasoningEffort?: string } }>('session.selectModel', {
    sessionId,
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
  })
}

/** Fetch one history page (tail by default) — thin wrapper so views share the call shape. */
export function loadHistory(sessionId: string, beforeSeq?: number, signal?: AbortSignal) {
  return history(sessionId, beforeSeq, undefined, signal)
}

export type ApprovalDetail = NonNullable<ReturnType<WorkbenchService['detail']>>
export type ApprovalDecision = Parameters<WorkbenchService['decide']>[1]

export function readActivity(cursor: string | undefined, signal: AbortSignal) {
  // The Host waits up to 25 seconds for changes. Bound silent network stalls
  // so useActivity can discard stale reviews and reconnect without a cursor.
  const deadline = AbortSignal.timeout(cursor === undefined ? 15_000 : 40_000)
  return callUnary<WorkbenchSnapshot | null>('workbench.read', { cursor }, AbortSignal.any([signal, deadline]))
}

/** The Host masks closed and inaccessible requests with the same response. */
export async function readApproval(requestId: string, sessionId: string, signal: AbortSignal): Promise<ApprovalDetail | null> {
  try {
    const detail = await callUnary<ApprovalDetail>('workbench.detail', { requestId }, signal)
    if (!detail || detail.sessionId !== sessionId || typeof detail.arguments !== 'string'
      || typeof detail.toolName !== 'string' || typeof detail.reviewId !== 'string' || !detail.reviewId) {
      throw new Error('Incomplete Host review')
    }
    return detail
  } catch (error) {
    if (error instanceof RpcCallError && error.error.code === 'not-found') return null
    throw error
  }
}

/** Only an authoritative confirmation can be displayed as a completed decision. */
export async function confirmApproval(requestId: string, decision: ApprovalDecision, reviewId: string, signal: AbortSignal) {
  return await callUnary<unknown>('workbench.decide', { requestId, decision, reviewId }, signal) === true
}
