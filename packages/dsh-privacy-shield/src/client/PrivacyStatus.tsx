import { useState } from 'react'
import type { PrivacyState, SelfCheck } from '../core/types.ts'
import { runSelfCheck } from './api.ts'
import { en, type LocaleKey, type Translate } from './locales.ts'
import css from './privacy.module.css'

const paths = {
  shield: 'M12 2.5 20 6v5.2c0 5.1-3.4 8.3-8 10.3-4.6-2-8-5.2-8-10.3V6l8-3.5Z',
  shieldCheck: 'M12 2.5 20 6v5.2c0 5.1-3.4 8.3-8 10.3-4.6-2-8-5.2-8-10.3V6l8-3.5Z M8.5 11.6l2.3 2.4 4.8-5',
  settings: 'M4 7h4m4 0h8M4 17h8m4 0h4 M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M16 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  chevron: 'm7 10 5 5 5-5',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  tick: 'm5 12 4.5 4.5L19 7',
  dash: 'M6 12h12',
  scan: 'M8 4H5a1 1 0 0 0-1 1v3m12-4h3a1 1 0 0 1 1 1v3M4 16v3a1 1 0 0 0 1 1h3m8 0h3a1 1 0 0 0 1-1v-3M4 12h16',
}

export function PrivacyIcon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

export function SelfCheckButton({ t, compact = false }: { t: Translate; compact?: boolean }) {
  const [report, setReport] = useState<SelfCheck>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  return <div className={compact ? css.checkAction : undefined}>
    <button type="button" className={compact ? css.checkButton : undefined}
      aria-label={t('check')} aria-busy={busy} aria-disabled={busy} onClick={async () => {
        if (busy) return
        setBusy(true)
        setError(false)
        setReport(undefined)
        try { setReport(await runSelfCheck()) } catch { setError(true) } finally { setBusy(false) }
      }}>
      {compact && <PrivacyIcon name="scan" size={14}/>}
      <span>{t(busy ? 'checking' : compact ? 'quickCheck' : 'check')}</span>
      {compact && <PrivacyIcon name="arrow" size={14}/>}
    </button>
    <div role="status" className={compact ? css.checkResult : undefined}>
      {error && t('error')}
      {report && <ul aria-label={t('checks')} className={css.report}>
        {report.checks.map(({ id, passed }) => <li key={id} data-active={passed}>
          {Object.hasOwn(en, id) ? t(id as LocaleKey) : id} · {t(passed ? 'passed' : 'failed')}
        </li>)}
      </ul>}
    </div>
  </div>
}

export function LiveChecks({ state, t }: { state: PrivacyState; t: Translate }) {
  const c = state.officialChecks
  const items = [
    ['liveProduct', 'liveProductOff', c.productAnalyticsDisabled],
    ['liveSession', 'liveSessionOff', c.sessionLogUploadDisabled],
    ['liveInventory', 'liveInventoryOff', c.pluginInventoryDisabled],
    ['liveEnvironment', 'liveEnvironmentOff', state.envFirewall.mode !== 'inherit'],
  ] as const
  return <ul className={css.checks} aria-label={t('protections')}>{items.map(([key, offKey, active]) => {
    const label = t(active ? key : offKey)
    const detail = key === 'liveEnvironment' && active
      ? t('hidden') + ' ' + state.envFirewall.hiddenKeyNames.length
      : undefined
    return <li key={key} data-privacy-check="" data-active={active} data-tone={active ? 'healthy' : 'partial'}
      aria-label={detail ? label + ' · ' + detail : label} title={detail}>
      <span className={css.checkDot}><PrivacyIcon name={active ? 'tick' : 'dash'} size={12}/></span>
      <span>{label}</span>
    </li>
  })}</ul>
}
