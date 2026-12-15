import { officeAppsStore } from './office-apps-store.ts'

const STYLE_ID = 'dsh-work-mode-switcher-styles'
const HOST_ATTR = 'data-dsh-mode-switcher-host'
const SIDEBAR_SELECTOR = '[data-pane="sidebar"], [class*="sidebarCol"]'
const TOOLS_SELECTOR = '[data-dsh-tools-toggle]'
const WORKSPACES_SELECTOR = '[data-slot="sidebar.workspaces"]'
const NEW_SESSION = /^(?:新会话|新对话|New chat|New session)$/iu

function isNewSession(element: Element) {
  // The native session action sits in a horizontal slot beside its shortcut.
  // Mount in the scrollport above Tools instead of squeezing that action.
  return element.localName === 'button' && !element.closest('[data-slot="sidebar.session.action"], [data-sidebar-list-area]') && (NEW_SESSION.test(element.textContent?.trim() ?? '')
    || NEW_SESSION.test(element.getAttribute('aria-label')?.trim() ?? ''))
}

const SWITCHER_CSS = `
[${HOST_ATTR}] {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
  padding: 3px;
  margin: 0 0 6px;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-interactive-bg-hover);
  grid-column: 2;
}
[${HOST_ATTR}] button[data-mode-tab] {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-block-size: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
@media (hover: hover) {
  [${HOST_ATTR}] button[data-mode-tab]:hover {
    color: var(--dsw-alias-label-primary);
  }
}
[${HOST_ATTR}] button[data-mode-tab][aria-selected="true"] {
  background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.08));
}
[${HOST_ATTR}] button[data-mode-tab]:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8));
  outline-offset: -2px;
}
[${HOST_ATTR}] [data-mode-badge] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary, #10a37f) 16%, transparent));
  color: var(--dsw-alias-state-success-primary, #10a37f);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
[${HOST_ATTR}] [data-mode-badge][hidden] {
  display: none;
}
:root[data-dsh-experience-mode="office"] [data-dsh-tools-toggle],
:root[data-dsh-experience-mode="office"] nav[data-dsh-collapsible-tool] {
  display: none !important;
}
[data-pane="sidebar"][data-sidebar-collapsed] [${HOST_ATTR}] {
  grid-template-columns: 1fr;
  margin: 4px auto 6px;
  width: 36px;
}
[data-pane="sidebar"][data-sidebar-collapsed] [${HOST_ATTR}] [data-mode-label],
[data-pane="sidebar"][data-sidebar-collapsed] [${HOST_ATTR}] [data-mode-badge] {
  display: none;
}
[data-pane="sidebar"][data-sidebar-collapsed] [${HOST_ATTR}] button[data-mode-tab] {
  padding: 4px;
}
@media (prefers-reduced-motion: reduce) {
  [${HOST_ATTR}] button[data-mode-tab] {
    transition: none;
  }
}
`

export interface SidebarModeSwitcherOptions {
  locale?: () => string
  onEnterOfficeMode?: () => void
  onEnterDevMode?: () => void
}

function createCodeSvg(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.65')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const left = doc.createElementNS(ns, 'polyline')
  left.setAttribute('points', '16 18 22 12 16 6')
  const right = doc.createElementNS(ns, 'polyline')
  right.setAttribute('points', '8 6 2 12 8 18')
  svg.append(left, right)
  return svg
}

function createWorkSvg(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.65')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const rect = doc.createElementNS(ns, 'rect')
  rect.setAttribute('x', '3')
  rect.setAttribute('y', '6')
  rect.setAttribute('width', '18')
  rect.setAttribute('height', '14')
  rect.setAttribute('rx', '2')
  const handle = doc.createElementNS(ns, 'path')
  handle.setAttribute('d', 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2')
  const line = doc.createElementNS(ns, 'path')
  line.setAttribute('d', 'M3 12h18')
  svg.append(rect, handle, line)
  return svg
}

export function installSidebarModeSwitcher(
  doc: Document,
  options: SidebarModeSwitcherOptions = {},
): () => void {
  if (!doc?.body || !doc?.head) return () => {}

  officeAppsStore.syncExperienceModeFromStorage()

  let style = doc.getElementById(STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = SWITCHER_CSS
    doc.head.appendChild(style)
  }

  const host = doc.createElement('div')
  host.setAttribute(HOST_ATTR, 'true')
  host.setAttribute('role', 'tablist')

  const devBtn = doc.createElement('button')
  devBtn.type = 'button'
  devBtn.setAttribute('role', 'tab')
  devBtn.setAttribute('data-mode-tab', 'dev')
  const devLabel = doc.createElement('span')
  devLabel.setAttribute('data-mode-label', '')
  devBtn.append(createCodeSvg(doc), devLabel)

  const officeBtn = doc.createElement('button')
  officeBtn.type = 'button'
  officeBtn.setAttribute('role', 'tab')
  officeBtn.setAttribute('data-mode-tab', 'office')
  const officeLabel = doc.createElement('span')
  officeLabel.setAttribute('data-mode-label', '')
  const officeBadge = doc.createElement('span')
  officeBadge.setAttribute('data-mode-badge', '')
  officeBadge.hidden = true
  officeBtn.append(createWorkSvg(doc), officeLabel, officeBadge)

  host.append(devBtn, officeBtn)

  let disposed = false
  let frame: number | undefined
  let sidebar: Element | null = null
  let anchor: Element | null = null
  let afterSession = false
  let lastLabels = ''

  const isEnglish = (): boolean => {
    const loc = options.locale?.() || doc.documentElement.lang || 'zh'
    return loc.toLowerCase().startsWith('en')
  }

  const setTabStop = (button: HTMLButtonElement): void => {
    devBtn.tabIndex = button === devBtn ? 0 : -1
    officeBtn.tabIndex = button === officeBtn ? 0 : -1
  }
  const focusedTab = () => doc.activeElement === devBtn ? devBtn : doc.activeElement === officeBtn ? officeBtn : null

  // Moving focus must not enter Office, load connectors or start a session.
  // Enter and Space activate the focused button through its native click.
  host.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
    const vertical = host.getAttribute('aria-orientation') === 'vertical'
    const arrows = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    const next = event.key === 'Home' ? devBtn : event.key === 'End' ? officeBtn
      : arrows.includes(event.key) ? (event.target === devBtn ? officeBtn : devBtn) : null
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    setTabStop(next)
    next.focus({ preventScroll: true })
  })
  host.addEventListener('focusout', event => {
    if (event.relatedTarget !== devBtn && event.relatedTarget !== officeBtn) {
      setTabStop(officeAppsStore.getSnapshot().experienceMode === 'office' ? officeBtn : devBtn)
    }
  })

  const syncLabelsAndSelection = (): void => {
    const en = isEnglish()
    const snap = officeAppsStore.getSnapshot()
    const inOffice = snap.experienceMode === 'office'
    const connectedCount = snap.snapshot?.connectedCount ?? 0
    const vertical = !!sidebar?.hasAttribute('data-sidebar-collapsed')
    const labels = [en, inOffice, connectedCount, vertical].join('/')
    if (labels === lastLabels) return
    lastLabels = labels

    host.setAttribute('aria-label', en ? 'Experience mode' : '使用模式切换')
    const devText = en ? 'Pro' : '专业模式'
    const officeText = en ? 'Office' : '办公模式'
    host.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal')
    devBtn.setAttribute('aria-label', devText)
    officeBtn.setAttribute('aria-label', connectedCount > 0 ? officeText + ' ' + connectedCount : officeText)
    setTabStop(focusedTab() ?? (inOffice ? officeBtn : devBtn))
    if (devLabel.textContent !== devText) devLabel.textContent = devText
    if (officeLabel.textContent !== officeText) officeLabel.textContent = officeText
    devBtn.title = en ? 'Full developer & agent tools' : '完整开发与全能工具模式（含办公能力）'
    officeBtn.title = en ? 'Simplified daily office mode' : '极简办公模式（聚焦办公任务与文档协作）'
    devBtn.setAttribute('aria-selected', String(!inOffice))
    officeBtn.setAttribute('aria-selected', String(inOffice))
    officeBadge.hidden = connectedCount <= 0
    const badgeText = connectedCount > 0 ? String(connectedCount) : ''
    if (officeBadge.textContent !== badgeText) officeBadge.textContent = badgeText
  }

  devBtn.addEventListener('click', () => {
    officeAppsStore.setExperienceMode('dev')
    options.onEnterDevMode?.()
  })

  officeBtn.addEventListener('click', () => {
    officeAppsStore.setExperienceMode('office')
    officeAppsStore.ensureLoaded()
    options.onEnterOfficeMode?.()
  })

  const mountOrSync = (): void => {
    frame = undefined
    if (disposed) return
    observer.disconnect()
    if (!sidebar?.isConnected) sidebar = doc.querySelector(SIDEBAR_SELECTOR)
    if (!sidebar) {
      anchor = null
      observer.observe(doc.documentElement, { childList: true, subtree: true })
      return
    }

    anchor = null
    for (const button of sidebar.querySelectorAll('button')) {
      if (!host.contains(button) && isNewSession(button)) {
        anchor = button
        break
      }
    }
    afterSession = !!anchor
    anchor ??= sidebar.querySelector(TOOLS_SELECTOR) ?? sidebar.querySelector(WORKSPACES_SELECTOR)

    if (anchor && anchor.parentElement) {
      const parent = anchor.parentElement
      const focused = focusedTab()
      if (afterSession) {
        if (anchor.nextElementSibling !== host) anchor.after(host)
      } else if (host.parentElement !== parent || host.nextElementSibling !== anchor) {
        parent.insertBefore(host, anchor)
      }
      if (focused && doc.activeElement !== focused) {
        setTabStop(focused)
        focused.focus({ preventScroll: true })
      }
    }
    syncLabelsAndSelection()

    // Once the primary anchor is mounted, observe only its ancestors' direct
    // children. Streamed content and session row updates never reach us.
    if (afterSession && anchor) {
      observer.observe(anchor, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] })
    }
    for (let node = afterSession ? anchor?.parentElement : sidebar; node; node = node.parentElement) {
      const fallback = node === sidebar && !afterSession
      observer.observe(node, {
        childList: true, subtree: fallback, characterData: fallback,
        ...(node === sidebar && { attributes: true, attributeFilter: ['data-sidebar-collapsed'] }),
      })
    }
  }

  const schedule = (): void => {
    if (disposed || frame !== undefined) return
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(mountOrSync)
    } else {
      mountOrSync()
    }
  }

  const unsubscribeStore = officeAppsStore.subscribe(() => {
    syncLabelsAndSelection()
  })
  const observer = new MutationObserver(records => {
    const currentSidebar = sidebar
    if (currentSidebar?.isConnected) {
      if (records.some(record => record.attributeName === 'data-sidebar-collapsed')) syncLabelsAndSelection()
      if (anchor && (!currentSidebar.contains(anchor) || !currentSidebar.contains(host)
        || (afterSession ? anchor.nextElementSibling !== host || !isNewSession(anchor) : host.nextElementSibling !== anchor))) {
        schedule()
        return
      }
      if (afterSession) return
      // The tools/workspaces fallback can be mounted before the new-session
      // button. Inspect only newly inserted subtrees until it arrives.
      for (const record of records) {
        if (!currentSidebar.contains(record.target) || host.contains(record.target)) continue
        const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target as Element : record.target.parentElement
        const button = target?.closest('button')
        if (button && isNewSession(button)) return schedule()
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue
          const element = node as Element
          if (isNewSession(element) || (!anchor?.matches(TOOLS_SELECTOR)
            && (element.matches(TOOLS_SELECTOR) || element.querySelector(TOOLS_SELECTOR)))
            || (!anchor && (element.matches(WORKSPACES_SELECTOR) || element.querySelector(WORKSPACES_SELECTOR)))) return schedule()
          for (const child of element.querySelectorAll('button')) if (isNewSession(child)) return schedule()
        }
      }
      return
    }
    if (currentSidebar || records.some(({ addedNodes }) => Array.from(addedNodes).some(node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return false
      const element = node as Element
      return element.matches(SIDEBAR_SELECTOR) || element.querySelector(SIDEBAR_SELECTOR) !== null
    }))) schedule()
  })
  const localeObserver = new MutationObserver(syncLabelsAndSelection)
  mountOrSync()
  localeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['lang'] })

  return () => {
    disposed = true
    if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frame)
    }
    unsubscribeStore()
    observer.disconnect()
    localeObserver.disconnect()
    host.remove()
  }
}
