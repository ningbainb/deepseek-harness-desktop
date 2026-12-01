import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { openExternalUrl } from './open-external.ts'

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
