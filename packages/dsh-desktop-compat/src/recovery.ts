import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

export const FRIENDLY_CANCELLED_MESSAGE = '当前执行已停止，排队消息将继续发送。'

const OBJECT_ABORT_MESSAGE = 'code run failed (abort): [object Object]'
const explicitlyManagedQueues = new WeakSet<Agent>()

/** The agent owner will validate and recover its own pending turns. */
export function manageQueuedTurnsExplicitly(agent: Agent): void {
  explicitlyManagedQueues.add(agent)
}

/** Wake an existing queue without emitting new discard and insertion events. */
export function recoverQueuedTurns(agent: Agent): boolean {
  if (agent.status !== 'idle') return false
  const queued = agent.inbox.nextTurn
  const candidate = queued.at(-1)
  if (candidate === undefined) return false
  if (typeof agent.wake === 'function') {
    agent.wake()
    return true
  }
  // Older drivers only wake through followup. Reinsert the tail to preserve FIFO.
  if (!agent.inbox.remove(candidate.id)) return false

  try {
    agent.followup(candidate)
  } catch (error) {
    const alreadyRestored = agent.inbox.nextTurn.some((message) => message.id === candidate.id)
    if (!alreadyRestored) agent.inbox.append('next-turn', candidate)
    throw error
  }
  return true
}

export type QueueMicrotask = (callback: () => void) => void

/** Remember only the current backlog. A failed pre-step can return a cloned
 * claim to the queue and emit idle again without admitting any user message. */
export function createQueueRecoveryScheduler(
  enqueue: QueueMicrotask = queueMicrotask,
  onError: (error: unknown) => void = () => undefined,
): (agent: Agent, status: AgentStatus) => void {
  const pending = new WeakMap<Agent, object>()
  const previous = new WeakMap<Agent, {
    hold: string
    checked?: ReadonlySet<string>
    through?: Agent['session']['seq']
  }>()

  return (agent, status) => {
    if (status !== 'idle') {
      pending.delete(agent)
      return
    }
    if (explicitlyManagedQueues.has(agent) || pending.has(agent)) return
    const ticket = {}
    pending.set(agent, ticket)
    const current = () => pending.get(agent) === ticket && agent.status === 'idle' && !explicitlyManagedQueues.has(agent)
    enqueue(async () => {
      try {
        if (!current()) return
        const { nextTurn, nextStep = [] } = agent.inbox
        const head = nextTurn[0]
        if (!head) {
          previous.delete(agent)
          return
        }
        // wake() also consumes steering and may run the entire remaining queue.
        const ids = new Set<string>([...nextTurn, ...nextStep].map(message => message.id))
        const prior = previous.get(agent)
        if (prior && ids.has(prior.hold)) return
        const { session } = agent
        let through = session?.seq
        if (typeof session?.readEvents === 'function') {
          const checked = prior?.checked
          let from = checked && [...ids].every(id => checked.has(id)) ? prior.through : undefined
          let restored: string | undefined
          // A background event can advance the cursor while the snapshot resolves.
          // Check the new tail once, without polling a continuously changing log.
          for (let pass = 0; pass < 2; pass++) {
            through = session.seq
            const events = await session.readEvents(from, through)
            if (!current() || agent.session !== session || agent.inbox.nextTurn !== nextTurn
              || agent.inbox.nextStep !== nextStep) return
            for (const event of events) {
              // A failed model switch puts the claim back before turn/end.
              // Waking it here would post the same summary again.
              if (event.type === 'turn/start') restored = undefined
              if (event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' && event.data.start === 0) {
                restored = event.data.inserted[0]?.id
              }
              let hold: string | undefined
              if (event.type === 'user/message') hold = event.data.id
              if (event.type === 'turn/end' && event.data.reason.kind === 'error'
                && event.data.reason.error?.code === 'MODEL_SWITCH_COMPACTION_FAILED') hold = restored
              if (hold === undefined || !ids.has(hold)) continue
              previous.set(agent, { hold })
              return
            }
            if (session.seq === through) break
            from = through
          }
          if (session.seq !== through) return
        }
        previous.set(agent, { hold: head.id, checked: ids, through })
        recoverQueuedTurns(agent)
      } catch (error) {
        onError(error)
      } finally {
        if (pending.get(agent) === ticket) pending.delete(agent)
      }
    })
  }
}

function isKnownObjectAbort(exec: ToolExecution, result: Readonly<ToolExecutionResult>): boolean {
  return exec.name === RUN_CODE_NAME
    && result.isError
    && result.error.info?.code === 'CODE_RUN_FAILED'
    && result.error.message.includes(OBJECT_ABORT_MESSAGE)
}

/** Replace only the malformed rc.6 user-cancel presentation. */
export function normalizeCancellationDecision(
  exec: ToolExecution,
  result: Readonly<ToolExecutionResult>,
  decision: PostToolDecision,
): PostToolDecision {
  if (!isKnownObjectAbort(exec, result)) return decision
  if (decision.kind !== 'accept' || 'value' in decision) return decision

  const content: ContentBlock[] = [{ type: 'text', text: FRIENDLY_CANCELLED_MESSAGE }]
  return { ...decision, content }
}
