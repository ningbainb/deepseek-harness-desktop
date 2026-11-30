/**
 * dsh-web-ui compat shim, browser half (folded into the aggregate package).
 *
 * The current dsh web shell renders its grid columns without the legacy
 * `data-pane` / `data-dsh-frame` hooks (the columns carry css-module class
 * names such as `*_sidebarCol` / `*_centerCol` / `*_detailsCol`). The
 * dsh-web-ui family plugins (task-board, ssh, aionui-panel, several skins)
 * mount at the DOM level through those legacy selectors, so without them the
 * plugins stay silent even though they load.
 *
 * This shim stamps the expected attributes onto the real shell elements and
 * re-applies them on any DOM mutation (React re-renders that re-create the
 * columns), which restores every DOM-mounting plugin and the skins' column
 * selectors in one place. It only ever WRITES attributes; it never removes
 * nodes and never disturbs React's reconciliation.
 */
import type { Context } from '@deepseek-ai/cordis'
import './sidebar-rail.module.css'
import './dock-entry.module.css'
import { installTurnNavigator } from './turn-navigator.ts'
import { mountDockEntry } from './dock-entry.ts'
import { needsShimPass } from './shim-observer.ts'

/** Column shims: element selector → attribute to stamp. */
const COLUMN_SHIMS: ReadonlyArray<readonly [selector: string, pane: string]> = [
  ['[class*="sidebarCol"]', 'sidebar'],
  ['[class*="centerCol"]', 'conversation'],
  ['[class*="detailsCol"]', 'details'],
]

/**
 * The current shell writes rail-only layout declarations directly onto the
 * footer slot wrapper. It removes the width/flex declarations when the rail
 * opens again, but older shell builds leave `margin-inline:auto` and
 * `justify-content:center` behind. Clear only those known rail declarations
 * while the sidebar is wide so the shell's normal footer layout can resume.
 */
function resetExpandedFooterActionStyles(sidebar: HTMLElement, isCollapsed: boolean): void {
  if (isCollapsed) return
  for (const action of sidebar.querySelectorAll<HTMLElement>('[data-slot="sidebar.footer.action"]')) {
    if (action.style.getPropertyValue('margin-inline') === 'auto') {
      action.style.removeProperty('margin-inline')
    }
    if (action.style.getPropertyValue('justify-content') === 'center') {
      action.style.removeProperty('justify-content')
    }
  }
}

/** Stamp the shell and return the same nodes for the layout observers. */
function applyShims() {
  const columns: Element[] = []
  for (const [selector, pane] of COLUMN_SHIMS) {
    const column = document.querySelector(selector)
    if (!column) continue
    if (column.getAttribute('data-pane') !== pane) column.setAttribute('data-pane', pane)
    columns.push(column)
  }

  const sidebarEl = document.querySelector<HTMLElement>('[data-pane="sidebar"], [class*="sidebarCol"]')
  const frame = sidebarEl?.parentElement ?? null
  if (frame !== null && frame.getAttribute('data-dsh-frame') !== '') {
    frame.setAttribute('data-dsh-frame', '')
  }

  // Current shells own the frame's collapse state, including a zero-width
  // Windows sidebar and widths in flight during animation. Mirror that state
  // without writing it back. Older shells still need geometry/class fallback.
  const nativeFrame = frame !== null && document.querySelector('[data-rightbar-col]')?.parentElement === frame
  const sidebarClassName = typeof sidebarEl?.className === 'string' ? sidebarEl.className : ''
  const isCollapsed = sidebarEl !== null && (nativeFrame ? frame.hasAttribute('data-sidebar-collapsed') : (
    (sidebarEl.offsetWidth > 0 && sidebarEl.offsetWidth <= 80) ||
    /(?:^|\s)(?:[^\s]+_)?collapsed(?:\s|$)/u.test(sidebarClassName)
  ))

  if (sidebarEl !== null) {
    resetExpandedFooterActionStyles(sidebarEl, isCollapsed)
  }

  if (frame !== null && !nativeFrame) {
    if (isCollapsed && !frame.hasAttribute('data-sidebar-collapsed')) {
      frame.setAttribute('data-sidebar-collapsed', '')
    } else if (!isCollapsed && frame.hasAttribute('data-sidebar-collapsed')) {
      frame.removeAttribute('data-sidebar-collapsed')
    }
  }

  if (sidebarEl !== null) {
    if (isCollapsed && !sidebarEl.hasAttribute('data-sidebar-collapsed')) {
      sidebarEl.setAttribute('data-sidebar-collapsed', '')
    } else if (!isCollapsed && sidebarEl.hasAttribute('data-sidebar-collapsed')) {
      sidebarEl.removeAttribute('data-sidebar-collapsed')
    }
  }

  if (isCollapsed && !document.body.hasAttribute('data-sidebar-collapsed')) {
    document.body.setAttribute('data-sidebar-collapsed', '')
  } else if (!isCollapsed && document.body.hasAttribute('data-sidebar-collapsed')) {
    document.body.removeAttribute('data-sidebar-collapsed')
  }

  return { sidebar: sidebarEl, columns }
}

/** Required services: none — the shim must run before any DOM mount waits. */
export const inject = [] as const

/**
 * Register the shim for the page lifetime.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    let { sidebar, columns } = applyShims()
    let frame: number | undefined
    let disposed = false
    let sidebarWidth: number | undefined
    const schedulePass = (): void => {
      if (disposed || frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        const next = applyShims()
        if (next.sidebar !== sidebar) {
          if (sidebar) resizeObserver?.unobserve(sidebar)
          sidebar = next.sidebar
          sidebarWidth = undefined
          if (sidebar) resizeObserver?.observe(sidebar)
        }
        columns = next.columns
      })
    }
    // The shell renders after boot settlement and React can re-create the
    // columns on re-render; re-stamp on any DOM mutation. The callback only
    // schedules a coalesced pass — mutations never run the sweep inline, and
    // the pass short-circuits once every attribute is in place. Writes only
    // the same attribute values, so this never fights React.
    const observer = new MutationObserver(records => {
      if (needsShimPass(records, sidebar, columns)) schedulePass()
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-wide', 'data-rail', 'data-sidebar-collapsed'] })

    let resizeObserver: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(entries => {
        const entry = entries.find(item => item.target === sidebar)
        if (!entry || entry.contentRect.width === sidebarWidth) return
        sidebarWidth = entry.contentRect.width
        schedulePass()
      })
      if (sidebar) resizeObserver.observe(sidebar)
    }

    return () => {
      disposed = true
      observer.disconnect()
      resizeObserver?.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  })

  // Conversation turn navigator: floating ↑ ↓ ⤓ buttons in the chat pane.
  ctx.effect(() => installTurnNavigator(), 'dsh-web-ui-all: turn navigator')

  // Desktop Extension Dock entry: sidebar button that opens the Dock window.
  ctx.effect(() => mountDockEntry(), 'dsh-web-ui-all: dock entry')
}
