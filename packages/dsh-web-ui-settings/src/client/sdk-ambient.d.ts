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

declare module '@deepseek-ai/cordis' {
  interface Context {
    inputTriggers: {
      registerSource(source: {
        trigger: string
        name: string
        candidates: (...args: any[]) => Promise<unknown[]>
        onPick: (...args: any[]) => unknown
        matchEnter?: (
          session: { sessionId: string },
          line: string,
          signal: AbortSignal,
          envelope: { attachments?: unknown },
        ) => Promise<{
          claim: {
            name: string
            token: string
            submit: (value: string) => Promise<{ kind: 'success' | 'error'; text?: string }>
          }
        } | undefined>
      }): () => void
    }
  }
}
