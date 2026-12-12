/**
 * Generic confirm dialog used by destructive actions (task delete).
 */
import type { ReactNode } from 'react'
import { t } from '../locales.ts'
import css from '../board.module.css'
import { useDialogFocus } from './dialog-focus.ts'

/** Confirm overlay props. */
export interface ConfirmDialogProps {
  active?: boolean
  title: string
  message: string
  confirmLabel: string
  /** Render the confirm button in the danger style. */
  danger?: boolean
  busy?: boolean
  children?: ReactNode
  onCancel: () => void
  onConfirm: () => void
}

/** Small confirm overlay. */
export function ConfirmDialog({ active = true, title, message, confirmLabel, danger, busy, children, onCancel, onConfirm }: ConfirmDialogProps) {
  const focus = useDialogFocus(active)
  return (
    <div className={`${css.modalBackdrop} ${css.confirmBackdrop}`} onMouseDown={event => { if (!busy && event.target === event.currentTarget) onCancel() }}>
      <div {...focus} className={css.modal} role="alertdialog" aria-label={title} aria-busy={busy}>
        <h2 className={css.modalTitle}>{title}</h2>
        <p className={css.confirmMessage}>{message}</p>
        {children}
        <footer className={css.modalFooter}>
          <button type="button" data-dialog-start="" className={css.ghostButton} onClick={onCancel} disabled={busy}>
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
