import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './settings-sdk-adapter.ts'
import css from './ask-about-selection.module.css'

const conversation = '[data-conversation-content][data-conversation-session]'
const excluded = [
  '[hidden]', '[inert]', '[aria-hidden="true"]', '[data-text-interaction-exclude]', '[data-variant="think"]',
  '[data-chat-group-part="reasoning"]', '[data-turn-process-hidden]', '[data-turn-process-inline]', '[data-streaming]',
  'button', '[role="button"]', 'input', 'textarea', '[role="textbox"]', 'select',
  '[contenteditable]:not([contenteditable="false"])', 'iframe', '.sr-only', '.katex-mathml',
].join(',')

function elementOf(node: Node) {
  return node instanceof Element ? node : node.parentElement
}

/** Narrow the SDK's text-interaction sources to the visible prose of one real message. */
function selectedPassage(anchor: HTMLElement, sessionId: string) {
  const owner = anchor.closest(conversation)
  const selection = anchor.ownerDocument.getSelection()
  if (owner?.getAttribute('data-conversation-session') !== sessionId || selection?.rangeCount !== 1 || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const start = elementOf(range.startContainer)
  const end = elementOf(range.endContainer)
  const source = start?.closest('[data-text-interaction-source]')
  if (!source || source !== end?.closest('[data-text-interaction-source]') || source.closest(conversation) !== owner
    || start?.closest(excluded) || end?.closest(excluded)) return
  const kind = source.closest('[data-chat-flow-kind]')?.getAttribute('data-chat-flow-kind')
  if (kind === 'user') {
    // The SDK renders user prose in the first span; attachment/extra-block renderers are its siblings.
    const prose = source.matches('[data-message-bubble]') ? source.firstElementChild : null
    if (prose?.tagName !== 'SPAN' || !prose.contains(range.startContainer) || !prose.contains(range.endContainer)) return
  } else if (kind !== 'assistant-step') return

  const text = selection.toString().trim()
  if (!text || text.length > 800) return
  const common = elementOf(range.commonAncestorContainer)
  if (common && Array.from(common.querySelectorAll(excluded)).some(node => range.intersectsNode(node))) return
  const surface = Array.from(owner.querySelectorAll<HTMLElement>('[data-text-interaction-surface]'))
    .find(candidate => candidate.closest(conversation) === owner)
  return { text, surface }
}

type Passage = NonNullable<ReturnType<typeof selectedPassage>>

export function AskAboutSelection({ sessionId, label, onAsk }: {
  sessionId: string; label: string; onAsk(text: string): boolean
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [passage, setPassage] = useState<Passage>()
  useEffect(() => {
    const node = anchor.current
    if (!node) return
    const update = () => {
      const next = selectedPassage(node, sessionId)
      setPassage(previous => previous?.text === next?.text && previous?.surface === next?.surface ? previous : next)
    }
    update()
    node.ownerDocument.addEventListener('selectionchange', update)
    return () => node.ownerDocument.removeEventListener('selectionchange', update)
  }, [sessionId])

  // The native Quote action already owns the selection popup. Share its positioned
  // surface when open, and retain the composer action when Quote is unavailable.
  const surface = passage?.surface
  const [floating, setFloating] = useState<HTMLElement>()
  useEffect(() => {
    const place = () => setFloating(surface?.getAttribute('aria-hidden') === 'false' ? surface : undefined)
    place()
    if (!surface) return
    const observer = new MutationObserver(place)
    observer.observe(surface, { attributes: true, attributeFilter: ['aria-hidden'] })
    return () => observer.disconnect()
  }, [surface])

  const button = passage && <Button variant="ghost" size="sm" type="button" data-dsh-ask-selection=""
    className={floating && floating === surface ? css.floating : css.inline}
    onPointerDown={event => event.preventDefault()}
    onClick={() => {
      const current = anchor.current && selectedPassage(anchor.current, sessionId)
      if (!current || current.text !== passage.text) { setPassage(undefined); return }
      if (onAsk(current.text)) {
        anchor.current?.ownerDocument.getSelection()?.removeAllRanges()
        setPassage(undefined)
      }
    }}>{label}</Button>
  return <><span hidden ref={anchor} />{button && (floating && floating === surface ? createPortal(button, floating) : button)}</>
}
