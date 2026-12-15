import { isCount, isObject, type IslandRecord } from '../../core/island.ts'
import type { BoardTask } from './board-link.ts'
import type { SessionSignals } from './session-signals.ts'

export const specimens = ['butterfly', 'bee', 'ladybird', 'moth', 'dragonfly', 'star'] as const
export type Specimen = typeof specimens[number]
export type WorkRequest =
  | { action: 'sessions' }
  | { action: 'focus'; taskId?: string }
  | { action: 'task'; text: string }
  | { action: 'skill'; species: number }

/** A scene can request a host preview, never identify a task or choose a conversation. */
export function sceneRequest(input: unknown): WorkRequest | undefined {
  if (!isObject(input)) return
  switch (input.action) {
    case 'sessions': case 'focus': return { action: input.action }
    case 'task':
      if (typeof input.text === 'string' && input.text.length <= 2048) {
        return { action: 'task', text: input.text.trim() }
      }
      break
    case 'skill':
      if (isCount(input.species) && input.species < specimens.length) {
        return { action: 'skill', species: input.species }
      }
  }
}

/** Local suggestion only. The user may choose any accessible target before starting. */
export function suggestedTarget(title: string): number {
  if (/修复|报错|异常|排查|失败|复现|崩溃|缺陷|故障|\b(?:bug|fix|regression|debug|error|crash)\b/iu.test(title)) return 2
  if (/界面|交互|视觉|布局|动效|排版|\b(?:ui|ux|css|layout|design)\b/iu.test(title)) return 3
  if (/流程|复盘|重复|自动化|定时|例行|\b(?:workflow|routine|automate|automation|recurring)\b/iu.test(title)) return 4
  if (/计划|规划|拆解|排期|安排|里程碑|\b(?:plan|roadmap|milestone|schedule)\b/iu.test(title)) return 1
  return 0
}

export interface Trip {
  workspaceId: string
  task: BoardTask
  species: number
  ready: boolean
  note: string
}
type JourneySnapshot = { trip?: Trip; invitation?: string }
type StationNote = { note: string; includeReport: boolean }

/** Window-local only. A return to chat, a scene switch, or a store refresh need not end a trip. */
export class Journey {
  private listeners = new Set<() => void>()
  private snapshot: JourneySnapshot = {}
  private parked = new Map<string, Trip>()
  private stationNotes = new Map<string, StationNote>()
  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private set(next: JourneySnapshot) {
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }
  /** Leave other projects' drafts in their own window-local slot. Never put them in the game record. */
  select(workspaceId?: string) {
    const { trip, invitation } = this.snapshot
    if (trip && trip.workspaceId === workspaceId) return
    const next = workspaceId ? this.parked.get(workspaceId) : undefined
    if (!trip && !next) return
    if (trip) this.parked.set(trip.workspaceId, trip)
    if (next) this.parked.delete(next.workspaceId)
    this.set({ invitation, trip: next })
  }
  /** Only game-authored input may return to the same workspace's station. */
  station(workspaceId?: string) {
    return workspaceId ? this.stationNotes.get(workspaceId) : undefined
  }
  remember(workspaceId: string | undefined, note: unknown, includeReport: unknown) {
    if (!workspaceId || typeof note !== 'string' || note.length > 480 || typeof includeReport !== 'boolean') return
    if (!note && includeReport) this.stationNotes.delete(workspaceId)
    else this.stationNotes.set(workspaceId, { note, includeReport })
  }
  invite(id: string) { this.set({ ...this.snapshot, invitation: id }) }
  accept() {
    const id = this.snapshot.invitation
    if (id) this.set({ trip: this.snapshot.trip })
    return id
  }
  start(workspaceId: string, task: BoardTask, species: number) {
    // The sixth species has a collection prerequisite. Every assignment must be reachable on a new save.
    if (!workspaceId || !task.id || !isCount(species) || species >= specimens.length - 1) return
    this.select(workspaceId)
    if (this.snapshot.trip) return
    this.set({ trip: { workspaceId, task, species, ready: false, note: '' } })
  }
  review(task: BoardTask) {
    const { trip } = this.snapshot
    if (trip && task.id === trip.task.id) this.set({ ...this.snapshot, trip: { ...trip, task } })
  }
  note(value: string) {
    const { trip } = this.snapshot
    if (trip && value.length <= 600 && value !== trip.note) this.set({ ...this.snapshot, trip: { ...trip, note: value } })
  }
  /** Called only for accepted scene saves, never while importing or restoring a backup. */
  caught(before: IslandRecord, after: IslandRecord) {
    const { trip } = this.snapshot
    if (!trip || trip.ready || after.counts[trip.species] <= before.counts[trip.species]) return
    this.set({ ...this.snapshot, trip: { ...trip, ready: true } })
  }
  end() { this.set({}) }
  dispose = () => {
    this.listeners.clear()
    this.snapshot = {}
    this.parked.clear()
    this.stationNotes.clear()
  }
}

/** Construct by allowlist. Do not project titles, workspace keys, draft text or session lists. */
export function islandPulse(signals: SessionSignals, board: boolean, trip?: Trip) {
  return {
    state: signals.state, running: signals.running, waiting: signals.waiting, board,
    ...(trip && board ? { focus: { state: trip.ready ? 'ready' as const : 'active' as const, species: trip.species } } : {}),
  }
}
export type IslandPulse = ReturnType<typeof islandPulse>
