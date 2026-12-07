import { Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'

export { createUserMessage, markAgentLoopRequest, type GenerateOptions, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm'
export { renderSkillContent } from '@deepseek-ai/dsh-skill'
export type { SessionEvent }

export function createScheduledSessionFixture() {
  return Session.create(SessionId('task-board-session-1'))
}

export function replayScheduledSessionFixture(session: Session, events: SessionEvent[]) {
  return Session.create(session.id, events, session.header)
}
