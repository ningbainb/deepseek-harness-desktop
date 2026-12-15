import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import {
  buildSessionHeader,
  checkSessionLog,
  SessionId,
  type SessionEvent,
  type SessionHeader,
  type SessionHeaderMeta,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'
import {
  ArraySessionData,
  SessionDataService,
  type SessionData,
  type SessionDataCreateOptions,
} from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'

export { ArraySessionData, Context, Session, SessionId, SessionLogOffset, SessionStore, buildSessionHeader, checkSessionLog }

/** Test-only log backing. No filesystem or fallback to the user's DSH profile. */
export class FixtureSessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions) {
    return new ArraySessionData(
      checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'),
      this,
    )
  }

  async open(): Promise<SessionData> {
    throw new Error('Use the persistence fixture to open an existing session')
  }
}

/** Replay a snapshot, including its original sequence numbers and fork cut. */
export function createFixtureSession(
  id = SessionId(randomUUID()),
  seed?: readonly SessionEvent[],
  header?: SessionHeader,
  inheritedEventCount?: SessionLogOffset,
) {
  const log = checkSessionLog(id, header, seed, inheritedEventCount, 'snapshot')
  const data = new ArraySessionData(log, new FixtureSessionData(new Context()))
  return Session.fromData(data, { mode: 'create' })
}

/** Publish through the installed services so log projections and ownership hooks run. */
export function enterFixtureSession(
  ctx: Context,
  id = SessionId(randomUUID()),
  options: { meta?: SessionHeaderMeta; seed?: readonly SessionEvent[] } = {},
) {
  const header = buildSessionHeader(id, options.meta)
  const log = checkSessionLog(id, header, options.seed, undefined, 'snapshot')
  const data = new ArraySessionData(log, ctx.sessionData)
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  const undo = ctx.sessions.enter(session)
  try {
    ctx.sessions.announce(session)
    return session
  } catch (error) {
    undo()
    throw error
  }
}
