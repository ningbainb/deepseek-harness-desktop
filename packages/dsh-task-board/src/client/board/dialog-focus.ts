import { useEffect, useRef, type KeyboardEvent } from 'react'

/** Keep keyboard navigation inside an open dialog, then return to its invoker. */
export function useDialogFocus(active: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!active || !dialog) return
    const doc = dialog.ownerDocument
    const previous = doc.activeElement
    // Close or Cancel comes first. Never land on Run or Confirm.
    const entry = dialog.querySelector<HTMLElement>('[data-dialog-start]:not(:disabled)') ?? dialog
    entry.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected &&
        (doc.activeElement === doc.body || dialog.contains(doc.activeElement))) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [active])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return
    const dialog = event.currentTarget
    const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, summary, a[href], [tabindex]')]
      .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0)
    const first = stops[0] ?? dialog
    const last = stops.at(-1) ?? dialog
    if (event.target === dialog || event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const target = event.shiftKey ? last : first
      target.focus()
    }
  }

  return { ref, tabIndex: -1, 'aria-modal': true, onKeyDown }
}
