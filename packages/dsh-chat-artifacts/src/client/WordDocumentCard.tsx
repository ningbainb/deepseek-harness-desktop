import { useMemo, useState } from 'react'
import { selectWordDocumentSections, splitWordDocumentSections, type WordDocumentDraft } from '../core/word-document.ts'
import { downloadDiagram } from './diagram-export.ts'
import { IconDownloadOutlineRegular, type PropsLocale } from './sdk-adapter.ts'
import { exportWordDocument, WORD_DOCUMENT_MIME, wordDocumentFilename } from './word-export.ts'
import css from './artifact.module.css'

export function WordDocumentCard({ draft, t }: { draft: WordDocumentDraft } & PropsLocale<'chat-artifacts'>) {
  const [failed, setFailed] = useState(false)
  const [decisions, setDecisions] = useState<Record<number, boolean>>({})
  const sections = useMemo(() => draft.review ? splitWordDocumentSections(draft.body) : [], [draft.body, draft.review])
  const remaining = sections.length - Object.keys(decisions).length
  const hasAccepted = Object.values(decisions).includes(true)

  function decide(index: number, accepted: boolean) {
    setDecisions(previous => ({ ...previous, [index]: accepted }))
  }

  function acceptRemaining() {
    setDecisions(previous => Object.fromEntries(sections.map((_, index) => [index, previous[index] ?? true])))
  }

  function download() {
    try {
      const selected = draft.review ? selectWordDocumentSections(draft, sections.map((_, index) => decisions[index])) : draft
      const blob = new Blob([exportWordDocument(selected)], { type: WORD_DOCUMENT_MIME })
      downloadDiagram(wordDocumentFilename(draft.title), blob)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return <div className={css.wordDocument} data-docx-artifact="">
    <div className={css.title}>{draft.title}</div>
    {draft.review && <details className={css.officeOutline} open>
      <summary>{t('docx.review', { count: sections.length })}</summary>
      <ol>
        {sections.map((section, index) => <li key={index}>
          <div className={css.wordReviewText}>{section}</div>
          <div className={css.wordReviewButtons}>
            <button type="button" className={css.actionButton} aria-pressed={decisions[index] === true} onClick={() => decide(index, true)}>{t('docx.accept')}</button>
            <button type="button" className={css.actionButton} aria-pressed={decisions[index] === false} onClick={() => decide(index, false)}>{t('docx.reject')}</button>
          </div>
        </li>)}
      </ol>
      <div className={css.wordReviewButtons}>
        <span role="status">{remaining > 0 ? t('docx.remaining', { count: remaining }) : hasAccepted ? t('docx.reviewed') : t('docx.noneAccepted')}</span>
        {remaining > 0 && <button type="button" className={css.actionButton} onClick={acceptRemaining}>{t('docx.acceptRemaining')}</button>}
      </div>
    </details>}
    <button type="button" className={css.actionButton} disabled={draft.review && (remaining > 0 || !hasAccepted)} onClick={download}>
      <IconDownloadOutlineRegular />{t('docx.download')}
    </button>
    {failed && <p className={css.errorText} role="alert">{t('docx.failed')}</p>}
  </div>
}
