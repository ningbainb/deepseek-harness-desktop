import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SessionStandardProps {
    sessionId: string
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
