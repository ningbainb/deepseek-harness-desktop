import type { Context } from '@deepseek-ai/cordis'
import { isObject } from '../../core/island.ts'

/** Parent-only capability. Never forward the handle, tasks or their notes into a scene. */
export type BoardTask = { id: string; title: string; status: string; updatedAt: number }

export interface BoardLink {
  readonly workspaceId: string
  list(signal: AbortSignal): Promise<BoardTask[]>
  /** Pass the original row from this handle. A different reference requires a fresh review. */
  current(task: BoardTask, signal: AbortSignal): Promise<BoardTask>
  create(input: { title: string; prompt: string; hasJournalContext?: boolean }, signal: AbortSignal): Promise<BoardTask>
  next(task: BoardTask, signal: AbortSignal): Promise<string>
  append(task: BoardTask, text: string, signal: AbortSignal): Promise<void>
  open(id?: string): boolean
  subscribe(listener: () => void): () => void
}

export function boardLink(ctx: Context): BoardLink | undefined {
  try {
    const connect: unknown = ctx.get('workspaceTaskNotes')
    if (typeof connect !== 'function') return
    const link: unknown = connect()
    if (!isObject(link) || typeof link.workspaceId !== 'string' || !link.workspaceId.trim()) return
    if (['list', 'current', 'create', 'next', 'append', 'open', 'subscribe'].every(k => typeof link[k] === 'function')) {
      return link as unknown as BoardLink
    }
  } catch { /* Optional on legacy hosts and while the board is disabled. */ }
}

/** Pending means the board accepted an edit, but a durable receipt is missing. Never auto-retry. */
export function boardFailure(error: unknown) {
  const code = isObject(error) ? error.code : undefined
  switch (code) {
    case 'busy': case 'pending': case 'full': case 'changed': case 'invalid': return code
    default: return 'unavailable'
  }
}
