import { afterAll } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, SessionId, type SessionEvent, type SessionEventInput, type SessionHeader, type TurnEndReason } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService, type ReadonlySessionData, type SessionData, type SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import { Session as SdkSession } from '@deepseek-ai/dsh-session-store'

export { Context, SdkSession }
export { createScope } from '@deepseek-ai/dsh-scope'
export { SessionProjectionCache, type CheckpointRecord } from '@deepseek-ai/dsh-session-projection-cache'
export { titleProjectionDefinition } from '@deepseek-ai/dsh-session-title'
export type { ReadonlySessionData, SessionData }
export type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
export {
  LlmAdapter, LlmError, LlmRuntime, ToolCallId, createUserMessage, isAgentLoopRequest, markAgentLoopRequest,
  type GenerateOptions, type StreamChunk, type TokenUsage, type UserMessage,
} from '@deepseek-ai/dsh-llm'
export { renderSkillContent } from '@deepseek-ai/dsh-skill'
export { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
export { buildSessionHeader } from '@deepseek-ai/dsh-session'
export { SessionId }
export type { SessionEvent, SessionEventInput, TurnEndReason }

class FixtureSessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions) {
    return new ArraySessionData(checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'), this)
  }
  async open(): Promise<SessionData> {
    throw new Error('Fixture sessions never open user storage')
  }
}

const fixtureContext = new Context()
export const fixtureSessionData = new FixtureSessionData(fixtureContext)
afterAll(async () => { await fixtureContext.fiber.dispose() })

export type Session = SdkSession
export const Session = {
  create(id: SessionId, events?: readonly SessionEvent[], header?: SessionHeader) {
    const data = new ArraySessionData(checkSessionLog(id, header, events, undefined, 'snapshot'), fixtureSessionData)
    return SdkSession.fromData(data, { mode: 'create' })
  },
}

export function createScheduledSessionFixture() {
  return Session.create(SessionId('task-board-session-1'))
}

export function replayScheduledSessionFixture(session: Session, events: SessionEvent[]) {
  return Session.create(session.id, events, session.header)
}
