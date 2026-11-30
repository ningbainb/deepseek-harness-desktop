import { foldSessionTitle } from '@deepseek-ai/dsh-session-title'

export { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
export { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** Index the official title at the same revision as the visible messages. */
export function indexSessionTitle(events: Parameters<typeof foldSessionTitle>[0]): string {
  try { return foldSessionTitle(events)?.title ?? '' }
  catch { return '' } // An unreadable optional title must not hide searchable messages.
}
