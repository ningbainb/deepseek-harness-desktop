import { useEffect, useState } from 'react'
import { relayTraceView, type RelayTrace } from '../core/relay-delivery.ts'
import { RELAY_DIAGNOSTICS_PATH, type RelayDiagnosticsResponse } from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import { postRelay, watchRelayChanges } from './relay-client.ts'
import { SettingsPanel } from './SafePluginBoundary.tsx'
import { Button } from './settings-sdk-adapter.ts'
import css from './relay-onboarding.module.css'

type Props = { t: (key: RelayLocaleKey) => string }

export function RelayDiagnostics({ t }: Props) {
  const [open, setOpen] = useState(false)
  return <details className={css.detailsDisclosure} data-dsh-relay-diagnostics="" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('diagnosticsTitle')}</summary>
    {open && <SettingsPanel id="relay-diagnostics" t={t}><RecentRequests t={t} /></SettingsPanel>}
  </details>
}

function RecentRequests({ t }: Props) {
  const [rows, setRows] = useState<RelayTrace[]>([])
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<RelayLocaleKey>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setStatus(undefined)
    void postRelay<RelayDiagnosticsResponse>(RELAY_DIAGNOSTICS_PATH, {}, signal).then(result => {
      if (!signal.aborted) setRows(relayTraceView(result.traces))
    }).catch(() => {
      if (!signal.aborted) { setRows([]); setStatus('diagnosticsUnavailable') }
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    const stop = watchRelayChanges(() => {
      controller.abort()
      setRows([])
      setLoading(false)
      setStatus('diagnosticsChanged')
    })
    return () => {
      controller.abort()
      stop()
    }
  }, [revision])
  async function copy(row: RelayTrace) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(row))
      setStatus('interruptedCopied')
    } catch { setStatus('diagnosticsCopyFailed') }
  }
  return <div className={css.disclosureBody}>
    <p className={css.muted}>{t('diagnosticsHint')}</p>
    <div className={css.actions}>
      <Button size="sm" type="button" variant="outline" disabled={loading} onClick={() => setRevision(value => value + 1)}>
        {t(loading ? 'refreshing' : 'diagnosticsRefresh')}
      </Button>
      <span className={css.muted} role="status">{status ? t(status) : !loading && !rows.length ? t('diagnosticsEmpty') : null}</span>
    </div>
    {!!rows.length && <ol className={css.traceList} aria-label={t('diagnosticsTitle')}>
      {rows.map(row => <li key={row.id}>
        <div className={css.traceHead}>
          <time dateTime={new Date(row.startedAt).toISOString()}>{new Date(row.startedAt).toLocaleTimeString()}</time>
          <span>{t(`tracePurpose-${row.purpose}`)}</span>
          {row.attempt > 1 && <span>{t('diagnosticsAttempt').replace('{count}', String(row.attempt))}</span>}
          <strong>{t(`trace-${row.result}`)}</strong>
          {row.status && <span>HTTP {row.status}</span>}
          <Button size="sm" type="button" variant="outline" onClick={() => { void copy(row) }}>{t('diagnosticsCopy')}</Button>
        </div>
        <div className={css.traceHead}>
          {row.firstOutputMs !== undefined && <span>{t('diagnosticsFirst')} {row.firstOutputMs} ms</span>}
          {row.durationMs !== undefined && <span>{t('diagnosticsTotal')} {row.durationMs} ms</span>}
        </div>
        <div>{t(row.attached ? 'diagnosticsClient' : 'diagnosticsLocal')} <code>{row.id}</code></div>
        {row.firstId && <div>{t('diagnosticsOriginal')} <code>{row.firstId}</code></div>}
        {row.upstreamId && <div>{t('diagnosticsUpstream')} <code>{row.upstreamId}</code></div>}
      </li>)}
    </ol>}
  </div>
}
