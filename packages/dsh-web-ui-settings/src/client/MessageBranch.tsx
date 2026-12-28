import { memo, useRef, useState } from 'react'
import { IconBranchOutlineRegular, Tooltip, type Context, type PropsLocale, type PropsRuntime } from './settings-sdk-adapter.ts'
import { workspaceSessions, type ProjectServices } from './project-list.ts'
import css from './message-branch.module.css'

type UserAction = PropsRuntime<'conversation.chat.user-actions'>
type Result = 'opened' | 'busy' | 'created' | 'unavailable' | 'failed'

function queued(value: unknown) {
  if (!value || typeof value !== 'object') return false
  return ['next-turn', 'next-step'].some(key => {
    const items = (value as Record<string, unknown>)[key]
    return Array.isArray(items) && items.some(item => item?.source?.kind === 'user')
  })
}

/** Assistant replies already have the SDK's turn-end action. Human prompts use their own inclusive cut. */
export function messageBranches(ctx: ProjectServices) {
  let disposed = false
  let stopWatching: (() => void) | undefined
  function finish() { stopWatching?.(); stopWatching = undefined }
  async function run(id: UserAction['sessionId'], message: UserAction['messageId']): Promise<Result> {
    if (disposed) return 'unavailable'
    if (stopWatching) return 'busy'
    let created: UserAction['sessionId'] | undefined
    try {
      const source = workspaceSessions(ctx)
      const binding = ctx.sessions.binding(id)
      const active = () => {
        if (disposed || !binding || ctx.sessions.binding(id) !== binding || binding.sessionId !== id) return false
        const state = binding.session.getSnapshot()
        return state.sessionId === id && state.openState === 'open' && !state.removed && !state.running
          && !state.awaitingFirstTurn && !state.pendingSubmissions?.length && !state.subagent
          && !queued(binding.session.projections?.faceOf('inbox').getSnapshot())
      }
      if (!binding || source?.main?.row.id !== id || source.main.row.running || !active()) return 'unavailable'
      let atSeq: number | undefined
      // Scan only on click. A transient, replacement or ambiguous identity is never a fork boundary.
      for (const entry of binding.eventSource.getSnapshot().entries) {
        const event = entry.event
        if (entry.type !== 'event' || event.type !== 'user/message' || event.data.id !== message) continue
        if (atSeq !== undefined || event.surfaceOp !== 'append' || event.data.source.kind !== 'user'
          || !Number.isSafeInteger(event.seq) || event.seq < 0) return 'unavailable'
        atSeq = event.seq
      }
      if (atSeq === undefined) return 'unavailable'
      const before = new Set(source.catalog.ids)
      const { workspaceId, path, defaultEnvironmentId } = source.main.project
      // A retained session can be selected again while the child is being named.
      // The intervening navigation takes precedence even if the binding survived.
      let left = false
      stopWatching = ctx.sessions.list.subscribe(() => {
        if (!ctx.sessions.list.getSnapshot().byId[id]?.retainedBy.mainView) left = true
      })
      const child = await ctx.uiWorkspace.forkSession(id, next => { created = next }, { atSeq })
      if (left || child === id || before.has(child) || (created && created !== child) || !active()) return 'created'
      const fresh = workspaceSessions(ctx)
      const target = fresh?.sessions.get(child)
      if (!target || fresh?.main?.row.id !== id || fresh.main.row.running
        || fresh.main.project !== target.project || target.project.workspaceId !== workspaceId
        || target.project.path !== path || target.project.defaultEnvironmentId !== defaultEnvironmentId) return 'created'
      ctx.uiWorkspace.openSession(child)
      return 'opened'
    } catch {
      // The SDK can report a title update failure after the child already exists.
      return created ? 'created' : 'failed'
    } finally {
      finish()
    }
  }
  return { run, dispose() { disposed = true; finish() } }
}

type Props = UserAction & PropsLocale<'web-ui-plugins'> & { branch: ReturnType<typeof messageBranches>['run'] }

const MessageBranch = memo(function MessageBranch({ useAccess, useSession, sessionId, messageId, t, branch }: Props) {
  const allowed = useAccess('session/fork')
  const blocked = useSession(state => state.running || state.removed || !!state.pendingSubmissions?.length || !!state.subagent)
  const pending = useRef(false)
  const [result, setResult] = useState<Result>()
  if (!allowed) return null
  const disabled = blocked || result === 'busy' || result === 'created'
  const label = t(result === 'created' ? 'branchCreated' : disabled ? 'branchBusy' : 'branchFromMessage')
  return <>
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.action} aria-label={label} aria-disabled={disabled || undefined}
        data-dsh-message-branch="" data-action-ongoing={result === 'busy' || undefined}
        onClick={async () => {
          if (disabled || pending.current) return
          pending.current = true
          setResult('busy')
          const next = await branch(sessionId, messageId)
          pending.current = false
          setResult(next === 'busy' ? 'unavailable' : next)
        }}>
        <IconBranchOutlineRegular />
      </button>
    </Tooltip>
    {result && result !== 'opened' && result !== 'busy' && <span role="status" className={css.status}>
      {t(result === 'created' ? 'branchCreated' : result === 'failed' ? 'branchFailed' : 'branchUnavailable')}
    </span>}
  </>
})

export function installMessageBranches(ctx: Context) {
  const branches = messageBranches(ctx)
  const remove = ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions', id: 'branch-from-user', locale: 'web-ui-plugins',
    inject: () => ({ branch: branches.run }),
  }, MessageBranch))
  return () => { branches.dispose(); remove() }
}
