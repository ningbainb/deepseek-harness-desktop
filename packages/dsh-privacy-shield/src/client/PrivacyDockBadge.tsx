import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { PrivacyState } from '../core/types.ts'
import { usePrivacyState } from './api.ts'
import { auditLabel, auditTarget, type Translate } from './locales.ts'
import { LiveChecks, PrivacyIcon, SelfCheckButton } from './PrivacyStatus.tsx'
import css from './privacy.module.css'

function RecentActivity({ state, t }: { state: PrivacyState; t: Translate }) {
  const { blockedTotal, scrubbedEnvVarsTotal } = state.counters
  const events = state.recentAudit.filter(row => row.action !== 'allowed').slice(0, 3)
  return <details className={css.activity}>
    <summary className={css.activitySummary}>
      <span>{t('recentActivity')}</span>
      <span className={css.counts}>
        {blockedTotal > 0 && <span>{t('totalBlocked')} {blockedTotal}</span>}
        {scrubbedEnvVarsTotal > 0 && <span>{t('totalFiltered')} {scrubbedEnvVarsTotal}</span>}
      </span>
      <span className={css.chevron}><PrivacyIcon name="chevron" size={13}/></span>
    </summary>
    <div className={css.activityBody}>
      <h4 className={css.activityGroupTitle}>{t('domains')}</h4>
      {state.outboundHosts.length ? <ul className={css.activityRows}>{state.outboundHosts.slice(0, 4).map(row =>
        <li key={row.host}><span>{row.host}</span><span title={t('count')}>× {row.requests}</span></li>)}</ul>
        : <p className={css.activityNote}>{t('empty')}</p>}
      <h4 className={css.activityGroupTitle}>{t('recent')}</h4>
      {events.length ? <ul className={css.activityRows}>{events.map(row => <li key={row.id}>
        <span>{auditTarget(t, row)}</span><span title={auditLabel(t, 'reason', row.detailCode)}>{auditLabel(t, 'action', row.action)}</span>
      </li>)}</ul> : <p className={css.activityNote}>{t('empty')}</p>}
    </div>
  </details>
}

export function PrivacyDockBadge({ t, surface = 'dock' }: { t: Translate; surface?: 'hero' | 'dock' }) {
  const { state, unavailable } = usePrivacyState()
  const [mode, setMode] = useState<'closed' | 'preview' | 'pinned'>('closed')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const id = useId()
  const enabled = state?.effectivePolicy.ui.showDockBadge !== false
  const visible = enabled && mode !== 'closed'
  const clearTimer = () => clearTimeout(timer.current)
  const close = () => {
    clearTimer()
    setMode('closed')
  }

  useEffect(() => clearTimer, [])
  useEffect(() => { if (!enabled) { clearTimeout(timer.current); setMode('closed') } }, [enabled])
  useLayoutEffect(() => {
    const menu = panel.current
    const anchor = trigger.current
    if (!visible || !menu || !anchor) return
    const composer = surface === 'dock' && mode === 'preview'
      ? anchor.closest('[data-conversation-content]')?.querySelector('[data-composer-card]')
      : undefined
    // The native top layer escapes the composer's clipping containers and
    // retains the surrounding skin and keyboard tab order.
    menu.setAttribute('popover', 'manual')
    menu.showPopover()
    function place() {
      if (!menu || !anchor) return
      const rect = anchor.getBoundingClientRect()
      // A hover preview must leave the active input and send controls reachable.
      const aboveEdge = Math.min(rect.top, composer?.getBoundingClientRect().top ?? rect.top)
      const above = aboveEdge - 14
      const below = window.innerHeight - rect.bottom - 14
      const placeAbove = above >= below
      menu.style.maxHeight = Math.max(0, placeAbove ? above : below) + 'px'
      const idealLeft = surface === 'hero' ? rect.right - menu.offsetWidth : rect.left
      menu.style.left = Math.max(8, Math.min(idealLeft, window.innerWidth - menu.offsetWidth - 8)) + 'px'
      menu.style.top = placeAbove ? 'auto' : Math.max(8, rect.bottom + 6) + 'px'
      menu.style.bottom = placeAbove ? Math.max(8, window.innerHeight - aboveEdge + 6) + 'px' : 'auto'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(anchor)
    if (composer) observer.observe(composer)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      if (menu.matches(':popover-open')) menu.hidePopover()
    }
  }, [visible, mode, surface])
  useEffect(() => {
    if (!visible) return
    function outside(event: PointerEvent) { if (!root.current?.contains(event.target as Node)) close() }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        trigger.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [visible])

  if (!enabled) return null
  const checks = state?.officialChecks
  const protectedNow = checks && checks.productAnalyticsDisabled && checks.sessionLogUploadDisabled &&
    checks.pluginInventoryDisabled && checks.sessionTelemetryDisabled && state.envFirewall.mode !== 'inherit' && state.effectivePolicy.network.egressGuardEnabled
  const tone = !state ? 'neutral' : protectedNow ? 'healthy' : 'partial'
  const heading = !state ? t(unavailable ? 'unavailable' : 'loading')
    : !protectedNow ? t('shieldPartial') : state.effectivePolicy.network.strictOfflineMode ? t('shieldOffline') : t('shieldActive')
  return <div className={css.dock} ref={root} data-dsh-privacy-dock="" data-surface={surface}
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse') return
      clearTimer()
      if (mode === 'closed') timer.current = setTimeout(() => setMode(current => current === 'closed' ? 'preview' : current), 180)
    }}
    onPointerLeave={event => {
      if (event.pointerType !== 'mouse') return
      clearTimer()
      if (mode === 'preview') timer.current = setTimeout(() => {
        if (!panel.current?.contains(document.activeElement)) setMode(current => current === 'preview' ? 'closed' : current)
      }, 240)
    }}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close() }}>
    <button ref={trigger} type="button" className={css.pill} data-tone={tone} aria-haspopup="dialog"
      aria-label={heading} aria-expanded={visible} aria-controls={visible ? id : undefined}
      onClick={() => { clearTimer(); setMode(current => current === 'pinned' ? 'closed' : 'pinned') }}>
      <PrivacyIcon name="shield" size={surface === 'hero' ? 15 : 13}/>
      <span>{!state || !protectedNow || state.effectivePolicy.network.strictOfflineMode ? heading : t('shield')}</span>
      <span className={css.pillDot} aria-hidden="true"/>
    </button>
    {visible && <div id={id} role="dialog" aria-labelledby={id + '-title'} ref={panel} className={css.popover} data-tone={tone}
      onPointerDown={() => { clearTimer(); setMode('pinned') }}>
      <header className={css.popHeader}>
        <span className={css.shieldTile}><PrivacyIcon name={protectedNow ? 'shieldCheck' : 'shield'} size={18}/></span>
        <h3 id={id + '-title'} className={css.popTitle}>{heading}</h3>
        <button type="button" className={css.settingsLink} title={t('openSettings')} aria-label={t('openSettings')}
          onClick={() => { close(); window.dispatchEvent(new Event('dsh-privacy-shield:open-settings')) }}>
          <PrivacyIcon name="settings" size={16}/>
        </button>
      </header>
      {state && <>
        <LiveChecks state={state} t={t}/>
        <RecentActivity state={state} t={t}/>
        <SelfCheckButton t={t} compact/>
      </>}
    </div>}
  </div>
}
