import { Session, SessionId, type SessionEvent, type SessionEventInput, type TurnEndReason } from '@deepseek-ai/dsh-session'

export { Context } from '@deepseek-ai/cordis'
export {
  LlmAdapter, LlmRuntime, ToolCallId, createUserMessage, markAgentLoopRequest,
  type GenerateOptions, type StreamChunk, type TokenUsage, type UserMessage,
} from '@deepseek-ai/dsh-llm'
export { renderSkillContent } from '@deepseek-ai/dsh-skill'
export { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
export { Session, SessionId }
export type { SessionEvent, SessionEventInput, TurnEndReason }

export function createScheduledSessionFixture() {
  return Session.create(SessionId('task-board-session-1'))
}

export function replayScheduledSessionFixture(session: Session, events: SessionEvent[]) {
  return Session.create(session.id, events, session.header)
}
