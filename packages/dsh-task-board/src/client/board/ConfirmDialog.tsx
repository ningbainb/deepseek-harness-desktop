/**
 * Generic confirm dialog used by destructive actions (task delete).
 */
import { t } from '../locales.ts'
import css from '../board.module.css'

/** Confirm overlay props. */
export interface ConfirmDialogProps {
  title: string
  message: string
  confirmLabel: string
  /** Render the confirm button in the danger style. */
  danger?: boolean
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** Small confirm overlay. */
export function ConfirmDialog({ title, message, confirmLabel, danger, busy, onCancel, onConfirm }: ConfirmDialogProps) {
  return (
    <div className={css.modalBackdrop} onMouseDown={event => { if (!busy && event.target === event.currentTarget) onCancel() }}>
      <div className={css.modal} role="alertdialog" aria-label={title} aria-busy={busy}>
        <h2 className={css.modalTitle}>{title}</h2>
        <p className={css.confirmMessage}>{message}</p>
        <footer className={css.modalFooter}>
          <button type="button" className={css.ghostButton} onClick={onCancel} disabled={busy}>
            {t('delete.cancel')}
          </button>
          <button
            type="button"
            className={danger ? css.dangerButton : css.primaryButton}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  )
}
