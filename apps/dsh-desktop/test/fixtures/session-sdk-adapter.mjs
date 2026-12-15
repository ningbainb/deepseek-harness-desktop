// Desktop-only persisted fixtures use the same Session definitions as the
// shared memory fixtures, with the real provider supplied by the app.
export { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
export { Session, SessionId, SessionStore } from '../../../../shared/tests/session-fixture.ts'
