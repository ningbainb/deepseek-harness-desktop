import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SessionStandardProps {
    sessionId: string
    useSession: SnapshotSelectorHook<SessionSnapshot & {
      blank?: boolean
      running?: boolean
      awaitingFirstTurn?: boolean
      subagent?: unknown
    }>
    useSessions: SnapshotSelectorHook<{
      byId: Record<string, { agentPreset?: string }>
    }>
  }

  interface GlobalStandardProps {
    useSessions: SnapshotSelectorHook<{
      byId: Record<string, { agentPreset?: string }>
    }>
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    mainView: unknown
  }
}
