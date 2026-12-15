import type { ISessions, IWorkspaces } from './sdk-adapter.ts'
import type { BoardController } from '../core/controller.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { taskWorkspace } from '../core/work-context.ts'

type Preview = Pick<TaskRecord, 'id' | 'title' | 'status' | 'updatedAt'>
type Reason = 'changed' | 'busy' | 'pending' | 'invalid' | 'full' | 'unavailable'

function fail(code: Reason): never {
  throw Object.assign(new Error('Workspace task notes: ' + code), { code })
}

function sameJournal(before: TaskRecord['journal'], after: TaskRecord['journal']) {
  if (before === after) return true
  const next = after ?? []
  const previous = before ?? []
  return previous.length === next.length && previous.every((entry, i) => {
    const value = next[i]
    return value.at === entry.at && value.text === entry.text && value.kind === entry.kind && value.workspaceId === entry.workspaceId
  })
}

function checked(text: string, limit: number) {
  if (typeof text !== 'string' || !text.trim() || text.length > limit
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(text)) fail('invalid')
  return text.trim()
}

function inScope(task: TaskRecord, id: string) {
  return task.personalRoutineOwner === undefined && taskWorkspace(task) === id
}

function active(task: TaskRecord) {
  return task.status === 'todo' || task.status === 'backlog' || task.status === 'running'
}

export function latestNext(task: TaskRecord): string {
  const workspaceId = taskWorkspace(task)
  if (!workspaceId) return ''
  const journal = task.journal ?? []
  for (let i = journal.length - 1; i >= 0; i--) {
    const note = journal[i]
    if (note.kind === 'next' && note.workspaceId === workspaceId) return note.text
  }
  return ''
}

/** A capability for the selected workspace only. Never expose the ledger, prompt, runs or execution methods. */
export function workspaceTaskNotes(controller: BoardController, sessions: Pick<ISessions, 'list' | 'binding'>, workspaces: IWorkspaces['list']) {
  let disposed = false
  let writing = false
  const subscriptions = new Map<() => void, () => void>()
  // The same workspace may reconnect to a different handle after a detour.
  // The stamp dies with the offered object or this service, never on disk.
  const issued = new WeakMap<Preview, Pick<TaskRecord, 'createdAt' | 'journal'> & { workspaceId: string }>()

  function current() {
    if (disposed) return
    const list = sessions.list.getSnapshot()
    const spaces = workspaces.getSnapshot()
    if (list.phase !== 'ready' || spaces.phase !== 'ready' || spaces.state === 'error') return
    const selected = Object.values(list.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (selected.length !== 1 || !list.ids.includes(selected[0].id) || spaces.archivedSessionIds.includes(selected[0].id)) return
    const anchor = sessions.binding(selected[0].id)?.session.getSnapshot()
    if (selected[0].origin === 'subagent' || anchor?.removed || anchor?.subagent) return
    const hosts = spaces.items.filter(row => row.sessionIds.includes(selected[0].id))
    if (hosts.length !== 1) return
    const id: string = hosts[0].workspaceId
    if (!id.trim() || id.length > 256 || id === 'shared' || id === 'legacy') return
    return id
  }

  // The controller already follows the Host event stream. Only attach listeners
  // while a parent surface needs them; ordinary session progress is irrelevant.
  function subscribe(listener: () => void) {
    if (disposed) return () => {}
    let selected = current()
    let previous = controller.getSnapshot()
    let unavailable = controller.reviewUnavailable()
    const selectionChanged = () => {
      const next = current()
      if (selected === next) return
      selected = next
      listener()
    }
    const handles = [
      sessions.list.subscribe(selectionChanged), workspaces.subscribe(selectionChanged),
      controller.subscribe(() => {
        const next = controller.getSnapshot()
        const failed = controller.reviewUnavailable()
        const changed = next.tasks !== previous.tasks || next.persistence !== previous.persistence || failed !== unavailable
        unavailable = failed
        previous = next
        if (changed && next.persistence !== 'saving') listener()
      }),
    ]
    const release = () => {
      subscriptions.delete(release)
      for (const clear of handles.splice(0)) clear()
    }
    subscriptions.set(release, listener)
    return release
  }

  function bind(workspaceId: string) {
    // Only a previously offered task can be followed into a terminal state.
    // Keep its review stamp private to the board; never export a journal or a body digest.

    function preview({ id, title, status, updatedAt, createdAt, journal }: TaskRecord): Preview {
      const ref = Object.freeze({ id, title, status, updatedAt })
      issued.set(ref, { workspaceId, createdAt, journal })
      return ref
    }

    function verifyScope(signal: AbortSignal) {
      signal.throwIfAborted()
      if (disposed) fail('unavailable')
      if (workspaceId !== current()) fail('changed')
    }

    async function prepare(signal: AbortSignal, readOnly = false) {
      verifyScope(signal)
      if (readOnly && controller.getSnapshot().persistence === 'saving') {
        await controller.waitForPersistence()
        verifyScope(signal)
      }
      if (controller.getSnapshot().persistence !== 'saved') fail('busy')
      const pending = controller.refreshForReview()
      if (pending) await pending
    }

    function ready(signal: AbortSignal) {
      verifyScope(signal)
      if (controller.reviewUnavailable()) fail('unavailable')
      if (!controller.canApplyReviewedEdit()) fail('busy')
      return controller.getSnapshot().tasks
    }

    function resolve(task: Preview, signal: AbortSignal) {
      const stamp = issued.get(task)
      if (!stamp || stamp.workspaceId !== workspaceId) fail('changed')
      const row = ready(signal).find(item => item.id === task.id)
      if (!row || !inScope(row, workspaceId) || row.createdAt !== stamp.createdAt) fail('changed')
      const unchanged = row.updatedAt === task.updatedAt && row.title === task.title
        && row.status === task.status && sameJournal(stamp.journal, row.journal)
      return { row, unchanged }
    }

    function reviewed(task: Preview, signal: AbortSignal) {
      const { row, unchanged } = resolve(task, signal)
      if (!unchanged) fail('changed')
      return row
    }

    // The native board owns conflict handling. Once admitted, a failing save
    // can leave a recoverable local draft. Retrying here could create a duplicate.
    async function save(signal: AbortSignal, write: () => TaskRecord, accepted: (row: TaskRecord) => boolean) {
      if (writing || !controller.canApplyReviewedEdit()) fail('busy')
      writing = true
      try {
        const task = write()
        const saved = await controller.waitForPersistence()
        if (!saved || signal.aborted || current() !== workspaceId) fail('pending')
        const row = controller.getSnapshot().tasks.find(item => item.id === task.id)
        if (!row || !inScope(row, workspaceId) || !accepted(row)) fail('pending')
        return preview(row)
      } finally {
        writing = false
      }
    }

    return {
      workspaceId, subscribe,
      async list(signal: AbortSignal) {
        await prepare(signal, true)
        return ready(signal).filter(task => active(task) && inScope(task, workspaceId))
          .map(preview).sort((a, b) => b.updatedAt - a.updatedAt)
      },
      async current(task: Preview, signal: AbortSignal) {
        await prepare(signal, true)
        const { row, unchanged } = resolve(task, signal)
        return unchanged ? task : preview(row)
      },
      async next(task: Preview, signal: AbortSignal) {
        await prepare(signal, true)
        return latestNext(reviewed(task, signal))
      },
      async create(input: { title: string; prompt: string; hasJournalContext?: boolean }, signal: AbortSignal) {
        const title = checked(input.title, 240), prompt = checked(input.prompt, 16_000)
        const privateNotes = input.hasJournalContext === true
        await prepare(signal)
        ready(signal)
        return save(signal, () => controller.createTask({
          title, prompt, description: '', pinnedWorkspace: workspaceId, ...(privateNotes ? { hasJournalContext: true } : {}),
        }) ?? fail('invalid'), row => row.status === 'todo' && row.title === title && row.prompt === prompt
          && (!privateNotes || row.hasJournalContext === true)
          && row.pinnedWorkspace === workspaceId && !row.schedule && !row.workflow && !row.executions.length)
      },
      async append(task: Preview, text: string, signal: AbortSignal) {
        const note = { workspaceId, at: Date.now(), kind: 'next' as const, text: checked(text, 600) }
        await prepare(signal)
        const row = reviewed(task, signal)
        const journal = row.journal ?? []
        if (journal.length >= 32) fail('full')
        await save(signal, () => {
          if (!controller.saveJournal(row, [...journal, note])) fail('changed')
          return row
        }, saved => saved.journal?.some(entry => entry.kind === note.kind && entry.workspaceId === workspaceId
          && entry.at === note.at && entry.text === note.text) === true)
      },
      open(taskId?: string) {
        if (current() !== workspaceId) return false
        if (taskId !== undefined && (controller.reviewUnavailable() || !controller.getSnapshot().tasks.some(row =>
          row.id === taskId && inScope(row, workspaceId)))) return false
        controller.openBoard()
        if (taskId !== undefined) controller.openTask(taskId)
        return true
      },
    }
  }

  let cached: ReturnType<typeof bind> | undefined
  function canRead(task: TaskRecord) {
    const id = current()
    const snapshot = controller.getSnapshot()
    return !!id && !controller.reviewUnavailable() && snapshot.persistence === 'saved'
      && snapshot.tasks.includes(task) && inScope(task, id)
  }

  return {
    connect() {
      const workspaceId = current()
      if (!workspaceId) return
      if (cached?.workspaceId !== workspaceId) cached = Object.freeze(bind(workspaceId))
      return cached
    },
    subscribe, canRead,
    canTake(task: TaskRecord) {
      return active(task) && canRead(task)
    },
    dispose() {
      disposed = true
      for (const [release, listener] of subscriptions) {
        release()
        listener()
      }
    },
  }
}
