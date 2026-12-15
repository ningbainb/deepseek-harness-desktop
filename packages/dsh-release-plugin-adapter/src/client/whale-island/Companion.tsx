import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { CLEARANCE_REFRESH } from '../dafeiyu-clearance.ts'
import { artUrl, outfitName, type IslandRecord, type View, type IslandTranslator } from './model.ts'
import { IslandIcon } from './IslandIcon.tsx'
import css from './Companion.module.css'

interface CompanionProps {
  record: IslandRecord
  t: IslandTranslator
  open: (view: View) => void
  workbench(): void
  active: boolean
}
interface Pet {
  root: HTMLElement
  body: HTMLElement
  menu: HTMLElement
  slot: HTMLElement
  toggle: HTMLButtonElement
}

const isOpen = (menu: HTMLElement) => menu.classList.contains('dfy-menu-open')
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

// The original menu always opens above the sprite. Near the top edge that puts
// its first controls outside the window. Only constrain the open menu, never the
// pet's position, drag target or stored anchor.
function fitMenu({ root, menu, toggle }: Pet) {
  if (!isOpen(menu)) return
  const viewport = window.visualViewport
  const x = viewport?.offsetLeft ?? 0
  const y = viewport?.offsetTop ?? 0
  const width = viewport?.width ?? window.innerWidth
  const height = viewport?.height ?? window.innerHeight
  const pet = root.getBoundingClientRect()
  const button = toggle.getBoundingClientRect()
  const onLeft = pet.left + pet.width / 2 < x + width / 2
  const menuWidth = menu.offsetWidth
  const left = clamp(onLeft ? button.left : button.right - menuWidth, x + 12, x + width - menuWidth - 12)
  let bottom = y + height
  for (const card of document.querySelectorAll('[data-composer-card], [data-dsh-work-entry], [data-dsh-privacy-dock]')) {
    if (card.closest('[hidden],[aria-hidden="true"]')) continue
    const rect = card.getBoundingClientRect()
    if (rect.height && rect.right > left && rect.left < left + menuWidth && rect.top > y + 120) {
      bottom = Math.min(bottom, rect.top)
    }
  }
  const chromeBottom = document.getElementById('dsh-desktop-window-chrome')?.getBoundingClientRect().bottom ?? y
  const minTop = Math.max(y, chromeBottom) + 12
  const limit = Math.max(1, bottom - minTop - 12)
  const menuHeight = Math.min(limit, menu.scrollHeight + 2)
  const anchor = pet.bottom - pet.height * 0.5945 - 6
  const top = clamp(anchor - menuHeight, minTop, bottom - menuHeight - 12)
  const position = window.__dshDafeiyuProjectPosition?.({
    left, top, width: menuWidth, height: menuHeight, minTop,
  }) ?? { left, top }
  menu.style.setProperty('--island-left', `${position.left}px`)
  menu.style.setProperty('--island-top', `${position.top}px`)
  menu.style.setProperty('--island-limit', `${limit}px`)
}

function attachMenu(pet: Pet) {
  const { menu, toggle, slot } = pet
  const oldExpanded = toggle.getAttribute('aria-expanded')
  const oldInert = menu.inert
  const fit = () => fitMenu(pet)
  const sync = () => {
    const expanded = isOpen(menu)
    menu.inert = !expanded
    toggle.setAttribute('aria-expanded', String(expanded))
    if (expanded) fit()
  }
  const focusFirst = () => {
    if (isOpen(menu)) slot.querySelector('button')?.focus({ preventScroll: true })
  }
  const keyboardOpen = (event: MouseEvent) => {
    if (!event.detail && isOpen(menu)) queueMicrotask(focusFirst)
  }
  const keys = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
    if (event.target === toggle && event.key === 'ArrowDown') {
      event.preventDefault()
      if (!isOpen(menu)) toggle.click()
      else focusFirst()
    }
    if (event.key === 'Escape' && isOpen(menu)) {
      event.preventDefault()
      event.stopPropagation()
      toggle.click()
      toggle.focus({ preventScroll: true })
    }
  }
  const leaveForInput = (event: Event) => {
    if (isOpen(menu) && event.target instanceof Element && event.target.closest('[data-composer-card]')) toggle.click()
  }

  menu.classList.add(css.menu)
  toggle.classList.add(css.toggle)
  const changes = new MutationObserver(sync)
  changes.observe(menu, { attributes: true, attributeFilter: ['class'] })
  toggle.addEventListener('click', keyboardOpen)
  toggle.addEventListener('keydown', keys)
  slot.addEventListener('keydown', keys)
  document.addEventListener('focusin', leaveForInput, true)
  window.addEventListener('resize', fit)
  window.addEventListener(CLEARANCE_REFRESH, fit)
  window.visualViewport?.addEventListener('resize', fit)
  sync()
  return () => {
    changes.disconnect()
    toggle.removeEventListener('click', keyboardOpen)
    toggle.removeEventListener('keydown', keys)
    slot.removeEventListener('keydown', keys)
    document.removeEventListener('focusin', leaveForInput, true)
    window.removeEventListener('resize', fit)
    window.removeEventListener(CLEARANCE_REFRESH, fit)
    window.visualViewport?.removeEventListener('resize', fit)
    menu.inert = oldInert
    if (oldExpanded === null) toggle.removeAttribute('aria-expanded')
    else toggle.setAttribute('aria-expanded', oldExpanded)
    menu.classList.remove(css.menu)
    toggle.classList.remove(css.toggle)
    for (const key of ['--island-left', '--island-top', '--island-limit']) menu.style.removeProperty(key)
    slot.remove()
  }
}

function AttachedCompanion({ t, record, open, workbench }: Omit<CompanionProps, 'active'>) {
  const [pet, setPet] = useState<Pet>()
  useLayoutEffect(() => {
    let current: Pet | undefined
    let release: (() => void) | undefined
    function connect() {
      if (current?.root.isConnected && current.menu.isConnected) return
      release?.()
      release = undefined
      current = undefined
      const root = document.querySelector<HTMLElement>('body > .dfy-root')
      const body = root?.querySelector<HTMLElement>('.dfy-body')
      const toggle = root?.querySelector<HTMLButtonElement>('.dfy-menu-btn')
      const menu = document.querySelector<HTMLElement>('body > .dfy-menu')
      const view = menu?.querySelector('.dfy-menuview')
      if (root && body && menu && toggle && view) {
        const slot = document.createElement('div')
        // Keep the widget's volume, roles, animation and history subviews intact.
        slot.className = css.launcher
        menu.prepend(slot)
        current = { root, body, toggle, menu, slot }
        release = attachMenu(current)
      }
      setPet(current)
    }
    // Vendor visibility and plugin hot reload can replace both body-level nodes.
    // Never observe the conversation subtree or subscribe to animation frames.
    const observer = new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n =>
        n instanceof Element && n.matches('.dfy-root,.dfy-menu')))) connect()
    })
    observer.observe(document.body, { childList: true })
    connect()
    return () => { observer.disconnect(); release?.() }
  }, [])
  if (!pet) return null

  const launch = (view: View | 'work') => {
    if (!isOpen(pet.menu) || !pet.root.isConnected) return
    // Use the widget's own toggle so it also closes its nested views.
    pet.toggle.focus({ preventScroll: true })
    pet.toggle.click()
    if (view === 'work') workbench()
    else open(view)
  }
  return <>
    {createPortal(<div className={css.entries} role="group" aria-label={t('island.title')} data-dsh-island-menu="">
      <button type="button" onClick={() => launch('game')}>
        <IslandIcon name="game" size={18} />{t('island.game')}
      </button>
      <button type="button" onClick={() => launch('guide')}>
        <IslandIcon name="book" size={18} />{t('island.shortGuide')}
      </button>
      <button type="button" onClick={() => launch('studio')}>
        <IslandIcon name="studio" size={18} />{t('island.studio')}
      </button>
    </div>, pet.slot)}
    {createPortal(<button type="button" className={css.work} data-dsh-companion-work=""
      aria-haspopup="dialog" onClick={() => launch('work')}>
      <IslandIcon name="link" size={16} />{t('island.work.sessions')} · {t('island.work.trips')}
      <IslandIcon name="next" size={14} />
    </button>, pet.slot)}
    {record.outfit !== 'maid' && createPortal(
      <img key={record.outfit} className={css.outfit} data-dsh-island-outfit={record.outfit}
        alt="" draggable={false} decoding="async" src={artUrl(`${record.outfit}.png`)}
        title={outfitName(record.outfit, t)}
        onLoad={event => { event.currentTarget.dataset.ready = 'true' }} />,
      pet.body)}
  </>
}

export function Companion({ active, ...props }: CompanionProps) {
  return active ? <AttachedCompanion {...props} /> : null
}
