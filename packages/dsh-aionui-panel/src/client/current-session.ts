import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { currentMainSessionId } from './session-selection.ts'

/** Prefer main-view retention and fall back to the current session on older hosts. */
export function currentSessionId(snapshot: SessionListState): SessionId | undefined {
  return currentMainSessionId(snapshot) ?? (snapshot as SessionListState & { current?: SessionId }).current
}
