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
  try { const value = localStorage.getItem(pref); if (value === '5' || value === '30') return value } catch {}
  return 'off'
}
export function Companion({ t, open, close, interval, change }: {
  t(key: keyof typeof zh, values?: Record<string, string | number>): string
  open: boolean; close(): void; interval: Frequency; change(value: Frequency): void
}) {
  const { snapshot, failed } = useActivity(read)
  const previous = useRef<Set<string>>()
  const last = useRef(0)
  const [notice, setNotice] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [chosen, setChosen] = useState('')
  const rows = snapshot?.rows ?? []
  const current = rows.find(row => row.sessionId === chosen) ?? rows.find(row => row.status === 'running') ?? rows[0]
  useEffect(() => {
    if (!snapshot) { previous.current = undefined; return }
    const terminal = snapshot.rows.filter(row => row.status === 'completed' || row.status === 'failed')
    const key = (row: typeof terminal[number]) => row.eventType + '/' + row.eventId + '/' + row.status
    const fresh = previous.current && terminal.find(row => !previous.current!.has(key(row)))
    previous.current = new Set(terminal.map(key))
    const hour = new Date().getHours()
    if (!fresh || interval === 'off' || hour < 8 || hour >= 22 || Date.now() - last.current < Number(interval) * 60000) return
    last.current = Date.now()
    setNotice(t(fresh.status === 'completed' ? 'pet.completed' : 'pet.failed'))
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => { window.clearTimeout(timer); setNotice('') }
  }, [snapshot, interval, t])
  function dispatch(name: string, detail?: unknown) {
    const missing = window.dispatchEvent(new CustomEvent(name, { cancelable: true, detail }))
    setUnavailable(missing)
    if (!missing) close()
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
  if (!open) return notice ? <span className={css.bubble} role="status">{notice}</span> : null
  return <section ref={panel} className={css.companion} role="dialog" aria-label={t('pet.companion')}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <header className={css.companionHead}>
      <strong>{t('pet.companion')}</strong>
      <button type="button" className={css.companionClose} aria-label={t('pet.close')} autoFocus onClick={close}>×</button>
    </header>
    {!snapshot && <span className={css.companionStatus} role="status">{t(failed ? 'pet.unavailable' : 'pet.state.loading')}</span>}
    {snapshot && <>
      {current && <label className={css.companionField}>{t('pet.task')}
        <select value={current.sessionId} onChange={event => setChosen(event.target.value)}>
          {[...new Map(rows.map(row => [row.sessionId, row])).values()].map(row =>
            <option key={row.sessionId} value={row.sessionId}>{row.title ?? row.sessionId}</option>)}
        </select>
      </label>}
      <button type="button" className={css.companionRow} onClick={() => dispatch('dsh:workbench:open')}>
        {t('pet.tasks')} <small>{t('pet.pending', { count: rows.filter(row => row.status === 'approval').length })}</small>
      </button>
      <button type="button" className={css.companionRow} onClick={() => dispatch('dsh:memory:search')}>{t('pet.memory')}</button>
      {current && (['side', 'btw'] as const).map(mode =>
        <button key={mode} type="button" className={css.companionRow}
          onClick={() => dispatch('dsh:open-session-aside', { mode, sessionId: current.sessionId })}>
          {t(mode === 'side' ? 'pet.side' : 'pet.btw')}
        </button>)}
    </>}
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
