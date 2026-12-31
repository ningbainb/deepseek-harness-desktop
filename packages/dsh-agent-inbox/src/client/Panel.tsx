import { ActivityPane, moveButtonFocus } from './ActivityPane.tsx'
import type { Filter } from './activity-summary.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { createDesktopClient } from '@ningbainb/dsh-desktop-client'
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import css from './agent-inbox.module.css'
import { InboxEmptyArt } from './empty-state-art.tsx'
import type { ApprovalItem, ChangesPage, DiffPreview, WorkspaceChanges } from '../core/types.ts'

const zh = {
  workInbox: 'AI 工作收件箱', all: '全部', attention: '待处理', deliveries: '交付', viewTask: '任务详情',
  workPacks: '社区工作包', scheduleReview: '待确认的工作流', workHome: '工作首页',
  reviewLatest: '查看最近标为需改进的任务',
  reviewTasks: '查看需改进的任务', untitledSession: '未命名会话',
  searchActivity: '查找标题、会话或模型', noActivityMatch: '当前分类已加载的动态中没有匹配项。',
  'state.needsWork': '需改进', approvalGone: '该审批已处理或已失效。', selectedRequest: '当前请求',
  newSuggestions: '可托管的重复工作', newSkills: '可提炼的技能',
  attentionEmpty: '暂无待处理事项', deliveryEmpty: '暂无已交付的任务', activityHint: '在会话中开始工作后，可在这里跟进进度和查看结果。',
  showAll: '查看全部动态', clearSearch: '清除搜索', refreshing: '刷新中', approvalUnavailable: '暂时无法更新审批列表，正在重试。',
  featureUnavailable: '暂时无法打开。任务可能已移除，或相关插件不可用。', reviewWorkflow: '查看并决定',
  ledgerUnavailable: '暂时无法读取任务看板的执行记录', approvalList: '审批列表', reviewInSession: '在会话中查看', activity: '任务动态', activityEmpty: '暂无最近任务', activityOffline: '连接中断，正在重新连接', activityLimit: '显示最近 200 条，待处理请求优先',
  'state.running': '执行中', 'state.approval': '等待审批', 'state.question': '等待回答', 'state.completed': '已完成',
  'state.failed': '失败', 'state.interrupted': '已中断', 'state.blocked': '等待继续',
  open: '打开审批收件箱', description: '跨会话处理工具审批，集中查看工作区的 Git 变更。', reminderHint: '有工具调用等待审批时发送桌面通知。', saveFailed: '无法保存提醒设置。',
  title: '审批收件箱',
  approvals: '待审批', changes: '变更总览', approve: '批准一次', reject: '拒绝',
  session: '打开会话', reminders: '桌面审批提醒', empty: '暂无待审批请求', emptyHint: '后台或子会话请求运行工具时，将汇总到这里等待确认。',
  close: '关闭', error: '操作未完成，请重试。', refresh: '刷新', redacted: '参数值已出于安全原因隐藏', seconds: '秒', minutes: '分',
  loading: '正在加载', diff: '查看差异', truncated: '输出超过预览限制。', unavailable: '当前工作区无法读取 Git 状态。',
  added: '新增', deleted: '删除', modified: '修改', more: '加载更多工作区',
  none: '没有检测到变更', noneHint: '当前工作区暂无未提交的文件修改。', reminderBody: '有工具调用等待审批。',
  argsSuffix: '项参数', filesUnit: '个变更文件',
}
const en: typeof zh = {
  workInbox: 'AI work inbox', all: 'All', attention: 'Needs attention', deliveries: 'Delivered', viewTask: 'Task details',
  workPacks: 'Work packs', scheduleReview: 'Workflow approvals', workHome: 'Work home',
  reviewLatest: 'Review the latest task marked as needing work',
  reviewTasks: 'Review tasks needing work', untitledSession: 'Untitled session',
  searchActivity: 'Find title, session or model', noActivityMatch: 'No matches in the loaded activity for this filter.',
  'state.needsWork': 'Needs work', approvalGone: 'This request was resolved or expired.', selectedRequest: 'Selected request',
  newSuggestions: 'Suggested schedules', newSkills: 'Skill opportunities',
  attentionEmpty: 'Nothing needs attention', deliveryEmpty: 'No deliveries yet', activityHint: 'Start a task in a conversation to track progress and review results here.',
  showAll: 'Show all activity', clearSearch: 'Clear search', refreshing: 'Refreshing', approvalUnavailable: 'Unable to update approvals. Retrying…',
  featureUnavailable: 'The task may have been removed or the plugin is unavailable.', reviewWorkflow: 'Review',
  ledgerUnavailable: 'Task board execution records are unavailable', approvalList: 'Approval list', reviewInSession: 'View in session', activity: 'Task activity', activityEmpty: 'No recent tasks', activityOffline: 'Connection lost. Reconnecting…', activityLimit: 'Showing up to 200 items, with pending requests first.',
  'state.running': 'Running', 'state.approval': 'Needs approval', 'state.question': 'Needs an answer', 'state.completed': 'Completed',
  'state.failed': 'Failed', 'state.interrupted': 'Interrupted', 'state.blocked': 'Waiting to continue',
  open: 'Open approval inbox', description: 'Review tool approvals across sessions and inspect workspace Git changes.', reminderHint: 'Show a desktop notification when a tool call needs approval.', saveFailed: 'Could not save notification preferences.',
  title: 'Approval inbox',
  approvals: 'Pending approvals', changes: 'Workspace changes', approve: 'Allow once', reject: 'Reject',
  session: 'Open session', reminders: 'Desktop approval reminders', empty: 'No pending approvals', emptyHint: 'Tool calls awaiting confirmation across sessions will appear here.',
  close: 'Close', error: 'The operation could not complete. Try again.', refresh: 'Refresh', redacted: 'Argument values hidden for security', seconds: 's', minutes: 'm',
  loading: 'Loading', diff: 'View diff', truncated: 'Output exceeds the preview limit.', unavailable: 'Git status is unavailable for this workspace.',
  added: 'Added', deleted: 'Deleted', modified: 'Modified', more: 'Load more workspaces',
  none: 'No changes detected', noneHint: 'There are no uncommitted file changes in active workspaces.', reminderBody: 'A tool call is waiting for approval.',
  argsSuffix: 'args', filesUnit: 'changed files',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { 'agent-inbox': keyof typeof zh }
  interface SlotMap { 'web-ui.plugin.item': { kind: 'list'; scope: 'root'; owner: { children?: never } } }
}

type Locale = PropsLocale<'agent-inbox'>
const desktop = createDesktopClient()
const reminderKey = 'dsh:agent-inbox:notifications'
const openEvent = 'dsh:agent-inbox:open'
const reminderListeners = new Set<() => void>()

function subscribeReminders(listener: () => void) {
  reminderListeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    reminderListeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

function hasDesktopPipe() {
  return typeof window !== 'undefined' && window.location.protocol === 'dsh-runtime:' && window.location.host === 'app'
}

async function request<T>(path: string, decision?: { id: string; value: string }, signal?: AbortSignal): Promise<T> {
  if (!hasDesktopPipe()) throw new Error('inbox-unavailable')
  const response = await fetch('/api/dsh-agent-inbox/' + path, {
    method: decision ? 'POST' : 'GET',
    cache: 'no-store', signal,
    headers: { 'x-dsh-agent-inbox': '1', ...(decision && {
      'x-dsh-approval-id': decision.id,
      'x-dsh-approval-decision': decision.value,
    }) },
  })
  if (!response.ok) throw Error('Agent inbox request failed')
  return response.json() as Promise<T>
}

function remindersEnabled() {
  try { return localStorage.getItem(reminderKey) === '1' } catch { return false }
}

function InboxIcon({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 13l2.5-7h11l2.5 7v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 13h5l1 2h4l1-2h5" />
  </svg>
}

function formatWait(now: number, waitingSince: number, t: Locale['t']) {
  const total = Math.max(0, Math.floor((now - waitingSince) / 1000))
  if (total < 60) return `${total} ${t('seconds')}`
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins} ${t('minutes')} ${secs} ${t('seconds')}`
}

// Keep one clock for all approvals. Only the elapsed labels subscribe to its ticks.
const ApprovalClock = createContext(0)
function ApprovalTimer({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      clearInterval(timer)
      if (document.hidden) return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), 1000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sync) }
  }, [])
  return <ApprovalClock.Provider value={now}>{children}</ApprovalClock.Provider>
}
function WaitLabel({ waitingSince, t }: Locale & { waitingSince: number }) {
  const now = useContext(ApprovalClock)
  return <span className={css.waiting} data-urgent={now - waitingSince >= 30_000 ? 'true' : undefined}>
    {formatWait(now, waitingSince, t)}
  </span>
}

function ReminderSwitch({ t }: Locale) {
  const enabled = useSyncExternalStore(subscribeReminders, remindersEnabled, () => false)
  const [failed, setFailed] = useState(false)
  return <div className={css.reminder}>
    <button className={css.toggle} type="button" role="switch" aria-checked={enabled} title={t('reminderHint')} onClick={() => {
      try {
        localStorage.setItem(reminderKey, enabled ? '0' : '1')
        setFailed(false)
        for (const listener of reminderListeners) listener()
      } catch { setFailed(true) }
    }}><span className={css.track} aria-hidden="true" /><span>{t('reminders')}</span></button>
    {failed && <p role="alert" className={css.error}>{t('saveFailed')}</p>}
  </div>
}

export function Settings({ t }: Locale) {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let active = true
    void desktop.hasCapability('notifications.show').then(value => { if (active) setAvailable(value) }).catch(() => {})
    return () => { active = false }
  }, [])
  return <section className={css.card} data-agent-inbox-settings>
    <header className={css.cardHeader}>
      <div className={css.titleGroup}>
        <div className={css.mark} aria-hidden="true"><InboxIcon size={20} /></div>
        <div>
          <h3>{t('title')}</h3>
          <p>{t('description')}</p>
        </div>
      </div>
    </header>
    <div className={css.settingsRow}>
      <div className={css.settingText}>
        <ReminderSwitch t={t} />
        <p className={css.settingHint}>{t('reminderHint')}</p>
      </div>
      <button type="button" className={css.primary} disabled={!available} onClick={() => window.dispatchEvent(new Event(openEvent))}>
        <InboxIcon size={16} />
        <span>{t('open')}</span>
      </button>
    </div>
  </section>
}

function diffTone(line: string) {
  if (line.startsWith('@@') || /^(?:diff |index |--- |\+\+\+ )/.test(line)) return 'hunk'
  if (line.startsWith('+')) return 'added'
  if (line.startsWith('-')) return 'deleted'
}

function splitPath(filePath: string) {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  if (idx < 0) return { dir: '', name: filePath }
  return { dir: filePath.slice(0, idx + 1), name: filePath.slice(idx + 1) }
}

// A new approval must not split and render every line of an unchanged diff.
const FileDiff = memo(function FileDiff({ t, workspaceId, file }: Locale & { workspaceId: string; file: WorkspaceChanges['files'][number] }) {
  const [result, setResult] = useState<DiffPreview>()
  const [failed, setFailed] = useState(false)
  const requestId = useRef(0)
  const tone = file.status.includes('D') ? 'deleted' : file.status === '??' || file.status.includes('A') ? 'added' : 'modified'
  const { dir, name } = splitPath(file.path)
  return <details className={css.file} onToggle={event => {
    if (!event.currentTarget.open) return
    const id = ++requestId.current
    setResult(undefined)
    setFailed(false)
    const params = new URLSearchParams({ workspaceId, path: file.path })
    void request<DiffPreview>('diff?' + params).then(
      value => { if (id === requestId.current) setResult(value) },
      () => { if (id === requestId.current) setFailed(true) },
    )
  }}>
    <summary title={t('diff')}>
      <code className={css.filePath} title={file.path}>
        {dir && <span className={css.fileDir}>{dir}</span>}
        <span className={css.fileName}>{name}</span>
      </code>
      <span className={css.badge} data-tone={tone}>{t(tone)}</span>
      {file.added !== undefined && <span className={css.stats}><span data-tone="added">+{file.added}</span> <span data-tone="deleted">-{file.removed}</span></span>}
    </summary>
    <div className={css.diffBody}>
      {failed ? <p role="alert" className={css.error}>{t('error')}</p> : !result ? <p role="status">{t('loading')}</p> : <>
        {result.truncated && <p className={css.truncated}>{t('truncated')}</p>}
        <pre className={css.diff} tabIndex={0} aria-label={t('diff')}>{result.text.split('\n').map((line, index) =>
          <span key={index} data-tone={diffTone(line)}>{line}{'\n'}</span>)}</pre>
      </>}
    </div>
  </details>
})

const INBOX_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13l2.5-7h11l2.5 7v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 13h5l1 2h4l1-2h5"/></svg>'

function findSidebarPanelsNav() {
  const sidebar = document.querySelector('[data-pane="sidebar"], [class*="sidebarCol"]')
  if (!sidebar) return null
  return sidebar.querySelector('nav[aria-label="全局面板"], nav[aria-label="Global panels"]')
    ?? sidebar.querySelector('[data-slot="sidebar.panellist"]')?.closest('nav')
    ?? null
}

type EntryProps = Locale & Pick<PropsRuntime<'sidebar.footer.action'>, 'wide'> & { openSession: (id: string) => void; sessionTitle: (id: string) => string }
function Inbox({ t, openSession, sessionTitle }: EntryProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const tabs = useRef<HTMLElement>(null)
  const activityTab = useRef<HTMLButtonElement>(null)
  const notified = useRef(new Set<string>())
  const [items, setItems] = useState<ApprovalItem[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceChanges[]>()
  const [nextOffset, setNextOffset] = useState<number>()
  const [tab, setTab] = useState<'approvals' | 'changes' | 'activity'>('approvals')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [desktopAvailable, setDesktopAvailable] = useState(false)
  const [open, setOpen] = useState(false)
  const [activityFilter, setActivityFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [activityRefreshing, setActivityRefreshing] = useState(false)
  const [approvalTarget, setApprovalTarget] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const [pendingReady, setPendingReady] = useState(false)
  const [pendingError, setPendingError] = useState(false)
  const selectedApproval = useRef<HTMLLIElement>(null)
  const missingApproval = useRef<HTMLParagraphElement>(null)
  const approvalListId = useId()
  const activePoll = useRef(false)
  const approvalRevision = useRef(0)
  const pendingCursor = useRef<string>(undefined)
  const [changesRevision, setChangesRevision] = useState(0)
  const [activityRevision, setActivityRevision] = useState(0)

  const applyPending = (rows: ApprovalItem[], cursor?: string) => {
    // A manual read has no cursor. The next long poll must reconcile a full
    // snapshot even if pending requests appeared and expired between reads.
    pendingCursor.current = cursor
    approvalRevision.current++
    setPendingReady(true)
    setPendingError(false)
    setItems(rows)
    const next = new Set(rows.map(item => item.id))
    if (remindersEnabled()) for (const item of rows) {
      if (!notified.current.has(item.id)) void desktop.showNotification({ category: 'approval', id: 'approval:' + item.id, title: t('title'), body: t('reminderBody') }).catch(() => {})
    }
    notified.current = next
  }
  const refresh = async () => {
    if (activePoll.current) return
    activePoll.current = true
    setRefreshing(true)
    setPendingError(false)
    const revision = approvalRevision.current
    try {
      const rows = await request<ApprovalItem[]>('pending')
      if (approvalRevision.current !== revision) return
      applyPending(rows)
    } catch {
      if (approvalRevision.current === revision) setPendingError(true)
    } finally { activePoll.current = false; setRefreshing(false) }
  }
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const follow = async () => {
      const revision = approvalRevision.current
      let delay = 100
      try {
        const query = pendingCursor.current ? '?' + new URLSearchParams({ cursor: pendingCursor.current }) : ''
        const next = await request<{ cursor: string; items: ApprovalItem[] } | null>('pending-changes' + query, undefined, controller.signal)
        if (!controller.signal.aborted && next && approvalRevision.current === revision) {
          applyPending(next.items, next.cursor)
        }
      } catch {
        pendingCursor.current = undefined
        delay = 5000
        if (!controller.signal.aborted && approvalRevision.current === revision) setPendingError(true)
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void follow(), delay)
    }
    void desktop.hasCapability('notifications.show').then(available => {
      if (controller.signal.aborted || !available) return
      setDesktopAvailable(true)
      if (hasDesktopPipe()) void follow()
      else setPendingError(true)
    }).catch(() => {})
    return () => { controller.abort(); clearTimeout(timer) }
  }, [])

  useLayoutEffect(() => {
    if (open) tabs.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
  }, [open, tab])
  const activityReady = useCallback(() => setActivityRefreshing(false), [])
  const restoreActivity = useCallback((button: HTMLButtonElement | null) => {
    // A late snapshot must not steal focus after the user moved on.
    if (document.activeElement === activityTab.current) button?.focus()
    setApprovalTarget(undefined)
  }, [])
  const foundTarget = !!approvalTarget && items.some(item => item.id === approvalTarget)
  useLayoutEffect(() => {
    if (!open || tab !== 'approvals' || !approvalTarget || refreshing || failed || pendingError) return
    const focused = document.activeElement
    if (focused !== document.body && focused !== dialog.current && focused !== tabs.current?.querySelector('[aria-pressed="true"]')) return
    const target = foundTarget ? selectedApproval.current : missingApproval.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [open, tab, approvalTarget, foundTarget, refreshing, failed, pendingError])

  const run = async (operation: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try { await operation() } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const loadChanges = (offset = 0) => run(async () => {
    const page = await request<ChangesPage>('changes?offset=' + offset)
    setWorkspaces(current => offset ? [...(current ?? []), ...page.workspaces] : page.workspaces)
    setNextOffset(page.nextOffset)
    if (offset === 0) setChangesRevision(revision => revision + 1)
  })

  const openModal = (initial: 'activity' | 'approvals') => {
    if (!dialog.current || dialog.current.open) return
    setFailed(false)
    setActivityFilter('all')
    setTab(initial)
    dialog.current.showModal()
    setOpen(true)
  }
  const openInbox = () => openModal('approvals')
  const close = useCallback(() => dialog.current?.close(), [])

  const showSession = useCallback((id: string) => {
    try { openSession(id) }
    catch { setFailed(true); return }
    // A selected transcript can be covered by another surface. Reopening it
    // does not change the session ID, so notify the surface explicitly.
    document.dispatchEvent(new CustomEvent('dsh-web-ui:surface-navigation', { detail: { surface: 'conversation' } }))
    dialog.current?.close()
  }, [openSession])
  const showApprovals = useCallback((id?: string) => {
    setFailed(false)
    setApprovalTarget(id)
    setTab('approvals')
    void refresh()
  }, [t])

  useEffect(() => {
    if (!desktopAvailable) return
    const openActivity = (event: Event) => {
      event.preventDefault()
      openModal('activity')
    }
    window.addEventListener(openEvent, openInbox)
    window.addEventListener('dsh:workbench:open', openActivity)
    return () => { window.removeEventListener(openEvent, openInbox); window.removeEventListener('dsh:workbench:open', openActivity) }
  }, [desktopAvailable])

  const navEntryRef = useRef<HTMLButtonElement | null>(null)
  const navBadgeRef = useRef<HTMLSpanElement | null>(null)
  const navTitleRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    if (!desktopAvailable) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = css.toolEntry
    button.setAttribute('data-agent-inbox-entry', '')
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-label', t('title'))
    button.title = t('title')

    const glyph = document.createElement('span')
    glyph.className = css.toolGlyph
    glyph.setAttribute('aria-hidden', 'true')
    glyph.innerHTML = INBOX_ICON_SVG

    const label = document.createElement('span')
    label.className = css.toolTitle
    label.textContent = t('title')

    const badge = document.createElement('span')
    badge.className = css.toolCount
    badge.hidden = true

    button.append(glyph, label, badge)
    button.addEventListener('click', openInbox)
    navEntryRef.current = button
    navBadgeRef.current = badge
    navTitleRef.current = label

    const place = () => {
      const nav = findSidebarPanelsNav()
      if (!nav) return
      if (button.parentElement !== nav) nav.append(button)
    }

    place()
    const observer = new MutationObserver(() => {
      if (button.isConnected) return
      const nav = findSidebarPanelsNav()
      if (nav && button.parentElement !== nav) nav.append(button)
    })
    observer.observe(document.body, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      button.removeEventListener('click', openInbox)
      button.remove()
      navEntryRef.current = null
      navBadgeRef.current = null
      navTitleRef.current = null
    }
  }, [desktopAvailable])

  useEffect(() => {
    const button = navEntryRef.current
    const badge = navBadgeRef.current
    const label = navTitleRef.current
    if (!button || !badge || !label) return
    const title = t('title')
    button.setAttribute('aria-label', title)
    button.title = title
    label.textContent = title
    const nextCount = String(items.length)
    if (button.getAttribute('data-pending-count') !== nextCount) {
      button.setAttribute('data-pending-count', nextCount)
    }
    badge.textContent = nextCount
    badge.hidden = items.length === 0
  }, [items.length, t, desktopAvailable])

  if (!desktopAvailable) return null
  const updating = tab === 'activity' ? activityRefreshing : tab === 'approvals' ? refreshing : busy
  return <dialog ref={dialog} aria-label={t('title')} className={css.dialog} onClose={() => {
    setOpen(false)
    setApprovalTarget(undefined)
    setQuery('')
    setActivityRefreshing(false)
  }} onClick={event => {
    if (event.target === event.currentTarget) dialog.current?.close()
  }}>
    <div className={css.modal}>
      <header className={css.header}>
        <h2>{t(tab === 'activity' ? 'workInbox' : 'title')}</h2>
        <button type="button" className={css.iconBtn} aria-label={t('close')} title={t('close')} onClick={() => dialog.current?.close()}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        <nav aria-label={t('title')} className={css.tabs} ref={tabs} onKeyDown={moveButtonFocus}>
          <button type="button" ref={activityTab} aria-pressed={tab === 'activity'} onClick={() => { setFailed(false); setTab('activity') }}>{t('activity')}</button>
          <button type="button" aria-pressed={tab === 'approvals'} onClick={() => { setApprovalTarget(undefined); setTab('approvals'); setFailed(false) }}>
            <span>{t('approvals')}</span>
            <span className={css.count} data-pending={items.length > 0}>{pendingReady ? items.length : '…'}</span>
          </button>
          <button type="button" aria-pressed={tab === 'changes'} disabled={busy} onClick={() => {
            setTab('changes')
            if (!workspaces) void loadChanges()
          }}>
            <span>{t('changes')}</span>
          </button>
        </nav>
      </header>
      <div className={css.content}>
        {failed && <p role="alert" className={css.error}>{t('error')}</p>}
        {open && tab === 'activity' && <ActivityPane t={t} sessionTitle={sessionTitle}
          filter={activityFilter} setFilter={setActivityFilter} query={query} setQuery={setQuery}
          revision={activityRevision} ready={activityReady} returnTo={approvalTarget} restore={restoreActivity}
          close={close} packs={() => desktop.openDesktopSurface('extensions', { tab: 'work-packs' })}
          open={showSession} approvals={showApprovals} />}
        {tab === 'activity' || (tab === 'approvals' && !open) ? null : tab === 'approvals' ? <>
          {pendingError && <p className={css.error} role="status">{t('approvalUnavailable')}</p>}
          {!pendingError && (!pendingReady || (refreshing && !approvalTarget && !items.length)) &&
            <p className={css.loadingRow} role="status">{t('loading')}</p>}
          {approvalTarget && pendingReady && !pendingError && !failed && (refreshing || !foundTarget) &&
            <p ref={missingApproval} tabIndex={-1} className={css.mutedLine} role="status">{t(refreshing ? 'loading' : 'approvalGone')}</p>}
          {items.length === 0 ? pendingReady && !approvalTarget && !pendingError && !refreshing && <div className={css.emptyState}>
            <div className={css.emptyArt} data-dsh-inbox-empty="approvals" aria-hidden="true"><InboxEmptyArt variant="approvals" /></div>
            <strong>{t('empty')}</strong>
            <p>{t('emptyHint')}</p>
          </div> : <ApprovalTimer><ul className={css.list}>{items.map((item, index) => {
            const selected = approvalTarget === item.id
            const headingId = approvalListId + '-' + index
            const session = sessionTitle(item.sessionId).trim()
            return <li key={item.id} className={css.item} ref={selected ? selectedApproval : undefined}
              aria-current={selected || undefined} tabIndex={selected ? -1 : undefined}>
              <div className={css.approvalHeading}>
                <h3 id={headingId}>{session && session !== item.sessionId ? session : t('untitledSession')}</h3>
                {selected && <span className={css.selectedRequest}>{t('selectedRequest')}</span>}
                <WaitLabel t={t} waitingSince={item.waitingSince} />
              </div>
              <div className={css.approvalMeta}>
                <code id={headingId + '-tool'} className={css.toolPill}>{item.toolName}</code>
                <span className={css.previewNote}>
                  {t('redacted')}{item.argumentCount === undefined ? '' : ` · ${item.argumentCount} ${t('argsSuffix')}`}
                </span>
              </div>
              <div className={css.decision}>
                <button type="button" className={css.ghostBtn} onClick={() => showSession(item.sessionId)}>{t('session')}</button>
                <div className={css.actions}>
                  {(['rejected', 'allowed-once'] as const).map(value => <button type="button" key={value}
                    aria-describedby={headingId + ' ' + headingId + '-tool'}
                    className={value === 'rejected' ? css.danger : css.primary} disabled={busy || refreshing} onClick={() => void run(async () => {
                      await request('decision', { id: item.id, value })
                      pendingCursor.current = undefined
                      approvalRevision.current++
                      setItems(current => current.filter(row => row.id !== item.id))
                      if (selected) setApprovalTarget(undefined)
                      if (dialog.current?.open && document.activeElement === document.body) {
                        tabs.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
                      }
                    })}>{t(value === 'allowed-once' ? 'approve' : 'reject')}</button>)}
                </div>
              </div>
            </li>
          })}</ul></ApprovalTimer>}
        </> : <>
          {busy && <p className={css.loadingRow} role="status">{t('loading')}</p>}
          {workspaces?.length === 0 ? <div className={css.emptyState}>
            <div className={css.emptyArt} data-dsh-inbox-empty="changes" aria-hidden="true"><InboxEmptyArt variant="changes" /></div>
            <strong>{t('none')}</strong>
            <p>{t('noneHint')}</p>
          </div> : <>
            {workspaces?.map(workspace => <section className={css.item} key={changesRevision + ":" + workspace.id}>
              <div className={css.workspaceHead}>
                <h3>{workspace.title}</h3>
                {!workspace.unavailable && <span className={css.countPill}>{workspace.files.length} {t('filesUnit')}</span>}
              </div>
              {workspace.unavailable ? <p className={css.mutedLine}>{t('unavailable')}</p> : <>
                {workspace.truncated && <p className={css.truncated}>{t('truncated')}</p>}
                {!workspace.files.length && <p className={css.mutedLine}>{t('none')}</p>}
                <ul className={css.files}>{workspace.files.map(file => <li key={file.path}>
                  <FileDiff t={t} file={file} workspaceId={workspace.id} />
                </li>)}</ul>
              </>}
            </section>)}
            {nextOffset !== undefined && <button type="button" disabled={busy} onClick={() => void loadChanges(nextOffset)}>{t('more')}</button>}
          </>}
        </>}
      </div>
      <footer className={css.footer}>
        <ReminderSwitch t={t} />
        <button type="button" className={css.refreshBtn} aria-label={t('refresh')} aria-disabled={updating || busy} onClick={() => {
          if (updating || busy) return
          if (tab === 'changes') void loadChanges()
          else if (tab === 'activity') { setFailed(false); setActivityRefreshing(true); setActivityRevision(value => value + 1) }
          else { setFailed(false); void refresh() }
        }}>
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M16.5 8A6.8 6.8 0 1 0 16 13M16.5 3.5V8H12" />
          </svg>
          <span role="status">{t(updating ? 'refreshing' : 'refresh')}</span>
        </button>
      </footer>
    </div>
  </dialog>
}

export const inject = ['slots', 'locale', 'uiWorkspace', 'sessions']
export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register('agent-inbox', { zh, en }))
  if (hasDesktopPipe()) {
    ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
      name: 'conversation.session.header.actions', id: 'agent-workbench-activity', locale: 'agent-inbox',
    }, ({ t }: Locale) => <button type="button" className={css.activityEntry} data-workbench-activity
      title={t('activity')} aria-label={t('activity')} onClick={() => window.dispatchEvent(new Event('dsh:workbench:open'))}><InboxIcon size={16} /></button>))
  }
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'agent-inbox', locale: 'agent-inbox',
    inject: () => ({
      openSession: (id: string) => { void ctx.uiWorkspace.openSession(id as SessionId) },
      sessionTitle: (id: string) => (ctx.sessions as unknown as ISessions).list.getSnapshot().byId[id as SessionId]?.title ?? id,
    }),
  }, Inbox))
  ctx.slots.inject('web-ui.plugin.item', () => ctx.slots.register({
    name: 'web-ui.plugin.item', id: 'agent-inbox', order: 119, locale: 'agent-inbox',
  }, Settings))
}
