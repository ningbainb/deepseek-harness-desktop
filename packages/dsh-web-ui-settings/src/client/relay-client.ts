import { RELAY_CONNECT_CANCEL_PATH, type RelayResponse } from '../relay-protocol.ts'

function notifyDesktopReturn(receipt?: string): void {
  type Surface = { settleRelayBrowser?: (receipt?: string) => Promise<boolean> }
  const desktop = window as Window & { dshDesktop?: Surface; dshDesktopTransport?: Surface }
  const surface = desktop.dshDesktop?.settleRelayBrowser ? desktop.dshDesktop : desktop.dshDesktopTransport
  try { void surface?.settleRelayBrowser?.(receipt).catch(() => {}) } catch {}
}

export class RelayClientError extends Error {
  constructor(readonly code: string) { super(code) }
}

export async function postRelay<T extends RelayResponse>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  try {
    const response = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      cache: 'no-store', redirect: 'error', body: JSON.stringify(body), signal: requestSignal,
    })
    let value: unknown
    try { value = await response.json() }
    catch {
      throw new RelayClientError(requestSignal.aborted ? 'unreachable' : 'malformed-response')
    }
    if (typeof value !== 'object' || value === null || !('ok' in value)) throw new RelayClientError('malformed-response')
    if (value.ok !== true || !response.ok) {
      throw new RelayClientError('code' in value && typeof value.code === 'string' ? value.code : response.status === 403 ? 'forbidden' : 'request-failed')
    }
    const result = value as T
    if (path === RELAY_CONNECT_CANCEL_PATH && 'connection' in result && result.connection?.phase === 'cancelled') notifyDesktopReturn()
    return result
  } catch (error) {
    if (error instanceof RelayClientError) throw error
    throw new RelayClientError('unreachable')
  } finally { clearTimeout(timer) }
}

export function announceRelayModels(source?: 'browser', receipt?: string): void {
  if (source === 'browser' && receipt) notifyDesktopReturn(receipt)
  window.dispatchEvent(new Event('dsh-relay-models-updated'))
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel('dsh-model-selection-confirmed-v1')
    channel.postMessage({ provider: 'project-relay' })
    channel.close()
  } catch {}
}
