import { useId, useState, type FormEvent, type ReactNode } from 'react'
import type { PolicyPatch, PrivacyMutation, PrivacyState } from '../core/types.ts'
import { changePrivacy, refresh, usePrivacyState } from './api.ts'
import { auditLabel, auditTarget, type LocaleKey, type Translate } from './locales.ts'
import { SelfCheckButton } from './PrivacyStatus.tsx'
import css from './privacy.module.css'

const desktopTransportKey = /^(?:DSH_DESKTOP_(?:PIPE_.+|SHUTDOWN_CONTROL|WORKSPACE_FILE_OPEN_TOKEN|PRIVACY_(?:MCP_ENV|LAUNCH_ENV))|DSH_WEB_CONTROL_TOKEN)$/iu
const completedNotice: Record<PrivacyMutation, LocaleKey> = {
  config: 'saved', 'repair-application': 'applicationRepaired', 'clear-audit': 'cleared', 'reset-anonymous-id': 'idReset',
}

function Flag({ label, value, change, disabled }: { label: string; value: boolean; change(v: boolean): void; disabled?: boolean }) {
  return <label className={css.row}><span>{label}</span><input type="checkbox" role="switch" checked={value}
    disabled={disabled} onChange={e => change(e.currentTarget.checked)}/></label>
}

function Choice<K extends LocaleKey>({ t, label, value, options, change }: {
  t: Translate; label: LocaleKey; value: K; options: readonly K[]; change(v: K): void
}) {
  return <label className={css.row}><span>{t(label)}</span><select value={value}
    onChange={e => change(e.currentTarget.value as K)}>
    {options.map(k => <option key={k} value={k}>{t(k)}</option>)}</select></label>
}

function EditableList({ t, label, values, change }: {
  t: Translate; label: LocaleKey; values: string[]; change(values: string[]): Promise<boolean>
}) {
  const [draft, setDraft] = useState('')
  const id = useId()
  async function add(e: FormEvent) {
    e.preventDefault()
    const value = draft.trim()
    if (value && await change([...new Set([...values, value])])) setDraft('')
  }
  return <details className={css.details}>
    <summary>{t(label)} ({values.length})</summary>
    <ul className={css.list}>{values.map(v => <li key={v}><code>{v}</code><button type="button"
      aria-label={t('remove') + ' ' + v} onClick={() => void change(values.filter(item => item !== v))}>{t('remove')}</button></li>)}</ul>
    <form onSubmit={add} className={css.editor}><label htmlFor={id}>{t(label)}</label>
      <input id={id} maxLength={253} spellCheck={false} value={draft} onChange={e => setDraft(e.currentTarget.value)}/>
      <button disabled={!draft.trim()}>{t('add')}</button></form>
  </details>
}

function Section({ title, children }: {title: string; children: ReactNode}) {
  return <section className={css.card} aria-label={title}><h3>{title}</h3>{children}</section>
}

function Audit({ state, t }: { state: PrivacyState; t: Translate }) {
  const [tab, setTab] = useState<'events' | 'domains'>('events')
  const id = useId()
  const events = state.recentAudit.filter(row => row.action !== 'allowed')
  return <>
    <div role="tablist" aria-label={t('network')} className={css.tabs}>
      {(['events','domains'] as const).map(key => <button type="button" role="tab" id={id + key} key={key}
        aria-selected={key === tab} aria-controls={id + '-panel'} tabIndex={key === tab ? 0 : -1}
        onClick={() => setTab(key)} onKeyDown={e => {
          if (!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return
          e.preventDefault()
          const next = e.key === 'Home' ? 'events' : e.key === 'End' ? 'domains' : key === 'events' ? 'domains' : 'events'
          setTab(next); document.getElementById(id + next)?.focus()
        }}>{t(key)}</button>)}
    </div>
    <div className={css.tableWrap} role="tabpanel" id={id + '-panel'} aria-labelledby={id + tab}>
      {tab === 'events' ? events.length ? <table><thead><tr>{(['time','layer','source','target','action','reason'] as const).map(k =>
        <th key={k} scope="col">{t(k)}</th>)}</tr></thead><tbody>{events.map(row => <tr key={row.id}>
        <td>{new Date(row.timestamp).toLocaleTimeString()}</td>
        <td>{auditLabel(t, 'layer', row.layer)}</td><td>{auditLabel(t, 'layer', row.source)}</td>
        <td>{auditTarget(t, row)}</td><td>{auditLabel(t, 'action', row.action)}</td><td>{auditLabel(t, 'reason', row.detailCode)}</td>
      </tr>)}</tbody></table> : <p>{t('empty')}</p> : state.outboundHosts.length ? <table><thead><tr>
        <th scope="col">{t('domains')}</th><th scope="col">{t('count')}</th><th scope="col">{t('lastSeen')}</th></tr></thead>
        <tbody>{state.outboundHosts.map(row => <tr key={row.host}><td>{row.host}</td><td>{row.requests}</td>
          <td>{new Date(row.lastSeenAt).toLocaleTimeString()}</td></tr>)}</tbody></table> : <p>{t('empty')}</p>}
    </div>
  </>
}

export function PrivacySettingsPage({ t }: { t: Translate }) {
  const {state, unavailable} = usePrivacyState()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<LocaleKey>()
  async function act(action: PrivacyMutation, patch?: PolicyPatch) {
    if (busy) return false
    setBusy(true); setNotice(undefined)
    try {
      await changePrivacy(action, patch)
      setNotice(completedNotice[action])
      return true
    } catch { setNotice('error'); return false } finally { setBusy(false) }
  }
  const save = (patch: PolicyPatch) => act('config', patch)
  if (!state) return <div className={css.page} role="status">{t(unavailable ? 'unavailable' : 'loading')}
    {unavailable && <button onClick={() => void refresh()}>{t('retry')}</button>}</div>
  const { officialKernel, communityTelemetry, environment, network, dlp, ui } = state.effectivePolicy
  return <div className={css.page} data-dsh-privacy-settings="">
    {state.applicationRecoveryRequired
      ? <div className={css.card}>
        <p role="status">{t('applicationRecoveryRequired')}</p>
        <p>{t('repairApplicationHelp')}</p>
        <button type="button" disabled={busy} onClick={() => void act('repair-application')}>{t('repairApplication')}</button>
      </div>
      : state.recovered && <p role="status">{t('recovered')}</p>}
    <fieldset aria-busy={busy} aria-disabled={busy} aria-label={t('title')}>
      <Section title={t('kernel')}>
        <p>{t('impact')}</p>
        {(['blockProductAnalytics','blockSessionLogUpload','blockPluginInventory','blockSessionTelemetryOtel'] as const).map(k =>
          <Flag key={k} label={t(k)} value={officialKernel[k]} change={v => void save({officialKernel: {[k]: v}})}/>)}
        <Choice t={t} label="anonymousIdPolicy" value={officialKernel.anonymousIdPolicy} options={['persisted','per-launch']}
          change={v => void save({officialKernel: {anonymousIdPolicy: v}})}/>
        <button type="button" onClick={() => void act('reset-anonymous-id')}>{t('reset')}</button>
        <h4>{t('community')}</h4><p>{t('communityHelp')}</p>
        <Flag label={t('community')} value={communityTelemetry.enabled && state.communityTelemetryAvailable} disabled={!state.communityTelemetryAvailable}
          change={enabled => void save({communityTelemetry: {enabled}})}/>
        {!state.communityTelemetryAvailable && <p>{t('buildOff')}</p>}
      </Section>
      <Section title={t('environment')}>
        <Choice t={t} label="envFirewallMode" value={environment.envFirewallMode} options={['core','strict','inherit']}
          change={envFirewallMode => void save({environment: {envFirewallMode}})}/>
        <p>{t('preserved')} · {state.envFirewall.preservedCoreCount}</p>
        <details className={css.details}><summary>{t('hidden')} ({state.envFirewall.hiddenKeyNames.length})</summary>
          <ul className={css.list}>{state.envFirewall.hiddenKeyNames.map(key => <li key={key}><code>{key}</code>
            {desktopTransportKey.test(key) ? <span>{t('reserved')}</span> : <button type="button" aria-label={t('allow') + ' ' + key} onClick={() => void save({environment: {
              allowedEnvKeys: [...new Set([...environment.allowedEnvKeys, key])],
            }})}>{t('allow')}</button>}</li>)}</ul></details>
        {(['allowedEnvKeys','extraBlockedEnvPatterns'] as const).map(k => <EditableList key={k} t={t} label={k} values={environment[k]}
          change={v => save({environment: {[k]: v}})}/>)}
        {(['disableDevContextPrompt','disableTimeContextPrompt','disableTmuxContextPrompt'] as const).map(k =>
          <Flag key={k} label={t(k)} value={officialKernel[k]} change={v => void save({officialKernel: {[k]: v}})}/>)}
        {(['foldUserHomeInPrompts','protectSensitivePaths'] as const).map(k =>
          <Flag key={k} label={t(k)} value={environment[k]} change={v => void save({environment: {[k]: v}})}/>)}
        <p>{t('sensitiveHelp')}</p>
        <Flag label={t('subprocessProxyEnabled')} value={network.subprocessProxyEnabled} change={subprocessProxyEnabled => void save({network: {subprocessProxyEnabled}})}/>
        <p>{t('proxyHelp')}</p>
        <EditableList t={t} label="subprocessAllowedHosts" values={network.subprocessAllowedHosts} change={subprocessAllowedHosts => save({network: {subprocessAllowedHosts}})}/>
      </Section>
      <Section title={t('dlp')}>
        <Choice t={t} label="dlpMode" value={dlp.mode} options={['warn-confirm','reversible-redact','off']} change={mode => void save({dlp: {mode}})}/>
        {(['apiKeys','privateKeys','connectionStrings','highEntropy','piiAndInternalNet'] as const).map(k =>
          <Flag key={k} label={t(k)} value={dlp.rules[k]} change={v => void save({dlp: {rules: {[k]: v}}})}/>)}
        <Flag label={t('bypassForLoopbackModels')} value={dlp.bypassForLoopbackModels} change={bypassForLoopbackModels => void save({dlp: {bypassForLoopbackModels}})}/>
      </Section>
      <Section title={t('network')}>
        {(['egressGuardEnabled','strictOfflineMode'] as const).map(k =>
          <Flag key={k} label={t(k)} value={network[k]} change={v => void save({network: {[k]: v}})}/>)}
        <p>{t('offlineHelp')}</p>
        {(['allowedHosts','blockedHosts'] as const).map(k => <EditableList key={k} label={k} t={t} values={network[k]} change={v => save({network: {[k]: v}})}/>)}
        <Flag label={t('showDockBadge')} value={ui.showDockBadge} change={showDockBadge => void save({ui: {showDockBadge}})}/>
        <p>{t('blocked')} {state.counters.blockedTotal} · {t('scrubbed')} {state.counters.scrubbedEnvVarsTotal} · {t('dlpWarnings')} {state.counters.dlpWarningsTotal}</p>
        <div className={css.actions}><SelfCheckButton t={t}/><button type="button" onClick={() => void act('clear-audit')}>{t('clear')}</button></div>
        <Audit state={state} t={t}/>
      </Section>
    </fieldset>
    <div role="status" className={css.notice}>{notice && t(notice)}</div>
  </div>
}
