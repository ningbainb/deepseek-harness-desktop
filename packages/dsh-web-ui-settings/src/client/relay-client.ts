import {
  RELAY_CONNECT_CANCEL_PATH, RELAY_CONNECT_PATH, RELAY_CONNECT_STATUS_PATH, RELAY_HOME_URL, RELAY_PROVIDER_ID, RELAY_STATUS_PATH,
  type RelayConnection, type RelayResponse,
} from '../relay-protocol.ts'

const connectionPhases = new Set<RelayConnection['phase']>([
  'idle', 'starting', 'pending', 'connecting', 'connected', 'failed', 'expired', 'cancelled',
])
const handoffPrefix = new URL('/dsh-desktop-connect.html', RELAY_HOME_URL).href + '#'

function validConnection(connection: RelayConnection | undefined): boolean {
  if (!connection || !connectionPhases.has(connection.phase)) return false
  // Only the host's one-time handoff may open automatically. The wallet and
  // other account destinations require their own explicit button clicks.
  return connection.url === undefined || (connection.phase === 'pending'
    && typeof connection.url === 'string' && connection.url.startsWith(handoffPrefix))
}

function notifyDesktopReturn(receipt?: string): void {
  type Surface = { settleRelayBrowser?: (receipt?: string) => Promise<boolean> }
  const desktop = window as Window & { dshDesktop?: Surface; dshDesktopTransport?: Surface }
  const surface = desktop.dshDesktop?.settleRelayBrowser ? desktop.dshDesktop : desktop.dshDesktopTransport
  try { void surface?.settleRelayBrowser?.(receipt).catch(() => {}) } catch {}
}

export class RelayClientError extends Error {
  constructor(readonly code: string) { super(code) }
}

export function relayConfigurationChanged(error: unknown): boolean {
  return error instanceof RelayClientError && error.code === 'configuration-changed'
}

export async function postRelay<T extends RelayResponse>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new RelayClientError('unreachable')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  // A desktop transport can finish reading a buffered body after cancellation.
  // Release the caller promptly and never apply late desktop side effects.
  let cancel!: () => void
  const stopped = new Promise<never>((_, reject) => { cancel = () => reject(new RelayClientError('unreachable')) })
  requestSignal.addEventListener('abort', cancel, { once: true })
  try {
    const response = await Promise.race([stopped, fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      cache: 'no-store', redirect: 'error', body: JSON.stringify(body), signal: requestSignal,
    })])
    requestSignal.throwIfAborted()
    let value: unknown
    try { value = await Promise.race([stopped, response.json()]) }
    catch {
      throw new RelayClientError(requestSignal.aborted ? 'unreachable' : 'malformed-response')
    }
    requestSignal.throwIfAborted()
    if (typeof value !== 'object' || value === null || !('ok' in value)) throw new RelayClientError('malformed-response')
    if (value.ok !== true || !response.ok) {
      throw new RelayClientError('code' in value && typeof value.code === 'string' ? value.code : response.status === 403 ? 'forbidden' : 'request-failed')
    }
    const result = value as T
    if (path === RELAY_STATUS_PATH && (!('configured' in result) || typeof result.configured !== 'boolean')) {
      throw new RelayClientError('malformed-response')
    }
    if ((path === RELAY_CONNECT_PATH || path === RELAY_CONNECT_STATUS_PATH || path === RELAY_CONNECT_CANCEL_PATH)
      && (!('connection' in result) || !validConnection(result.connection))) throw new RelayClientError('malformed-response')
    if (path === RELAY_CONNECT_CANCEL_PATH && 'connection' in result && result.connection?.phase === 'cancelled') notifyDesktopReturn()
    return result
  } catch (error) {
    if (error instanceof RelayClientError) throw error
    throw new RelayClientError('unreachable')
  } finally {
    clearTimeout(timer)
    requestSignal.removeEventListener('abort', cancel)
  }
}

const modelUpdate = 'dsh-relay-models-updated'
const modelChannel = 'dsh-model-selection-confirmed-v1'

export function watchRelayChanges(clear: () => void): () => void {
  window.addEventListener(modelUpdate, clear)
  let channel: BroadcastChannel | undefined
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(modelChannel)
      channel.onmessage = event => { if (event.data?.provider === RELAY_PROVIDER_ID) clear() }
    }
  } catch { /* A restricted browser may only allow same-window events. */ }
  return () => {
    window.removeEventListener(modelUpdate, clear)
    channel?.close()
  }
}

export function announceRelayModels(source?: 'browser', receipt?: string): void {
  if (source === 'browser' && receipt) notifyDesktopReturn(receipt)
  window.dispatchEvent(new Event(modelUpdate))
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel(modelChannel)
    channel.postMessage({ provider: RELAY_PROVIDER_ID })
    channel.close()
  } catch {}
}
