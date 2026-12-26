import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  RELAY_CONFIGURE_PATH,
  RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_CONNECT_CANCEL_PATH,
  RELAY_DESKTOP_OVERVIEW_PATH,
  RELAY_FEATURED_MODELS,
  isPendingBaiModel,
  type RelayConnection, type RelayConnectResponse,
  type RelayDesktopOverviewResponse,
  RELAY_HOME_URL, RELAY_KEYS_URL,
  RELAY_PROVIDER_ID,
  RELAY_REMOVE_PATH,
  RELAY_REFRESH_PATH,
  RELAY_SIGN_UP_URL,
  RELAY_STATUS_PATH,
  RELAY_WALLET_URL,
  type RelayResponse,
  type RelayStatusResponse,
} from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import { reportFeatureEvent } from './feature-telemetry.ts'
import { useRelayBrowser } from './use-relay-browser.ts'
import { announceRelayModels, postRelay as postJson, RelayClientError } from './relay-client.ts'
import { relayErrorText } from './relay-error-text.ts'
import { RelayLastSync } from './RelayLastSync.tsx'
import { chatGptAuthClient } from './chatgpt-auth-client.ts'
import { RelayModelChoice, type DefaultModelScope } from './RelayModelChoice.tsx'
import { Button } from './settings-sdk-adapter.ts'
import css from './relay-onboarding.module.css'

export type RelayOnboardingCardProps = PropsLocale<'relay-onboarding'> & {
  compact?: boolean
  defaultModelScope?: DefaultModelScope
  subscribeCodexCredential?: (listener: () => void) => () => void
}

function defaultModelText(snapshot: ReturnType<DefaultModelScope['getSnapshot']> | undefined, status: RelayStatusResponse | null,
  t: (key: RelayLocaleKey) => string, subscribeCodexCredential: RelayOnboardingCardProps['subscribeCodexCredential']): ReactNode {
  if (snapshot?.status === 'loading') return t('defaultModelLoading')
  if (snapshot?.status !== 'ready') return t('defaultModelUnavailable')
  const selected = snapshot.value
  if (!selected?.provider || !selected.model) return t('defaultModelEmpty')
  if (isPendingBaiModel(selected)) return t('defaultModelBaiSignIn')
  if (selected.provider === RELAY_PROVIDER_ID) {
    return `${t('title')} · ${status?.models.find(model => model.id === selected.model)?.name ?? selected.model}`
  }
  if (selected.provider === 'deepseek-official' || selected.provider === 'deepseek-account') return `DeepSeek · ${selected.model}`
  if (selected.provider === 'openai-codex') {
    return <CodexDefaultLabel key={selected.model} model={selected.model} t={t} subscribe={subscribeCodexCredential} />
  }
  return `${selected.provider} · ${selected.model}`
}

function CodexDefaultLabel({ model, t, subscribe }: {
  model: string
  t: (key: RelayLocaleKey) => string
  subscribe: RelayOnboardingCardProps['subscribeCodexCredential']
}): string {
  const [credential, setCredential] = useState<'loading' | 'unavailable' | 'signed-in' | 'signed-out'>('loading')
  useEffect(() => {
    let revision = 0
    const refresh = () => {
      const request = ++revision
      setCredential('loading')
      void chatGptAuthClient.state().then(state => {
        if (request === revision) setCredential(state.configured ? 'signed-in' : 'signed-out')
      }, () => {
        if (request === revision) setCredential('unavailable')
      })
    }
    const unsubscribe = subscribe?.(refresh)
    refresh()
    return () => { revision++; unsubscribe?.() }
  }, [subscribe])
  if (credential === 'signed-in') return `Codex · ${model}`
  if (credential === 'signed-out') return t('defaultModelCodexSignIn')
  return t(credential === 'loading' ? 'defaultModelLoading' : 'defaultModelUnavailable')
}

type BaiAcquisitionOutcome = 'viewed' | 'started' | 'succeeded' | 'failed' | 'continued'
type BaiAcquisitionDetail = 'entry' | 'browser' | 'manual' | 'model-picker'

function reportBaiAcquisition(outcome: BaiAcquisitionOutcome, detail: BaiAcquisitionDetail): void {
  try {
    const dock = (globalThis as unknown as {
      dshDockSettings?: { recordBaiAcquisitionEvent?: (outcome: BaiAcquisitionOutcome, detail: BaiAcquisitionDetail) => unknown }
    }).dshDockSettings
    if (typeof dock?.recordBaiAcquisitionEvent === 'function') {
      void Promise.resolve(dock.recordBaiAcquisitionEvent(outcome, detail)).catch(() => {})
      return
    }
    reportFeatureEvent({ feature: 'bai-connect', outcome, detail })
  } catch {}
}
function countText(template: string, count: number): string {
  return template.replace('{count}', String(count))
}

function errorText(code: string, t: (key: RelayLocaleKey) => string): string {
  return relayErrorText(code, t)
}

function statusText(status: RelayStatusResponse | null, loading: boolean, t: (key: RelayLocaleKey) => string): string {
  if (loading) return t('statusLoading')
  if (status === null) return t('statusUnavailable')
  if (status.sync?.error === 'relay-auth') return t('statusSignInAgain')
  if (status.configured && status.sync?.phase === 'failed') return t('statusCachedModels')
  if (status.sync?.phase === 'refreshing') return t('refreshingModels')
  if (status.configured) return t('statusReady')
  if (status.profileConfigured) return t('statusProfileOnly')
  if (status.credentialConfigured) return t('statusCredentialOnly')
  return t('statusEmpty')
}

export function RelayOnboardingCard(props: RelayOnboardingCardProps) {
  const { t, compact = false, defaultModelScope, subscribeCodexCredential } = props
  const buttonSize = compact ? 'sm' : 'md'
  const [expanded, setExpanded] = useState(!compact)
  const [showModels, setShowModels] = useState(false)
  const [status, setStatus] = useState<RelayStatusResponse | null>(null)
  const [v1Overview, setV1Overview] = useState<RelayDesktopOverviewResponse | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | undefined>()
  // A pending account read must not overwrite a later browser or form error.
  const [statusError, setStatusError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [connection, setConnection] = useState<RelayConnection>({ phase: 'idle' })
  const initialStatus = useRef(true)
  const connectionRevision = useRef(0)
  const starting = useRef(false)
  const cancelling = useRef<number | undefined>(undefined)
  const statusRevision = useRef(0)
  const connecting = ['starting', 'pending', 'connecting'].includes(connection.phase)
  const defaultModel = useSyncExternalStore(
    useCallback((listener: () => void) => defaultModelScope?.subscribe(listener) ?? (() => {}), [defaultModelScope]),
    useCallback(() => defaultModelScope?.getSnapshot(), [defaultModelScope]),
  )

  const loadStatus = useCallback(async (): Promise<void> => {
    const revision = ++statusRevision.current
    setLoading(true)
    try {
      const next = await postJson<RelayStatusResponse>(RELAY_STATUS_PATH, {})
      if (revision !== statusRevision.current) return
      setStatus(next)
      setV1Overview(null)
      if (next.configured && next.sync?.error !== 'relay-auth') {
        void postJson<RelayDesktopOverviewResponse>(RELAY_DESKTOP_OVERVIEW_PATH, {})
          .then(overview => {
            if (revision === statusRevision.current && overview.state === 'available') {
              setV1Overview(overview)
            } else if (revision === statusRevision.current) {
              setV1Overview(null)
            }
          })
          .catch(() => {
            if (revision === statusRevision.current) setV1Overview(null)
          })
      }
      if (initialStatus.current && next.configured) setExpanded(false)
      initialStatus.current = false
      setStatusError(undefined)
    } catch (reason) {
      if (revision !== statusRevision.current) return
      initialStatus.current = false
      setStatus(null)
      setV1Overview(null)
      setStatusError(errorText(reason instanceof RelayClientError ? reason.code : 'request-failed', t))
    } finally {
      if (revision === statusRevision.current) setLoading(false)
    }
  }, [t])

  useEffect(() => {
    let disposed = false
    reportBaiAcquisition('viewed', 'entry')
    void loadStatus()
    const revision = connectionRevision.current
    void postJson<RelayConnectResponse>(RELAY_CONNECT_STATUS_PATH, {}).then(result => {
      if (!disposed && revision === connectionRevision.current) setConnection(result.connection)
    }).catch(() => {})
    return () => { disposed = true; connectionRevision.current++; statusRevision.current++ }
  }, [loadStatus])

  useEffect(() => {
    if (status?.sync?.phase !== 'refreshing' || loading) return
    const timer = setTimeout(() => { void loadStatus() }, 1_500)
    return () => clearTimeout(timer)
  }, [status, loading, loadStatus])

  const updateConnection = useCallback((next: RelayConnection) => {
    setConnection(next)
    if (['pending', 'connecting', 'starting'].includes(next.phase)) return
    connectionRevision.current++
    if (next.phase === 'connected') {
      reportBaiAcquisition('succeeded', 'browser')
      setApiKey('')
      setNotice(t('connected'))
      announceRelayModels('browser', next.returnReceipt)
      void loadStatus()
    }
  }, [loadStatus, t])

  // Subscribe before the first interactive paint. A browser can return focus
  // immediately, including while a previous status request is still pending.
  useLayoutEffect(() => {
    if (!connecting) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    let checking = false
    let focusPending = false
    const poll = async () => {
      if (disposed) return
      if (checking) { focusPending = true; return }
      clearTimeout(timer)
      if (starting.current) { timer = setTimeout(() => { void poll() }, 1000); return }
      checking = true
      const revision = connectionRevision.current
      try {
        const result = await postJson<RelayConnectResponse>(RELAY_CONNECT_STATUS_PATH, {})
        if (disposed) return
        if (revision !== connectionRevision.current) {
          timer = setTimeout(() => { void poll() }, 1000)
          return
        }
        updateConnection(result.connection)
        if (['pending', 'connecting', 'starting'].includes(result.connection.phase)) timer = setTimeout(() => { void poll() }, 1000)
        else focusPending = false
      } catch { if (!disposed) timer = setTimeout(() => { void poll() }, 2000) }
      finally {
        checking = false
        if (focusPending && !disposed) {
          focusPending = false
          void poll()
        }
      }
    }
    const checkNow = () => { void poll() }
    window.addEventListener('focus', checkNow)
    timer = setTimeout(checkNow, 1000)
    return () => { disposed = true; clearTimeout(timer); window.removeEventListener('focus', checkNow) }
  }, [connecting, updateConnection])

  const openBrowser = useRelayBrowser(t('errorOpenBrowser'), setError)

  const connect = async () => {
    if (starting.current || connecting || refreshing || saving || clearing) return
    starting.current = true
    const revision = ++connectionRevision.current
    reportBaiAcquisition('started', 'browser')
    setConnection({ phase: 'starting' }); setError(undefined); setNotice(undefined)
    try {
      const result = await postJson<RelayConnectResponse>(RELAY_CONNECT_PATH, {})
      if (revision !== connectionRevision.current) return
      setConnection(result.connection)
      if (result.connection.url) openBrowser(result.connection.url)
    } catch {
      if (revision !== connectionRevision.current) return
      reportBaiAcquisition('failed', 'browser'); setConnection({ phase: 'failed' }); setError(t('errorConnect'))
    } finally { starting.current = false }
  }
  const cancel = async () => {
    const revision = connectionRevision.current
    if (cancelling.current === revision) return
    cancelling.current = revision
    try {
      const result = await postJson<RelayConnectResponse>(RELAY_CONNECT_CANCEL_PATH, {})
      if (revision !== connectionRevision.current) return
      connectionRevision.current++
      updateConnection(result.connection)
    }
    catch { if (revision === connectionRevision.current) setError(t('errorConnect')) }
    finally { if (cancelling.current === revision) cancelling.current = undefined }
  }

  const configure = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (saving || clearing || connecting || refreshing) return
    if (apiKey.trim() === '') {
      setError(t('errorInvalidKey'))
      return
    }
    setSaving(true)
    reportBaiAcquisition('started', 'manual')
    setError(undefined)
    setNotice(undefined)
    void postJson<RelayResponse>(RELAY_CONFIGURE_PATH, { apiKey }).then(async result => {
      if (!('modelCount' in result)) throw new RelayClientError('malformed-response')
      setApiKey('')
      reportBaiAcquisition('succeeded', 'manual')
      setNotice(t('saved'))
      announceRelayModels()
      await loadStatus()
    }).catch(reason => {
      reportBaiAcquisition('failed', 'manual')
      setError(errorText(reason instanceof RelayClientError ? reason.code : 'request-failed', t))
    }).finally(() => setSaving(false))
  }

  const clear = (): void => {
    if (saving || clearing || connecting || refreshing || typeof window === 'undefined' || !window.confirm(t('confirmClear'))) return
    setClearing(true)
    setError(undefined)
    setNotice(undefined)
    void postJson<RelayResponse>(RELAY_REMOVE_PATH, {}).then(async () => {
      setNotice(t('statusEmpty'))
      await loadStatus()
    }).catch(reason => {
      setError(errorText(reason instanceof RelayClientError ? reason.code : 'request-failed', t))
    }).finally(() => setClearing(false))
  }

  const canWrite = status?.writable === true && !loading && !refreshing && status.sync?.phase !== 'refreshing'
  const configured = status?.configured === true
  const authExpired = status?.sync?.error === 'relay-auth'
  const authorized = configured && !authExpired
  const cached = authorized && status.sync?.phase === 'failed'
  const syncError = status?.sync?.phase === 'failed' ? errorText(status.sync.error ?? 'request-failed', t) : undefined
  const otherError = error === syncError ? statusError : error ?? statusError
  const showClear = status?.profileConfigured === true || status?.credentialConfigured === true
  const isZh = /[\u4e00-\u9fff]/.test(t('title'))
  const familyOf = (id: string) => id.split('-')[0] || 'deepseek'
  const badgeClass = authExpired || cached ? css.badgeWarn : authorized ? css.badgeReady : css.badge

  const continueToModels = (): void => {
    if (!showModels) reportBaiAcquisition('continued', 'model-picker')
    setShowModels(!showModels)
  }

  const refresh = (): void => {
    if (saving || clearing || refreshing || connecting || !status?.configured) return
    setRefreshing(true)
    setError(undefined)
    setNotice(undefined)
    void postJson<RelayResponse>(RELAY_REFRESH_PATH, {}).then(async () => {
      announceRelayModels()
      await loadStatus()
      setNotice(t('refreshed'))
    }).catch(async reason => {
      setError(errorText(reason instanceof RelayClientError ? reason.code : 'request-failed', t))
      await loadStatus()
    }).finally(() => setRefreshing(false))
  }

  return (
    <section className={compact ? `${css.card} ${css.compact}` : css.card} data-relay-onboarding-card="true" data-dock-dirty={apiKey.trim() !== '' ? 'true' : undefined}>
      {compact && defaultModelScope && <dl className={css.defaultModel} data-dsh-default-model aria-live="polite">
        <dt>{t('defaultModel')}</dt>
        <dd>{defaultModelText(defaultModel, status, t, subscribeCodexCredential)}</dd>
      </dl>}
      <header className={css.header}>
        <button type="button" className={css.collapse} aria-expanded={expanded} aria-controls="dsh-relay-content" aria-label={t(expanded ? 'collapseRelay' : 'expandRelay')} title={t(expanded ? 'collapseRelay' : 'expandRelay')} onClick={() => setExpanded(value => !value)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d={expanded ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className={css.headerCopy}>
          <div className={css.titleRow}>
            <h3 className={css.title}>{t('title')}</h3>
            <span className={badgeClass} aria-live="polite">{refreshing ? t('refreshingModels') : statusText(status, loading, t)}</span>
          </div>
          <p className={css.description}>{t('description')} <a className={css.siteLink} href={RELAY_HOME_URL} target="_blank" rel="noreferrer"
            onClick={event => { event.preventDefault(); openBrowser(RELAY_HOME_URL) }}>{t('visitSite')}</a></p>
        </div>
        {!expanded && <div className={css.actions}>
          {cached && <Button type="button" size={buttonSize} variant="outline" disabled={!canWrite || connecting || saving || clearing} onClick={refresh}>{refreshing ? t('refreshing') : t('refreshModels')}</Button>}
          {authorized
            ? <Button type="button" size={buttonSize} variant="outline" aria-expanded={showModels} onClick={continueToModels}>{t('chooseModel')}</Button>
            : <Button type="button" size={buttonSize} variant="primary" disabled={!canWrite || saving || clearing}
                onClick={() => {
                  setExpanded(true)
                  if (!connecting) void connect()
                  else if (connection.url) openBrowser(connection.url)
                }}>
                {t(connecting ? 'continueBrowser' : authExpired ? 'reconnect' : 'connect')}
              </Button>}
        </div>}
      </header>
      {status === null && !loading && <div className={css.actions}>
        <Button type="button" size={buttonSize} variant="outline" onClick={() => { void loadStatus() }}>{t('retryStatus')}</Button>
      </div>}
      {syncError && <div className={css.syncFeedback} role="alert">
        <span>{syncError}</span>
        {cached && <RelayLastSync at={status.sync?.updatedAt} label={t('lastModelSync')} isZh={isZh} />}
      </div>}
      {authorized && showModels && <RelayModelChoice buttonSize={buttonSize} models={status.models} scope={status.writable ? defaultModelScope : undefined} snapshot={defaultModel} t={t} />}
      <div id="dsh-relay-content" className={css.body} hidden={!expanded}>
      {!configured && !authExpired && !connecting && <div className={css.showcasePanel}>
        <div className={css.featuredSection} data-relay-featured-models="true">
          <span className={css.featuredLabel}>{t('featuredModelsTitle')}</span>
          <div className={css.featuredGrid}>
            {RELAY_FEATURED_MODELS.map(model => (
              <span key={model.id} className={css.modelChip} data-family={familyOf(model.id)}>
                <span className={css.modelChipName}>{model.name}</span>
                <span className={css.modelChipTag}>{isZh ? model.tagZh : model.tagEn}</span>
              </span>
            ))}
          </div>
        </div>
        <div className={css.benefits} aria-label={t('benefitsLabel')}>
          <span>{t('benefitSync')}</span>
          <span>{t('benefitLocal')}</span>
          <span>{t('benefitRevoke')}</span>
        </div>
      </div>}

      {connecting && <div className={css.connectingBanner} data-phase={connection.phase}>
        <div className={css.connectingHead}>
          <span className={css.connectingPulse} aria-hidden="true" />
          <p role="status" className={css.connectingMessage}>{connection.phase === 'connecting' ? t('syncingModels') : t('waitingBrowser')}</p>
        </div>
        <div className={css.connectingProgress} aria-hidden="true">
          <span data-active={connection.phase !== 'connecting' ? 'true' : 'done'}>{isZh ? '1. 浏览器登录授权' : '1. Browser sign-in'}</span>
          <span className={css.connectingArrow}>→</span>
          <span data-active={connection.phase === 'connecting' ? 'true' : 'pending'}>{isZh ? '2. 验证并同步模型' : '2. Verify & sync models'}</span>
        </div>
      </div>}

      <div className={css.actions}>
        {authorized
          ? <>
              <Button type="button" size={buttonSize} variant="primary" aria-expanded={showModels} onClick={continueToModels}>{t('chooseModel')}</Button>
              <Button type="button" size={buttonSize} variant="outline" disabled={!canWrite || connecting || saving || clearing || refreshing} onClick={refresh}>{refreshing ? t('refreshing') : t('refreshModels')}</Button>
              <Button type="button" size={buttonSize} variant="outline" disabled={!canWrite || connecting || saving || clearing} onClick={() => { void connect() }}>{t('reconnect')}</Button>
            </>
          : !connecting && <Button type="button" size={buttonSize} variant="primary" className={css.primaryWide} disabled={!canWrite || saving || clearing} onClick={() => { void connect() }}>{t(configured || authExpired ? 'reconnect' : 'connect')}</Button>}
        {connection.phase === 'pending' && <>
          {connection.url && <Button type="button" size={buttonSize} variant="primary" onClick={() => { if (connection.url) openBrowser(connection.url) }}>{t('continueBrowser')}</Button>}
          <Button type="button" size={buttonSize} variant="outline" onClick={() => { void cancel() }}>{t('cancelConnect')}</Button>
        </>}
        {showClear && authorized && <Button type="button" size={buttonSize} variant="outline" className={css.subtleDanger} disabled={!canWrite || saving || clearing || connecting} onClick={clear}>{clearing ? t('clearing') : t('clear')}</Button>}
      </div>
      {connection.phase === 'expired' && <p role="status" className={css.statusWarn}>{t('expiredConnect')}</p>}
      {connection.phase === 'failed' && <p role="alert" className={css.error}>{relayErrorText(connection.errorCode, t, 'errorConnect')}</p>}

      {status !== null && status.modelCount > 0 && (
        <div className={css.syncedCatalog}>
          <p className={css.syncedCatalogHead}>
            <strong>{countText(t('modelCount'), status.modelCount)}</strong>
            <span>{t('models')}</span>
          </p>
          <div className={css.syncedModelChips}>
            {status.models.slice(0, 8).map(model => (
              <span key={model.id} className={css.syncedModelPill} title={model.id}>{model.name}</span>
            ))}
            {status.modelCount > 8 && <span className={css.syncedModelMore}>+{status.modelCount - 8}</span>}
          </div>
        </div>
      )}

      {authorized && v1Overview?.state === 'available' && (v1Overview.balances?.length || v1Overview.routes?.length) ? (
        <div className={css.v1OverviewCard} data-dsh-bai-v1-overview="true">
          <div className={css.v1OverviewHead}>
            <strong>{isZh ? '账户余额与服务状态' : 'Balance & service status'}</strong>
            {v1Overview.stale && <span className={css.v1StaleTag}>{isZh ? '上次读取' : 'Cached'}</span>}
          </div>
          {v1Overview.balances && v1Overview.balances.length > 0 && (
            <div className={css.v1BalanceRow}>
              {v1Overview.balances.map(entry => (
                <span key={entry.currency} className={css.v1BalanceChip}>
                  <span>{isZh ? '可用' : 'Available'} {entry.formattedAvailable}</span>
                  {entry.formattedReserved && <small>{isZh ? `预留 ${entry.formattedReserved}` : `Reserved ${entry.formattedReserved}`}</small>}
                </span>
              ))}
            </div>
          )}
          {v1Overview.routes && v1Overview.routes.length > 0 && (
            <div className={css.v1RouteRow}>
              {v1Overview.routes.slice(0, 4).map(route => (
                <span key={`${route.provider}/${route.model}`} className={css.v1RoutePill} data-route-status={route.status}>
                  {route.model} · {route.status === 'available' ? (isZh ? '正常' : 'OK') : route.status === 'degraded' ? (isZh ? '波动' : 'Degraded') : (isZh ? '不可用' : 'Down')}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <div className={css.disclosureGroup}>
        <details className={css.detailsDisclosure}>
          <summary>{t('detailsSummary')}</summary>
          <div className={css.disclosureBody}>
            <p className={css.notice}>{t('notice')}</p>
            <p className={css.muted}>{t('autoRefreshNotice')}</p>
            {!configured && <section className={css.section}>
              <strong>{t('stepsTitle')}</strong>
              <ol className={css.steps}>
                <li>{t('step1')}</li>
                <li>{t('step2')}</li>
                <li>{t('step3')}</li>
              </ol>
            </section>}
          </div>
        </details>

        <details className={css.accountTools}>
          <summary>{t('accountTools')}</summary>
          <div className={css.disclosureBody}>
            <div className={css.links}>
              <a
                href={RELAY_SIGN_UP_URL}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  openBrowser(RELAY_SIGN_UP_URL)
                }}
              >
                {t('openRegister')}
              </a>
              <a
                href={RELAY_WALLET_URL}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  openBrowser(RELAY_WALLET_URL)
                }}
              >
                {t('openWallet')}
              </a>
              <a
                href={RELAY_KEYS_URL}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  openBrowser(RELAY_KEYS_URL)
                }}
              >
                {t('openKeys')}
              </a>
            </div>
          </div>
        </details>

        <details className={css.manual}>
          <summary>{t('manualConnect')}</summary>
          <div className={css.disclosureBody}>
            <form className={css.form} onSubmit={configure}>
              <label className={css.label} htmlFor="dsh-relay-api-key">{t('keyLabel')}</label>
              <div className={css.manualFormRow}>
                <input
                  id="dsh-relay-api-key"
                  className={css.input}
                  type="password"
                  value={apiKey}
                  maxLength={4096}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('keyPlaceholder')}
                  disabled={!canWrite || saving || clearing || connecting}
                  onChange={event => setApiKey(event.target.value)}
                />
                <Button type="submit" data-dock-save="true" size={buttonSize} variant="primary" disabled={!canWrite || saving || clearing || connecting}>
                  {saving ? t('saving') : t('save')}
                </Button>
              </div>
            </form>
          </div>
        </details>
      </div>

      {showClear && !authorized && <div className={css.actions}><Button type="button" size={buttonSize} variant="outline" className={css.subtleDanger} disabled={!canWrite || saving || clearing || connecting} onClick={clear}>{clearing ? t('clearing') : t('clear')}</Button></div>}

      {status?.writable === false && <p className={css.muted}>{t('readonly')}</p>}
      {notice !== undefined && <p className={css.success} role="status">{notice}</p>}
      </div>
      {otherError !== undefined && <p className={css.error} role="alert">{otherError}</p>}
    </section>
  )
}
