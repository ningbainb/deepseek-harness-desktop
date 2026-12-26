import { createRoot } from 'react-dom/client'
import type { ISessions, SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  RELAY_PREFERRED_MODEL_ID,
  RELAY_PROVIDER_ID,
  RELAY_STATUS_PATH,
  type RelayStatusResponse,
} from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import { postRelay, relayConfigurationChanged } from './relay-client.ts'
import { isMainSession, subscribeSessionTurnErrors } from './relay-auth-failures.ts'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from './relay-send-guard.ts'
import { Button } from './settings-sdk-adapter.ts'
import css from './relay-onboarding.module.css'

export type FallbackErrorKind = 'rate-limit' | 'quota' | 'timeout'

export interface FallbackErrorLike {
  code?: string
  status?: number
  message?: string
}

type Choice = { provider: string; model: string; reasoningEffort?: string }

export interface FallbackDirectoryTarget {
  store?: { getSnapshot(): { current: Choice | null; pending: Choice | null } }
  select(selection: { provider: string; model: string }): Promise<unknown>
}

function sameChoice(a?: Choice | null, b?: Choice | null): boolean {
  return a?.provider === b?.provider && a?.model === b?.model && a?.reasoningEffort === b?.reasoningEffort
}

export interface FallbackModelDirectories {
  directoryFor(sessionId: SessionBinding['sessionId']): FallbackDirectoryTarget
}

type Translate = (key: RelayLocaleKey) => string

const QUOTA_PATTERN = /insufficient|quota|balance|credit|billing|额度|余额/iu

export function classifyFallbackError(error: FallbackErrorLike | undefined): FallbackErrorKind | null {
  if (!error) return null
  if (error.status === 429 || error.code === 'RATE_LIMIT') return 'rate-limit'
  if (error.status === 402 || (typeof error.message === 'string' && QUOTA_PATTERN.test(error.message))) {
    return 'quota'
  }
  if (
    error.code === 'TIMEOUT'
    || error.code === 'SERVER'
    || error.status === 502
    || error.status === 503
    || error.status === 504
  ) {
    return 'timeout'
  }
  return null
}

function messageKeyFor(kind: FallbackErrorKind): RelayLocaleKey {
  switch (kind) {
    case 'rate-limit': return 'fallbackRateLimit'
    case 'quota': return 'fallbackQuota'
    case 'timeout': return 'fallbackTimeout'
  }
}

interface BannerState {
  binding: SessionBinding
  kind: FallbackErrorKind
  switched: boolean
  error?: RelayLocaleKey
}

function RelayErrorFallbackBanner({
  banner,
  t,
  busy,
  onSwitch,
  onDismiss,
}: {
  banner: BannerState
  t: Translate
  busy: boolean
  onSwitch: () => void
  onDismiss: () => void
}) {
  return (
    <div className={css.fallbackBanner} data-dsh-relay-fallback="true" role="status" aria-live="polite">
      <p className={css.fallbackCopy}>
        {t(banner.error ?? (banner.switched ? 'fallbackSwitched' : messageKeyFor(banner.kind)))}
      </p>
      <div className={css.fallbackActions}>
        {!banner.switched && (
          <Button type="button" size="sm" variant="primary" disabled={busy} onClick={onSwitch}>
            {t('fallbackAction')}
          </Button>
        )}
        <button
          type="button"
          className={css.fallbackDismiss}
          aria-label={t('fallbackDismiss')}
          title={t('fallbackDismiss')}
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
    </div>
  )
}

export function installRelayErrorFallback(
  sessions: ISessions,
  modelDirectories: FallbackModelDirectories,
  doc: Document,
  translate: Translate,
  readStatus: () => Promise<RelayStatusResponse> = () => postRelay<RelayStatusResponse>(RELAY_STATUS_PATH),
): () => void {
  if (!doc.body) return () => {}
  const container = doc.createElement('div')
  container.dataset.dshRelayFallbackRoot = 'true'
  doc.body.append(container)
  const root = createRoot(container)

  let disposed = false
  let current: BannerState | null = null
  let busy = false
  let autoHideTimer: ReturnType<typeof setTimeout> | undefined
  const dismissed = new WeakSet<SessionBinding>()

  const show = (banner: BannerState | null, pending = false) => {
    if (disposed) return
    clearTimeout(autoHideTimer)
    current = banner
    busy = pending
    root.render(banner && (
      <RelayErrorFallbackBanner banner={banner} t={translate} busy={busy}
        onSwitch={handleSwitch} onDismiss={handleDismiss} />
    ))
  }

  const handleDismiss = () => {
    if (current !== null) dismissed.add(current.binding)
    show(null)
  }

  const handleSwitch = async () => {
    if (disposed || busy || current === null) return
    const target = current
    const { binding } = target
    // A replacement can be visible through binding() before list notification.
    const active = () => {
      if (disposed || current !== target) return false
      if (sessions.binding(binding.sessionId) === binding && isMainSession(sessions.list.getSnapshot().byId[binding.sessionId])) return true
      show(null)
      return false
    }
    if (!active()) return
    show(target, true)
    const fail = (error: RelayLocaleKey) => {
      if (active()) show({ ...target, error })
    }
    try {
      const directory = modelDirectories.directoryFor(binding.sessionId)
      const initial = directory.store?.getSnapshot()
      if (initial?.pending) return show(null)
      const status = await readStatus()
      if (!active()) return
      // Both the model picker and /model can supersede this action.
      const latest = directory.store?.getSnapshot()
      if (latest?.pending || !sameChoice(initial?.current, latest?.current)) return show(null)
      if (!status.configured || status.sync?.error === 'relay-auth') {
        show(null)
        doc.dispatchEvent(new CustomEvent(RELAY_SIGN_IN_REQUIRED_EVENT, { detail: { source: 'error-fallback' } }))
        return
      }
      const preferred = status.models.find(model => model.id === RELAY_PREFERRED_MODEL_ID) ?? status.models[0]
      if (!preferred) return fail('errorNoModels')
      try {
        const choice = { provider: RELAY_PROVIDER_ID, model: preferred.id }
        const result = await directory.select(choice)
        if (!active()) return
        const after = directory.store?.getSnapshot()
        if (after?.pending || (!sameChoice(after?.current, choice) && !sameChoice(after?.current, initial?.current))) return show(null)
        // The SDK resolves a refused RemoteResult instead of rejecting.
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) return fail('errorGeneric')
      } catch {
        return fail('errorGeneric')
      }
      show({ binding, kind: target.kind, switched: true })
      autoHideTimer = setTimeout(() => show(null), 4000)
    } catch (reason) {
      fail(relayConfigurationChanged(reason) ? 'errorRelayChanged' : 'errorLoad')
    }
  }

  const unsubscribe = subscribeSessionTurnErrors(sessions, {
    onError(provider, error, binding) {
      if (disposed || provider === RELAY_PROVIDER_ID || dismissed.has(binding)) return
      const kind = classifyFallbackError(error)
      if (kind !== null) show({ binding, kind, switched: false })
    },
    onRelease(binding) {
      if (current?.binding === binding) show(null)
    },
  })

  return () => {
    disposed = true
    clearTimeout(autoHideTimer)
    unsubscribe()
    root.unmount()
    container.remove()
  }
}
