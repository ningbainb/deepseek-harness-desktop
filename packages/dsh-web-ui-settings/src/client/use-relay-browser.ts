import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { isRelayConnecting, RELAY_CONNECT_CANCEL_PATH, RELAY_CONNECT_STATUS_PATH, type RelayConnection, type RelayConnectResponse } from '../relay-protocol.ts'
import { openExternalUrl } from './open-external.ts'
import { postRelay } from './relay-client.ts'

/** Install the focus listener before launching the browser. Coalesce a
 * burst of focus events into one follow-up, and abort on close or cancel. */
export function useRelayHandoff(
  connection: RelayConnection,
  onResult: (next: RelayConnection) => void,
  openBrowser: (href: string) => void,
  onFailure?: () => void,
) {
  const callbacks = useRef({ onResult, onFailure })
  const launch = useRef(false)
  useLayoutEffect(() => { callbacks.current = { onResult, onFailure } })
  const { phase } = connection
  useLayoutEffect(() => {
    if (!isRelayConnecting(phase)) return
    const controller = new AbortController()
    const { signal } = controller
    let checking = false
    let queued = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (signal.aborted) return
      if (checking) { queued = true; return }
      checking = true
      clearTimeout(timer)
      let delay = 1000
      try {
        const result = await postRelay<RelayConnectResponse>(RELAY_CONNECT_STATUS_PATH, {}, signal)
        if (signal.aborted) return
        // A cancel reply can advance pending to connecting while a status
        // read is in flight. Only the current phase owns a poll and its queue.
        if (result.connection.phase !== phase) controller.abort()
        callbacks.current.onResult(result.connection)
      } catch {
        if (!signal.aborted) callbacks.current.onFailure?.()
        delay = 2000
      } finally { checking = false }
      if (signal.aborted) return
      if (queued) { queued = false; void poll() }
      else timer = setTimeout(checkNow, delay)
    }
    const checkNow = () => { void poll() }
    window.addEventListener('focus', checkNow)
    timer = setTimeout(checkNow, 1000)
    return () => {
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('focus', checkNow)
    }
  }, [phase])

  // The continue button must not become interactive before the single
  // automatic handoff. Otherwise a quick click can open a duplicate tab.
  useLayoutEffect(() => {
    if (!isRelayConnecting(phase)) launch.current = false
    if (launch.current && phase === 'pending' && connection.url) {
      launch.current = false
      openBrowser(connection.url)
    }
  }, [phase, connection.url, openBrowser])
  // Only arm a new, explicitly initiated handoff. Restoring a pending
  // connection in a second window must never open another browser tab.
  return (next: RelayConnection) => {
    launch.current = isRelayConnecting(next.phase)
    onResult(next)
  }
}

/** A poll can observe cancellation or completion before the cancel request
 * returns. Retire that request before another browser handoff can begin. */
export function useRelayCancellation(
  pending: boolean,
  onResult: (connection: RelayConnection) => void,
  onFailure: () => void,
) {
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [pending])
  return async () => {
    if (!pending || request.current) return
    const controller = new AbortController()
    request.current = controller
    try {
      const result = await postRelay<RelayConnectResponse>(RELAY_CONNECT_CANCEL_PATH, {}, controller.signal)
      if (!controller.signal.aborted) onResult(result.connection)
    } catch {
      if (!controller.signal.aborted) onFailure()
    } finally {
      if (request.current === controller) request.current = null
    }
  }
}

export function useRelayBrowser(errorMessage: string, setError: Dispatch<SetStateAction<string | undefined>>) {
  const latest = useRef(0)
  useEffect(() => () => { latest.current++ }, [])
  return (href: string) => {
    const attempt = ++latest.current
    setError(previous => previous === errorMessage ? undefined : previous)
    const failed = () => {
      if (attempt === latest.current) setError(errorMessage)
    }
    if (!openExternalUrl(href, failed)) failed()
  }
}
