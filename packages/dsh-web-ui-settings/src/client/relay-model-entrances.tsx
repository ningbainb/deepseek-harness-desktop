import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH,
  RELAY_FEATURED_MODELS,
  RELAY_STATUS_PATH, RELAY_REFRESH_PATH, RELAY_WALLET_URL,
  type RelayConnectResponse, type RelayConnection, type RelayStatusResponse,
} from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import { announceRelayModels, postRelay, RelayClientError, relayConfigurationChanged } from './relay-client.ts'
import { relayErrorText } from './relay-error-text.ts'
import { RelayLastSync } from './RelayLastSync.tsx'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from './relay-send-guard.ts'
import { useRelayBrowser, useRelayCancellation } from './use-relay-browser.ts'
import { Button } from './settings-sdk-adapter.ts'
import css from './relay-onboarding.module.css'

type Translate = (key: RelayLocaleKey) => string

interface RelayAccessProps {
  t: Translate
  onClose(): void
  autoConnect: boolean
  forceAuth?: boolean
  initialStatus?: RelayStatusResponse
}

function isPending(phase: RelayConnection['phase']): boolean {
  return phase === 'starting' || phase === 'pending' || phase === 'connecting'
}

export function RelayAccessDialog({ t: translate, onClose, autoConnect, forceAuth = false, initialStatus }: RelayAccessProps) {
  const [status, setStatus] = useState<RelayStatusResponse | null>(initialStatus ?? null)
  const [connection, setConnection] = useState<RelayConnection>({ phase: 'idle' })
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [authRejected, setAuthRejected] = useState(forceAuth)
  const active = useRef(true)
  const started = useRef(false)
  const dialog = useRef<HTMLDivElement>(null)
  const opening = useRef(false)
  const openedUrl = useRef('')
  const pending = isPending(connection.phase)
  const connected = connection.phase === 'connected'

  const openBrowser = useRelayBrowser(translate('errorOpenBrowser'), setError)
  const cancel = useRelayCancellation(connection.phase === 'pending', setConnection, () => setError(translate('errorConnect')))
  const clearAccount = () => {
    setStatus(null)
    setConnection({ phase: 'idle' })
    setAuthRejected(false)
  }
  const statusFailed = (reason: unknown) => {
    if (!active.current) return
    if (relayConfigurationChanged(reason)) {
      clearAccount()
      setError(translate('errorRelayChanged'))
    } else setError(translate('errorLoad'))
  }
  const connect = async () => {
    if (opening.current) return
    opening.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await postRelay<RelayConnectResponse>(RELAY_CONNECT_PATH)
      if (!active.current) return
      setConnection(result.connection)
    } catch { if (active.current) setError(translate('errorConnect')) }
    finally { opening.current = false; if (active.current) setBusy(false) }
  }

  useEffect(() => {
    active.current = true
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose() }
      if (event.key !== 'Tab') return
      const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), summary') ?? [])]
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    if (!initialStatus) void postRelay<RelayStatusResponse>(RELAY_STATUS_PATH).then(next => {
      if (!active.current) return
      setStatus(next)
      if (autoConnect && next.writable && (forceAuth || !next.configured || next.sync?.error === 'relay-auth') && !started.current) {
        started.current = true
        void connect()
      }
    }).catch(statusFailed)
    return () => { active.current = false; document.removeEventListener('keydown', onKey, true); if (previous?.isConnected) previous.focus() }
  }, [])

  useEffect(() => {
    if (connection.phase === 'pending' && connection.url && openedUrl.current !== connection.url) {
      openedUrl.current = connection.url
      openBrowser(connection.url)
    }
  }, [connection.phase, connection.url, openBrowser])

  // The browser bridge can return focus synchronously from openBrowser.
  // Listen before that effect runs and before the pending dialog is painted.
  useLayoutEffect(() => {
    if (!pending) return
    let cancelled = false
    let checking = false
    let focusQueued = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (cancelled) return
      if (checking) { focusQueued = true; return }
      checking = true
      clearTimeout(timer)
      try {
        const result = await postRelay<RelayConnectResponse>(RELAY_CONNECT_STATUS_PATH)
        if (cancelled || !active.current) return
        setConnection(result.connection)
        setError(previous => previous === translate('errorLoad') ? undefined : previous)
        if (!isPending(result.connection.phase)) { cancelled = true; return }
      } catch { if (!cancelled && active.current) setError(translate('errorLoad')) }
      finally { checking = false }
      if (cancelled) return
      if (focusQueued) {
        focusQueued = false
        void poll()
      } else timer = setTimeout(() => { void poll() }, 1500)
    }
    const checkNow = () => { void poll() }
    window.addEventListener('focus', checkNow)
    timer = setTimeout(checkNow, 1000)
    return () => { cancelled = true; clearTimeout(timer); window.removeEventListener('focus', checkNow) }
  }, [pending])

  useEffect(() => {
    if (!connected) return
    let disposed = false
    setAuthRejected(false)
    setError(undefined)
    announceRelayModels('browser', connection.returnReceipt)
    void postRelay<RelayStatusResponse>(RELAY_STATUS_PATH)
      .then(next => { if (!disposed) setStatus(next) })
      .catch(reason => { if (!disposed) statusFailed(reason) })
    return () => { disposed = true }
  }, [connected, connection.returnReceipt])

  const reload = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const next = await postRelay<RelayStatusResponse>(RELAY_STATUS_PATH)
      if (active.current) setStatus(next)
    } catch (reason) { statusFailed(reason) }
    finally { if (active.current) setBusy(false) }
  }
  const refresh = async () => {
    if (busy || refreshing) return
    setBusy(true)
    setRefreshing(true)
    setError(undefined)
    try {
      await postRelay(RELAY_REFRESH_PATH)
      announceRelayModels()
      if (active.current) await reload()
    } catch (failure) {
      if (!active.current) return
      const code = failure instanceof RelayClientError ? failure.code : 'relay-unreachable'
      if (code === 'configuration-changed') {
        clearAccount()
        await reload()
        return
      }
      if (code === 'relay-auth') {
        setAuthRejected(true)
        setConnection({ phase: 'idle' })
      }
      setStatus(previous => previous && ({
        ...previous,
        configured: previous.configured && code !== 'relay-auth',
        sync: { ...previous.sync, phase: 'failed', error: code },
      }))
    } finally {
      if (active.current) { setBusy(false); setRefreshing(false) }
    }
  }
  const expired = status?.sync?.error === 'relay-auth'
  const authenticated = !authRejected && status?.configured && status.sync?.error !== 'relay-auth'
  const cached = authenticated && status?.sync?.phase === 'failed'
  const failure = !pending && !refreshing && status?.sync?.phase === 'failed'
    ? relayErrorText(status.sync.error, translate) : undefined
  const isZh = /[\u4e00-\u9fff]/.test(translate('accessTitle'))
  const familyOf = (id: string) => id.split('-')[0] || 'deepseek'
  function statusMessage() {
    if (status === null) return translate(error ? 'statusUnavailable' : 'statusLoading')
    if (refreshing) return translate('refreshingModels')
    if (pending) return translate(connection.phase === 'connecting' ? 'syncingModels' : 'waitingBrowser')
    if (expired) return translate('statusSignInAgain')
    if (cached) return translate('statusCachedModels')
    if (connected) return translate('connected')
    if (authenticated) return translate('statusReady')
    if (authRejected) return translate('notSignedIn')
  }
  const statusLine = statusMessage()
  return <div className={css.accessBackdrop}>
    <div ref={dialog} className={`${css.card} ${css.accessDialog}`} role="dialog" aria-modal="true" aria-label={translate('accessTitle')}>
      <header className={css.header}>
        <div className={css.headerCopy}>
          <div className={css.titleRow}>
            <h3 className={css.title}>{translate('accessTitle')}</h3>
            {connected && !cached && !expired && <span className={css.badgeReady}>{isZh ? '已就绪' : 'Connected'}</span>}
            {!connected && authenticated && !cached && <span className={css.badgeReady}>{isZh ? '已连接' : 'Active'}</span>}
          </div>
          {status && !authenticated && !connected && (!expired || pending) && <p className={css.description}>{translate(pending ? 'notSignedIn' : 'description')}</p>}
        </div>
        <button
          type="button"
          className={css.iconClose}
          aria-label={translate('closeAccess')}
          title={translate('closeAccess')}
          onClick={onClose}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      {statusLine && (pending
        ? <div className={css.connectingBanner} data-phase={connection.phase}>
            <div className={css.connectingHead}>
              <span className={css.connectingPulse} aria-hidden="true" />
              <p role="status" className={css.connectingMessage}>{statusLine}</p>
            </div>
            <div className={css.connectingProgress} aria-hidden="true">
              <span data-active={connection.phase !== 'connecting' ? 'true' : 'done'}>{isZh ? '1. 浏览器登录授权' : '1. Browser sign-in'}</span>
              <span className={css.connectingArrow}>→</span>
              <span data-active={connection.phase === 'connecting' ? 'true' : 'pending'}>{isZh ? '2. 验证并同步模型' : '2. Verify & sync models'}</span>
            </div>
          </div>
        : <div role="status" className={failure ? css.syncFeedback : connected || authenticated ? css.statusCalloutSuccess : css.muted}>
            {failure ? <>
              <strong>{statusLine}</strong>
              <span>{failure}</span>
            </> : <span>{statusLine}</span>}
            {authenticated && !refreshing && (cached || status.sync?.phase === 'ready') && <div className={css.syncMeta}>
              <span>{translate('modelCount').replace('{count}', String(status.modelCount))}</span>
              <RelayLastSync at={status.sync?.updatedAt} label={translate('lastModelSync')} isZh={isZh} />
            </div>}
          </div>)}
      {status && !authenticated && !connected && !pending && !autoConnect && !expired && <div className={css.showcasePanel}>
        <div className={css.featuredSection} data-relay-featured-models="true">
          <span className={css.featuredLabel}>{translate('featuredModelsTitle')}</span>
          <div className={css.featuredGrid}>
            {RELAY_FEATURED_MODELS.map(model => (
              <span key={model.id} className={css.modelChip} data-family={familyOf(model.id)}>
                <span className={css.modelChipName}>{model.name}</span>
                <span className={css.modelChipTag}>{isZh ? model.tagZh : model.tagEn}</span>
              </span>
            ))}
          </div>
        </div>
      </div>}
      {status?.writable === false && <p role="status" className={css.muted}>{translate('readonly')}</p>}
      <div className={css.actions}>
        {!status && error && <Button type="button" variant="primary" disabled={busy} onClick={() => { void reload() }}>{translate('retryStatus')}</Button>}
        {connected && <Button type="button" variant="primary" className={css.primaryWide} onClick={onClose}>{translate('returnToDsh')}</Button>}
        {!connected && !pending && !authenticated && <Button type="button" variant="primary" className={css.primaryWide} disabled={busy || status?.writable !== true} onClick={() => { void connect() }}>{translate(expired ? 'reconnect' : 'connect')}</Button>}
        {connection.phase === 'pending' && connection.url && <Button type="button" variant="primary" className={css.primaryWide} onClick={() => openBrowser(connection.url!)}>{translate('continueBrowser')}</Button>}
        {authenticated && !pending && <Button type="button" variant={connected ? 'outline' : 'primary'} disabled={busy || status?.writable !== true} onClick={() => { void refresh() }}>{translate(refreshing ? 'refreshing' : 'refreshModels')}</Button>}
        <Button type="button" variant="outline" onClick={() => openBrowser(RELAY_WALLET_URL)}>{translate('openWallet')}</Button>
        {authenticated && !pending && <Button type="button" variant="outline" disabled={busy || status?.writable !== true} onClick={() => { void connect() }}>{translate('reconnect')}</Button>}
        {connection.phase === 'pending' && <Button type="button" variant="outline" onClick={() => { void cancel() }}>{translate('cancelConnect')}</Button>}
      </div>
      <details className={css.detailsDisclosure}>
        <summary>{translate('detailsSummary')}</summary>
        <div className={css.disclosureBody}>
          <p className={css.notice}>{translate('notice')}</p>
          <p className={css.muted}>{translate('autoRefreshNotice')}</p>
        </div>
      </details>
      {connection.phase === 'expired' && <p role="status" className={css.statusWarn}>{translate('expiredConnect')}</p>}
      {connection.phase === 'failed' && <p role="alert" className={css.error}>{relayErrorText(connection.errorCode, translate, 'errorConnect')}</p>}
      {error && <p role="alert" className={css.error}>{error}</p>}
    </div>
  </div>
}

export function installRelayModelEntrances(doc: Document, translate: Translate): () => void {
  if (!doc.body) return () => {}
  const container = doc.createElement('div')
  container.dataset.dshRelayAccessRoot = 'true'
  doc.body.append(container)
  doc.dispatchEvent(new Event('dsh-relay-access-changed'))
  const root = createRoot(container)
  let disposed = false
  let showing = false
  let checking: AbortController | undefined
  const close = () => { showing = false; root.render(null) }
  const show = (autoConnect: boolean, forceAuth = false, initialStatus?: RelayStatusResponse) => {
    if (disposed || showing) return
    checking?.abort()
    checking = undefined
    showing = true
    doc.body.append(container)
    root.render(<RelayAccessDialog t={translate} onClose={close} autoConnect={autoConnect} forceAuth={forceAuth} initialStatus={initialStatus} />)
  }
  const onClick = (event: MouseEvent) => {
    if (disposed || event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return
    const explicit = event.target.closest<HTMLButtonElement>('[data-dsh-relay-connect]')
    if (explicit && !explicit.disabled) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (explicit.closest('[role="menu"]')) {
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      }
      show(true)
      return
    }
    const entry = event.target.closest<HTMLElement>('[data-dsh-relay-model-entry]')
    if (!entry || entry.getAttribute('aria-haspopup') === 'menu' || entry.dataset.dshRelayProvider !== 'project-relay' || checking || showing || entry.getAttribute('aria-disabled') === 'true' || entry.hasAttribute('disabled')) return
    const request = new AbortController()
    checking = request
    void postRelay<RelayStatusResponse>(RELAY_STATUS_PATH, {}, request.signal).then(status => {
      if (!disposed && checking === request && (!status.configured || status.sync?.error === 'relay-auth')
        && entry.dataset.dshRelayProvider === 'project-relay') show(false, false, status)
    }).catch(() => {}).finally(() => { if (checking === request) checking = undefined })
  }
  const onSignInRequired = (event: Event) => {
    const detail = event instanceof CustomEvent ? event.detail : undefined
    show(detail?.autoConnect !== false, detail?.reason === 'relay-auth')
  }
  doc.addEventListener('click', onClick, true)
  doc.addEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, onSignInRequired)
  return () => { disposed = true; checking?.abort(); doc.removeEventListener('click', onClick, true); doc.removeEventListener(RELAY_SIGN_IN_REQUIRED_EVENT, onSignInRequired); root.unmount(); container.remove(); doc.dispatchEvent(new Event('dsh-relay-access-changed')) }
}
