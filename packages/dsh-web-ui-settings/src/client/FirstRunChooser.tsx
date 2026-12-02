import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { RELAY_STATUS_PATH, type RelayStatusResponse } from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import { postRelay } from './relay-client.ts'
import { RELAY_SIGN_IN_REQUIRED_EVENT } from './relay-send-guard.ts'
import { Button } from './settings-sdk-adapter.ts'
import css from './relay-onboarding.module.css'

export const FIRST_RUN_DISMISSED_KEY = 'dsh.firstRunChooser.dismissed.v1'

type Translate = (key: RelayLocaleKey) => string

export interface FirstRunChooserOptions {
  openModelsSettings: () => void
  readStatus?: () => Promise<RelayStatusResponse>
}

export function FirstRunChooser({
  t,
  onOfficial,
  onRelay,
  onLocal,
  onDismiss,
}: {
  t: Translate
  onOfficial: () => void
  onRelay: () => void
  onLocal: () => void
  onDismiss: () => void
}) {
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const panel = dialogRef.current
    if (!panel) return
    const doc = panel.ownerDocument
    const previous = doc.activeElement
    panel.querySelector<HTMLButtonElement>('[data-first-run-primary]')?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onDismiss()
      }
      if (event.key !== 'Tab') return
      const buttons = panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus() }
      if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    doc.addEventListener('keydown', onKeyDown, true)
    return () => {
      doc.removeEventListener('keydown', onKeyDown, true)
      if (previous instanceof HTMLElement && previous.isConnected && (doc.activeElement === doc.body || panel.contains(doc.activeElement))) previous.focus()
    }
  }, [onDismiss])

  return (
    <div
      className={css.firstRunBackdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss()
      }}
    >
      <section
        ref={dialogRef}
        className={css.firstRunDialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('firstRunTitle')}
        data-dsh-first-run-chooser="true"
      >
        <header className={css.firstRunHeader}>
          <div>
            <h2>{t('firstRunTitle')}</h2>
            <p>{t('firstRunSubtitle')}</p>
          </div>
          <button
            type="button"
            className={css.iconClose}
            aria-label={t('closeAccess')}
            title={t('closeAccess')}
            onClick={onDismiss}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className={css.firstRunGrid}>
          <article className={css.firstRunCard}>
            <div className={css.firstRunCardTop}>
              <span className={css.firstRunBadge}>{t('firstRunOfficialBadge')}</span>
            </div>
            <h3 className={css.firstRunCardTitle}>{t('firstRunOfficialTitle')}</h3>
            <p className={css.firstRunCardDesc}>{t('firstRunOfficialDesc')}</p>
            <div className={css.firstRunChips}>
              <span>{t('officialModelChip')}</span>
              <span>{t('directAccountChip')}</span>
            </div>
            <div className={css.firstRunCardActions}>
              <Button type="button" variant="outline" onClick={onOfficial}>
                {t('firstRunOfficialAction')}
              </Button>
            </div>
          </article>

          <article className={`${css.firstRunCard} ${css.firstRunCardRecommended}`}>
            <div className={css.firstRunCardTop}>
              <span className={css.firstRunBadge}>{t('firstRunRelayBadge')}</span>
              <span className={css.firstRunRecommendedTag}>{t('firstRunRecommended')}</span>
            </div>
            <h3 className={css.firstRunCardTitle}>{t('firstRunRelayTitle')}</h3>
            <p className={css.firstRunCardDesc}>{t('firstRunRelayDesc')}</p>
            <div className={`${css.firstRunChips} ${css.firstRunChipsGrid}`}>
              <span data-family="claude">Claude</span>
              <span data-family="gpt">GPT</span>
              <span data-family="gemini">Gemini</span>
              <span data-family="deepseek">DeepSeek</span>
            </div>
            <div className={css.firstRunCardActions}>
              <Button
                type="button"
                data-first-run-primary="true"
                variant="primary" className={css.primaryWide}
                onClick={onRelay}
              >
                {t('firstRunRelayAction')}
              </Button>
            </div>
          </article>

          <article className={css.firstRunCard}>
            <div className={css.firstRunCardTop}>
              <span className={css.firstRunBadge}>{t('firstRunLocalBadge')}</span>
            </div>
            <h3 className={css.firstRunCardTitle}>{t('firstRunLocalTitle')}</h3>
            <p className={css.firstRunCardDesc}>{t('firstRunLocalDesc')}</p>
            <div className={css.firstRunChips}>
              <span>Gemini CLI</span>
              <span>Codex</span>
              <span>{t('customKeyChip')}</span>
            </div>
            <div className={css.firstRunCardActions}>
              <Button type="button" variant="outline" onClick={onLocal}>
                {t('firstRunLocalAction')}
              </Button>
            </div>
          </article>
        </div>

        <footer className={css.firstRunFooter}>
          <button type="button" className={css.firstRunLater} onClick={onDismiss}>
            {t('firstRunLater')}
          </button>
        </footer>
      </section>
    </div>
  )
}

function isElementVisible(element: Element | null, win: Window): element is HTMLElement {
  const HtmlElementCtor = (win as Window & typeof globalThis).HTMLElement ?? HTMLElement
  if (!element || !(element instanceof HtmlElementCtor)) return false
  if (element.closest('[hidden], [aria-hidden="true"]')) return false
  const style = win.getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function composerHasText(doc: Document): boolean {
  const inputs = doc.querySelectorAll('[data-composer-card] textarea, [data-composer-card] [data-composer-input]')
  for (const input of inputs) {
    const value = 'value' in input ? String((input as HTMLTextAreaElement).value) : input.textContent ?? ''
    if (value.trim().length > 0) return true
  }
  return false
}

export function installFirstRunChooser(
  doc: Document,
  translate: Translate,
  options: FirstRunChooserOptions,
): () => void {
  if (!doc.body) return () => {}
  try {
    if (doc.defaultView?.localStorage?.getItem(FIRST_RUN_DISMISSED_KEY)) return () => {}
  } catch {}

  const container = doc.createElement('div')
  container.dataset.dshFirstRunRoot = 'true'
  doc.body.append(container)
  const root = createRoot(container)
  let disposed = false
  let active = false
  let rendered = false
  let frame = 0

  const renderCard = () => {
    root.render(
      <FirstRunChooser
        t={translate}
        onDismiss={dismiss}
        onOfficial={() => {
          dismiss()
          options.openModelsSettings()
        }}
        onRelay={() => {
          dismiss()
          doc.dispatchEvent(new CustomEvent(RELAY_SIGN_IN_REQUIRED_EVENT, { detail: { source: 'first-run-chooser', autoConnect: true } }))
        }}
        onLocal={() => {
          dismiss()
          options.openModelsSettings()
        }}
      />,
    )
  }

  const updatePlacement = () => {
    frame = 0
    if (disposed || !active) return
    const win = doc.defaultView
    if (!win) return

    const hasRealViewport = win.innerWidth > 0 && win.innerHeight > 0
    if (!hasRealViewport) {
      if (!rendered) {
        rendered = true
        renderCard()
      }
      return
    }

    const blockingSelector = [
      '[role="dialog"]',
      '[aria-modal="true"]',
      'dialog[open]',
      '#dsh-desktop-star-prompt[data-open="true"]',
      '#dsh-desktop-release-guide[data-open="true"]',
    ].join(', ')
    const hasBlockingDialog = [...doc.querySelectorAll(blockingSelector)].some(el => !container.contains(el) && isElementVisible(el, win))
    const hasSettingsOrConversation = Boolean(
      doc.querySelector('[data-shortcut-modal="settings"], [data-chat-flow-kind], [data-message-id], [data-turn-id]')
      || composerHasText(doc),
    )

    if (hasBlockingDialog || hasSettingsOrConversation) {
      if (rendered) {
        rendered = false
        root.render(null)
      }
      return
    }

    if (!rendered) {
      rendered = true
      renderCard()
    }
  }

  const schedulePlacement = () => {
    if (disposed || !active) return
    const win = doc.defaultView
    if (win && typeof win.requestAnimationFrame === 'function') {
      if (!frame) frame = win.requestAnimationFrame(updatePlacement)
    } else {
      updatePlacement()
    }
  }

  function dismiss() {
    try { doc.defaultView?.localStorage?.setItem(FIRST_RUN_DISMISSED_KEY, '1') } catch {}
    active = false
    rendered = false
    stopWatching()
    if (!disposed) root.render(null)
  }

  const observer = typeof MutationObserver === 'function'
    ? new MutationObserver(schedulePlacement)
    : undefined
  const win = doc.defaultView
  function stopWatching() {
    observer?.disconnect()
    win?.removeEventListener('resize', schedulePlacement)
    doc.removeEventListener('input', schedulePlacement, true)
    if (frame && win) win.cancelAnimationFrame(frame)
    frame = 0
  }

  const readStatus = options.readStatus ?? (() => postRelay<RelayStatusResponse>(RELAY_STATUS_PATH))
  void readStatus().then(status => {
    if (disposed || !status.firstRun || status.configured || status.writable === false) return
    if (doc.querySelector('[data-shortcut-modal="settings"]')) return
    active = true
    observer?.observe(doc.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'aria-modal', 'data-open', 'open'],
    })
    win?.addEventListener('resize', schedulePlacement)
    doc.addEventListener('input', schedulePlacement, true)
    updatePlacement()
  }).catch(() => {})

  return () => {
    disposed = true
    active = false
    rendered = false
    stopWatching()
    root.unmount()
    container.remove()
  }
}
