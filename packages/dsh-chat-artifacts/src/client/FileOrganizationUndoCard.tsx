import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { FILE_ORGANIZER_API, FILE_ORGANIZER_HEADER, type FileOrganizationResult } from '../core/file-organizer-undo.ts'
import css from './artifact.module.css'

type State = 'checking' | 'ready' | 'working' | 'restored' | 'cancelled' | 'failed'
type NativeUndo = (sessionId: string, journalId: string) => Promise<{ status: 'restored' | 'cancelled' | 'failed' }>

export function nativeFileOrganizationUndo(): NativeUndo | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { dshDesktop?: { undoFileOrganization?: NativeUndo } }).dshDesktop?.undoFileOrganization
}

export function FileOrganizationUndoCard({ sessionId, result, undo, t }: PropsLocale<'chat-artifacts'> & {
  sessionId: string
  result: FileOrganizationResult
  undo: NativeUndo
}) {
  const [state, setState] = useState<State>('checking')
  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ sessionId, journalId: result.id })
    void fetch(FILE_ORGANIZER_API + '/status?' + query, {
      headers: { [FILE_ORGANIZER_HEADER]: '1' }, credentials: 'same-origin', cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
    }).then(async response => {
      if (!response.ok) throw new Error('File move status is unavailable')
      const { pending } = await response.json() as { pending?: unknown }
      if (typeof pending !== 'number' || !Number.isSafeInteger(pending) || pending < 0 || pending > 24) {
        throw new Error('File move status is unavailable')
      }
      if (!controller.signal.aborted) setState(current => current === 'checking' ? pending === 0 ? 'restored' : 'ready' : current)
    }).catch(() => {
      if (!controller.signal.aborted) setState(current => current === 'checking' ? 'ready' : current)
    })
    return () => controller.abort()
  }, [sessionId, result.id])

  async function onUndo() {
    if (state === 'restored' || state === 'working') return
    setState('working')
    try {
      const value = await undo(sessionId, result.id)
      setState(value?.status === 'restored' || value?.status === 'cancelled' ? value.status : 'failed')
    } catch { setState('failed') }
  }

  return <div className={css.wordDocument} data-file-organization-undo={result.id}>
    {!result.recoveryRequired && <span>{t('fileOrganization.moved', { count: result.moved })}</span>}
    {state === 'restored' ? <span role="status">{t('fileOrganization.restored')}</span> :
      <button type="button" className={css.actionButton} onClick={onUndo}
        disabled={state === 'working' || state === 'checking'}>
        {t(state === 'working' ? 'fileOrganization.working' : 'fileOrganization.undo')}
      </button>}
    {state === 'cancelled' && <span role="status">{t('fileOrganization.cancelled')}</span>}
    {state === 'failed' && <span className={css.errorText} role="alert">{t('fileOrganization.failed')}</span>}
  </div>
}
