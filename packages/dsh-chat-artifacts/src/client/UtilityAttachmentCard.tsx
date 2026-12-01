import { useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { UTILITY_DOWNLOAD_HEADER, UTILITY_DOWNLOAD_PATH, type UtilityFile } from '../core/utility-download.ts'
import { downloadDiagram } from './diagram-export.ts'
import { IconDownloadOutlineRegular } from './sdk-adapter.ts'
import css from './artifact.module.css'

type CardProps = PropsLocale<'chat-artifacts'> & { sessionId: string; seq: number; index: number; file: UtilityFile }

export function UtilityAttachmentCard({ sessionId, seq, index, file, t }: CardProps) {
  const [state, setState] = useState<'ready' | 'working' | 'failed'>('ready')

  async function download() {
    setState('working')
    try {
      const query = new URLSearchParams({ sessionId, seq: String(seq), file: String(index) })
      const response = await fetch(UTILITY_DOWNLOAD_PATH + '?' + query, {
        headers: { [UTILITY_DOWNLOAD_HEADER]: '1' },
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) throw new Error('Utility attachment unavailable')
      const bytes = await response.blob()
      if (bytes.size !== file.bytes) throw new Error('Utility attachment size mismatch')
      downloadDiagram(file.name, bytes)
      setState('ready')
    } catch { setState('failed') }
  }

  return <div className={css.wordDocument} data-utility-attachment data-utility-seq={seq}>
    <div className={css.title}>{file.name}</div>
    <button type="button" className={css.actionButton} disabled={state === 'working'} onClick={download}>
      <IconDownloadOutlineRegular />{t('utility.download')}
    </button>
    {state === 'failed' && <p className={css.errorText} role="alert">{t('utility.downloadFailed')}</p>}
  </div>
}
