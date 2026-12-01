import { useState } from 'react'
import type { OfficeDraftAtTurn } from './artifact-transcript.ts'
import { downloadDiagram } from './diagram-export.ts'
import { exportWorkbook, officeFilename, WORKBOOK_MIME } from './office-export.ts'
import { IconDownloadOutlineRegular, type PropsLocale } from './sdk-adapter.ts'
import css from './artifact.module.css'

export function OfficeDraftCard({ entry, t }: { entry: OfficeDraftAtTurn } & PropsLocale<'chat-artifacts'>) {
  const [failed, setFailed] = useState(false)
  const { draft } = entry

  function download() {
    try {
      const blob = new Blob([exportWorkbook(draft)], { type: WORKBOOK_MIME })
      downloadDiagram(officeFilename(draft.title, 'xlsx'), blob)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return <div className={css.wordDocument} data-office-artifact="xlsx">
    <div className={css.title}>{draft.title}</div>
    <button type="button" className={css.actionButton} onClick={download}>
      <IconDownloadOutlineRegular />{t('xlsx.download')}
    </button>
    {failed && <p className={css.errorText} role="alert">{t('office.failed')}</p>}
  </div>
}
