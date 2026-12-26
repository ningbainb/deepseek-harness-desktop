import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { RELAY_CONNECT_CANCEL_PATH, type RelayConnection, type RelayConnectResponse } from '../relay-protocol.ts'
import { openExternalUrl } from './open-external.ts'
import { postRelay } from './relay-client.ts'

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
