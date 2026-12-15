import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { zh } from './locales.ts'
import { useActivity, type ReadActivity } from '../workbench/use-activity.ts'
import css from './pet.module.css'

const read: ReadActivity = async (cursor, signal) => {
  const response = await fetch('/api/dsh-agent-inbox/activity' + (cursor ? '?' + new URLSearchParams({ cursor }) : ''), { signal, cache: 'no-store', headers: { 'x-dsh-agent-inbox': '1' } })
  if (!response.ok) throw Error('unavailable')
  return response.json()
}
export type Frequency = 'off' | '5' | '30'
const pref = 'dsh:pet:task-reminders'
export function frequency(): Frequency {
  try {
    const value = localStorage.getItem(pref)
    if (value === 'off' || value === '5' || value === '30') return value
  } catch {}
  return '30'
}
type NoticeAction = 'workbench' | 'growth' | 'workflow-approval'
export function Companion({ t, open, close, interval, change }: {
  t(key: keyof typeof zh, values?: Record<string, string | number>): string
  open: boolean; close(): void; interval: Frequency; change(value: Frequency): void
}) {
  const { snapshot, failed } = useActivity(read)
  const previous = useRef<Set<string>>(undefined)
  const previousApprovals = useRef(0)
  const previousWorkflowApprovals = useRef(0)
  const previousGrowth = useRef(0)
  const last = useRef(0)
  const [notice, setNotice] = useState<{ text: string; action: NoticeAction } | null>(null)
  const [memPending, setMemPending] = useState(0)
  const [skillPending, setSkillPending] = useState(0)
  const [wfApprovalPending, setWfApprovalPending] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [chosen, setChosen] = useState('')
  const rows = snapshot?.rows ?? []
  const approvalCount = rows.filter(row => row.status === 'approval').length
  const totalApprovals = approvalCount + wfApprovalPending
  const growthPending = memPending + skillPending
  const completedCount = rows.filter(row => row.status === 'completed').length
  const current = rows.find(row => row.sessionId === chosen) ?? rows.find(row => row.status === 'running') ?? rows[0]

  const canRemindNow = (): boolean => {
    const hour = new Date().getHours()
    return interval !== 'off' && hour >= 8 && hour < 22 && Date.now() - last.current >= Number(interval) * 60000
  }

  // Lightweight growth-suggestion + Pilot workflow approval check.
  useEffect(() => {
    let active = true
    const pollGrowth = async () => {
      try {
        const [memRes, skillRes, wfRes] = await Promise.all([
          fetch('/api/dsh-memory/pending', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
          fetch('/api/dsh-task-board/v3/skill-automation', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
          fetch('/api/dsh-desktop-compat/workflows', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
        ])
        if (!active) return
        const memCount = Array.isArray(memRes?.items) ? memRes.items.length : 0
        const skillCount = Array.isArray(skillRes?.drafts)
          ? skillRes.drafts.length
          : Array.isArray(skillRes?.suggestions)
            ? skillRes.suggestions.length
            : 0
        const wfCount = Array.isArray(wfRes?.pendingApprovals) ? wfRes.pendingApprovals.length : 0
        const totalGrowth = memCount + skillCount
        setMemPending(memCount)
        setSkillPending(skillCount)
        setWfApprovalPending(wfCount)
        if (wfCount > previousWorkflowApprovals.current && wfCount > 0 && canRemindNow()) {
          last.current = Date.now()
          setNotice({ text: t('pet.workflowApprovalReminder', { count: wfCount }), action: 'workflow-approval' })
        } else if (totalGrowth > previousGrowth.current && previousGrowth.current >= 0 && totalGrowth > 0 && canRemindNow()) {
          last.current = Date.now()
          setNotice({ text: t('pet.growthReminder', { count: totalGrowth }), action: 'growth' })
        }
        previousWorkflowApprovals.current = wfCount
        previousGrowth.current = totalGrowth
      } catch {}
    }
    void pollGrowth()
    const timer = window.setInterval(() => { void pollGrowth() }, 120_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [interval, t])

  useEffect(() => {
    if (!snapshot) { previous.current = undefined; return }
    const terminal = snapshot.rows.filter(row => row.status === 'completed' || row.status === 'failed')
    const key = (row: typeof terminal[number]) => row.eventType + '/' + row.eventId + '/' + row.status
    const fresh = previous.current && terminal.find(row => !previous.current!.has(key(row)))
    previous.current = new Set(terminal.map(key))

    // Prioritize new pending approvals, then terminal task completion/failure.
    let nextNotice: { text: string; action: NoticeAction } | null = null
    if (approvalCount > previousApprovals.current && approvalCount > 0 && canRemindNow()) {
      nextNotice = { text: t('pet.approvalReminder', { count: approvalCount }), action: 'workbench' }
    } else if (fresh && canRemindNow()) {
      nextNotice = { text: t(fresh.status === 'completed' ? 'pet.completed' : 'pet.failed'), action: 'workbench' }
    }
    previousApprovals.current = approvalCount
    if (!nextNotice) return
    last.current = Date.now()
    setNotice(nextNotice)
    const timer = window.setTimeout(() => setNotice(null), 6500)
    return () => { window.clearTimeout(timer) }
  }, [snapshot, approvalCount, interval, t])

  function dispatch(name: string, detail?: unknown): boolean {
    const cancelled = !window.dispatchEvent(new CustomEvent(name, { cancelable: true, detail }))
    const missing = !cancelled
    setUnavailable(missing)
    if (cancelled) close()
    return cancelled
  }

  function openApprovals() {
    if (wfApprovalPending > 0 && approvalCount === 0) {
      if (!dispatch('dsh:task-board:open')) dispatch('dsh:workbench:open')
      return
    }
    dispatch('dsh:workbench:open')
  }

  function openGrowth() {
    if (skillPending > 0 && memPending === 0) {
      if (!dispatch('dsh:task-board:open', { openReview: true })) dispatch('dsh:memory:search')
      return
    }
    dispatch('dsh:memory:search')
  }

  function handleNoticeClick(action: NoticeAction) {
    setNotice(null)
    if (action === 'workbench') {
      dispatch('dsh:workbench:open')
    } else if (action === 'workflow-approval') {
      openApprovals()
    } else {
      openGrowth()
    }
  }
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const sheet = panel.current
    const anchor = sheet?.parentElement
    if (!open || !sheet || !anchor) return
    function place() {
      if (!sheet || !anchor) return
      const bounds = anchor.getBoundingClientRect()
      const { width, height } = sheet.getBoundingClientRect()
      const margin = 8
      const left = Math.max(margin, Math.min(bounds.right - width, innerWidth - width - margin))
      const preferredTop = bounds.top >= height + margin ? bounds.top - height : bounds.bottom
      const top = Math.max(margin, Math.min(preferredTop, innerHeight - height - margin))
      sheet.style.left = (left - bounds.left) + 'px'
      sheet.style.top = (top - bounds.top) + 'px'
    }
    place()
    const resize = new ResizeObserver(place)
    resize.observe(sheet)
    resize.observe(anchor)
    window.addEventListener('resize', place)
    return () => { resize.disconnect(); window.removeEventListener('resize', place) }
  }, [open])
  const pendingTotal = totalApprovals + growthPending
  if (!open) {
    return <>
      {pendingTotal > 0 && <span className={css.unreadDot} aria-hidden="true" title={String(pendingTotal)} />}
      {notice && (
        <div className={`${css.bubble} ${css.bubbleInteractive}`} role="status">
          <button type="button" className={css.bubbleAction} onClick={() => handleNoticeClick(notice.action)}>
            {notice.text}
          </button>
          <button type="button" className={css.bubbleDismiss} aria-label={t('pet.dismiss')} onClick={() => setNotice(null)}>×</button>
        </div>
      )}
    </>
  }
  return <section ref={panel} className={css.companion} role="dialog" aria-label={t('pet.companion')}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <header className={css.companionHead}>
      <strong>{t('pet.companion')}</strong>
      <button type="button" className={css.companionClose} aria-label={t('pet.close')} autoFocus onClick={close}>×</button>
    </header>
    <div className={css.companionStats} aria-label={t('pet.companion')}>
      <button type="button" className={css.companionStat} data-highlight={totalApprovals > 0 || undefined} onClick={openApprovals}>
        <strong>{totalApprovals}</strong>
        <span>{t('pet.statApproval')}</span>
      </button>
      <button type="button" className={css.companionStat} data-highlight={growthPending > 0 || undefined} onClick={openGrowth}>
        <strong>{growthPending}</strong>
        <span>{t('pet.statGrowth')}</span>
      </button>
      <button type="button" className={css.companionStat} onClick={() => dispatch('dsh:workbench:open')}>
        <strong>{completedCount}</strong>
        <span>{t('pet.statDone')}</span>
      </button>
    </div>
    {!snapshot && <span className={css.companionStatus} role="status">{t(failed ? 'pet.unavailable' : 'pet.state.loading')}</span>}
    {snapshot && current && <label className={css.companionField}>{t('pet.task')}
      <select value={current.sessionId} onChange={event => setChosen(event.target.value)}>
        {[...new Map(rows.map(row => [row.sessionId, row])).values()].map(row =>
          <option key={row.sessionId} value={row.sessionId}>{row.title ?? row.sessionId}</option>)}
      </select>
    </label>}
    <button type="button" className={css.companionRow} onClick={openApprovals}>
      {t('pet.tasks')} <small>{t('pet.pending', { count: totalApprovals })}</small>
    </button>
    <button type="button" className={css.companionRow} onClick={() => dispatch('dsh:task-board:open')}>
      {t('pet.workflowBoard')}
    </button>
    <button type="button" className={css.companionRow} onClick={openGrowth}>
      {t('pet.growthRow')} <small>{t('pet.growthCount', { count: growthPending })}</small>
    </button>
    <button type="button" className={css.companionRow} onClick={() => dispatch('dsh:memory:search')}>{t('pet.memory')}</button>
    {snapshot && current && (['side', 'btw'] as const).map(mode =>
      <button key={mode} type="button" className={css.companionRow}
        onClick={() => dispatch('dsh:open-session-aside', { mode, sessionId: current.sessionId })}>
        {t(mode === 'side' ? 'pet.side' : 'pet.btw')}
      </button>)}
    <footer className={css.companionFooter}>
      <label className={css.companionField}>{t('pet.reminders')}
        <select value={interval} onChange={event => {
          const value = event.target.value as Frequency
          try { localStorage.setItem(pref, value); change(value) } catch { setUnavailable(true) }
        }}>
          <option value="off">{t('pet.off')}</option>
          <option value="5">{t('pet.minutes', { n: 5 })}</option>
          <option value="30">{t('pet.minutes', { n: 30 })}</option>
        </select>
      </label>
    </footer>
    {unavailable && <p className={css.companionStatus} role="status">{t('pet.noAction')}</p>}
  </section>
}
