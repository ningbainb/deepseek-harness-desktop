import type { IslandLocation } from '../../core/island.ts'
import type { trackComposer } from './return-to-chat.ts'

export type ComposerHistory = ReturnType<typeof trackComposer>
export interface ChatOrigin {
  id: string
  workspaceId: string
  view: ReturnType<ComposerHistory['bookmark']>
}

export interface IslandReturn {
  sessionId: string
  location?: IslandLocation
  /** If absent the shortcut belongs to the island. Never store a message or a Session binding here. */
  chat?: ChatOrigin
}

/** Only one return link per window. It contains no gameplay clock, canvas, or conversation content. */
export class ReturnPath {
  private link?: IslandReturn
  private listeners = new Set<() => void>()
  getSnapshot = () => this.link
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  set(link?: IslandReturn) {
    if (this.link === link) return
    this.link = link
    for (const fn of this.listeners) fn()
  }
  dispose() {
    this.link = undefined
    this.listeners.clear()
  }
}
