export const SIDEBAR_TOOLS_CSS = `
/* rc3's scrollport is a grid with a 4px leading gutter. Additive rows must
   join its content column in DOM order instead of reusing native fixed rows. */
[data-dsh-tool-host] {
  grid-auto-rows: max-content;
}
[data-dsh-tool-host] > [data-dsh-tools-toggle],
[data-dsh-tool-host] > [data-dsh-collapsible-tool],
[data-dsh-tool-host] > [data-dsh-workspace-region] {
  grid-column: 2;
  grid-row: auto;
}
[data-dsh-tool-host][data-dsh-tools-collapsed="true"] > [data-dsh-collapsible-tool]:not(nav),
[data-dsh-tool-host][data-dsh-tools-collapsed="true"] > nav[data-dsh-collapsible-tool]:not(:has([data-dsh-primary-panel="true"])),
[data-dsh-tool-host][data-dsh-tools-collapsed="true"] > nav[data-dsh-collapsible-tool]:has([data-dsh-primary-panel="true"]) button:not(:has([data-dsh-primary-panel="true"])) {
  display: none !important;
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] {
  flex-shrink: 1;
  min-block-size: 0;
  max-block-size: min(40vh, 224px);
  margin-block: 2px 8px;
  padding: 4px;
  border-radius: var(--dsw-radius-md, 12px);
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08)) 60%, transparent);
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 4px;
  box-sizing: border-box;
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] [class*="panelEntry"] {
  border-inline: 0;
  border-radius: var(--dsw-radius-sm, 8px);
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] [class*="panelRow"],
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] [data-agent-inbox-entry] {
  min-height: 30px;
  padding: 4px 8px;
  border-inline: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 13px;
  line-height: 20px;
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] [class*="panelUnpin"] {
  top: 1px;
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] > [class*="moreAnchor"] {
  order: 99;
  margin-top: 2px;
  padding-top: 3px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.14));
}
[data-dsh-tool-host] > nav[data-dsh-collapsible-tool] > [class*="moreAnchor"] [class*="panelRow"] {
  color: var(--dsw-alias-label-secondary);
}
[data-pane="sidebar"][data-sidebar-collapsed] [data-dsh-tool-host] > nav[data-dsh-collapsible-tool] {
  margin-block: 0 8px;
  padding: 0;
  border-radius: 0;
  background: transparent;
}
[data-dsh-tool-host] > [data-dsh-workspace-region] {
  flex: 1 1 min(160px, 25vh);
  min-block-size: min(120px, 20vh);
}
[data-dsh-tools-toggle] {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  inline-size: 100%;
  min-block-size: 28px;
  margin-block: 0 2px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  text-align: start;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
[data-dsh-tools-toggle]::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  margin-inline: 3px 1px;
  border: solid var(--dsw-alias-label-tertiary, currentColor);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
  transition: transform 140ms ease, border-color 120ms ease;
}
[data-dsh-tools-toggle][aria-expanded="true"]::before {
  transform: translateY(-1px) rotate(45deg);
  border-color: var(--dsw-alias-label-secondary, currentColor);
}
[data-dsh-tools-toggle]:hover {
  background: var(--dsw-alias-interactive-bg-hover, #80808018);
  color: var(--dsw-alias-label-primary, inherit);
}
[data-dsh-tools-toggle]:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4d78e8); outline-offset: -2px; }
[data-pane="sidebar"][data-sidebar-collapsed] [data-dsh-tools-toggle] { inline-size: 36px; min-block-size: 36px; padding-inline: 0; justify-content: center; align-self: center; }
[data-pane="sidebar"][data-sidebar-collapsed] [data-dsh-tools-toggle]::before { margin-inline: 0; }
[data-pane="sidebar"][data-sidebar-collapsed] [data-dsh-tools-toggle] span { display: none; }
[data-dsh-tools-meta] {
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
[data-dsh-tools-count] {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
[data-dsh-tools-count][hidden] { display: none; }
[data-dsh-tools-pending] {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3370ff) 14%, transparent);
  color: var(--dsw-alias-brand-primary, #3370ff);
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
[data-dsh-tools-pending][hidden] { display: none; }

/* Cohesive 3-tier Desktop sidebar footer:
   Tier 1 (Usage card) -> Tier 2 (Paired Dock & Private Apps quick-launch) -> Tier 3 (Settings + Update/Remote). */
[data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] {
  gap: 4px 6px;
}
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] {
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.14));
}
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [data-dsh-usage-foot-card] [data-dsh-part="foot-card"] {
  margin: 0;
  border-radius: 10px;
}
[data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-dsh-extension-dock-entry][data-wide="wide"] {
  flex: 1 1 116px;
  width: auto;
  order: 1;
  min-width: 0;
}
[data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-private-app-sidebar][data-wide="wide"] {
  flex: 1 1 116px;
  width: auto;
  order: 2;
  min-width: 0;
  height: 32px;
  border-radius: 10px;
}
[data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-dsh-extension-dock-entry][data-wide="wide"] > button {
  justify-content: center;
  height: 32px;
  border-radius: 10px;
}
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-dsh-extension-dock-entry][data-wide="wide"] > button,
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-private-app-sidebar][data-wide="wide"] {
  background: color-mix(in srgb, currentColor 4%, transparent);
}
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-dsh-extension-dock-entry][data-wide="wide"] > button:hover:not(:disabled),
html:not([data-dsh-skin]) [data-dsh-frame]:not([data-sidebar-collapsed]) [data-pane="sidebar"] [class*="footArea"] [class*="footerActions"] > [data-slot="sidebar.footer.action"] > [data-private-app-sidebar][data-wide="wide"]:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}
@media (prefers-reduced-motion: reduce) {
  [data-dsh-tools-toggle],
  [data-dsh-tools-toggle]::before {
    transition: none;
  }
}
`

export function installSidebarTools() {
  globalThis.dshSidebarToolsController?.dispose()
  const key = 'dsh-desktop-sidebar-tools-v1'
  const readState = () => {
    try { return localStorage.getItem(key) !== 'expanded' } catch { return true }
  }
  let collapsed = readState()
  let sidebar, root, region, frame, disposed = false, nextId = 0
  const rows = new Set()
  const ownedIds = new Map()
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('data-dsh-tools-toggle', '')
  const label = document.createElement('span')
  label.setAttribute('data-dsh-tools-label', '')
  const meta = document.createElement('span')
  meta.setAttribute('data-dsh-tools-meta', '')
  const pendingBadge = document.createElement('span')
  pendingBadge.setAttribute('data-dsh-tools-pending', '')
  pendingBadge.hidden = true
  const countBadge = document.createElement('span')
  countBadge.setAttribute('data-dsh-tools-count', '')
  meta.append(pendingBadge)
  meta.append(countBadge)
  button.append(label)
  button.append(meta)
  const countRowTools = row => {
    if (!row.matches('nav')) return 1
    let total = 0
    for (const child of row.children ?? []) {
      const cls = typeof child.className === 'string' ? child.className : ''
      if (cls.includes('moreAnchor')) continue
      if (child.matches?.('button') || Boolean(child.querySelector?.('button'))) total++
    }
    return total
  }
  const release = () => {
    button.remove()
    for (const row of rows) row.removeAttribute('data-dsh-collapsible-tool')
    for (const [row, id] of ownedIds) if (row.id === id) row.removeAttribute('id')
    rows.clear()
    ownedIds.clear()
    root?.removeAttribute('data-dsh-tool-host')
    root?.removeAttribute('data-dsh-tools-collapsed')
    region?.removeAttribute('data-dsh-workspace-region')
    root = undefined
    region = undefined
  }
  const sync = () => {
    frame = undefined
    if (disposed) return
    sidebar = document.querySelector('[data-pane="sidebar"], [class*="sidebarCol"]')
    const nativePanels = sidebar?.querySelector('nav[aria-label="全局面板"], nav[aria-label="Global panels"]')
      ?? sidebar?.querySelector('[data-slot="sidebar.panellist"]')?.closest('nav')
    const nextRoot = nativePanels?.parentElement
      ?? sidebar?.querySelector('[class*="logoRow"]')?.parentElement
    if (nextRoot !== root) { release(); root = nextRoot }
    if (!root) return
    const targets = [...root.children].filter(child => child === nativePanels || child.matches(
      '[data-dsh-taskboard-entry], [data-dsh-ssh-entry], [data-dsh-aionui-entry], [data-dsh-gitgraph-entry]',
    ))
    for (const row of rows) {
      if (!targets.includes(row)) {
        row.removeAttribute('data-dsh-collapsible-tool')
        if (ownedIds.get(row) === row.id) row.removeAttribute('id')
        ownedIds.delete(row)
        rows.delete(row)
      }
    }
    if (!targets.length) { release(); return }
    root.setAttribute('data-dsh-tool-host', '')
    for (const row of targets) {
      row.setAttribute('data-dsh-collapsible-tool', '')
      rows.add(row)
      if (!row.id) {
        row.id = `dsh-sidebar-tools-${nextId++}`
        ownedIds.set(row, row.id)
      }
    }
    const nextRegion = [...root.children].find(child => child.querySelector('[data-slot="sidebar.workspaces"]'))
    if (region !== nextRegion) {
      region?.removeAttribute('data-dsh-workspace-region')
      region = nextRegion
      region?.setAttribute('data-dsh-workspace-region', '')
    }
    const chinese = nativePanels?.getAttribute('aria-label') === '全局面板'
      || document.documentElement.lang.toLowerCase().startsWith('zh')
    const name = collapsed ? (chinese ? '展开工具' : 'Expand tools') : (chinese ? '收起工具' : 'Collapse tools')
    const titleText = chinese ? '工具' : 'Tools'
    const count = targets.reduce((total, row) => total + countRowTools(row), 0)
    if (label.textContent !== titleText) label.textContent = titleText
    const countText = String(count)
    if (countBadge.textContent !== countText) countBadge.textContent = countText
    countBadge.hidden = count <= 0
    const pendingCount = Number(nativePanels?.querySelector?.('[data-agent-inbox-entry]')?.getAttribute?.('data-pending-count') || 0)
    pendingBadge.hidden = !(collapsed && pendingCount > 0)
    if (pendingCount > 0) pendingBadge.textContent = String(pendingCount)
    button.setAttribute('aria-label', name)
    button.title = name
    button.setAttribute('aria-expanded', String(!collapsed))
    button.setAttribute('aria-controls', targets.map(row => row.id).join(' '))
    if (collapsed && targets.some(row => row.contains(document.activeElement))) button.focus()
    root.setAttribute('data-dsh-tools-collapsed', String(collapsed))
    if (button.parentElement !== root || button.nextElementSibling !== targets[0]) root.insertBefore(button, targets[0])
  }
  const schedule = () => { if (!disposed && frame === undefined) frame = requestAnimationFrame(sync) }
  const observer = new MutationObserver(records => {
    if (!sidebar?.isConnected || (root && !root.isConnected) || records.some(record =>
      record.target === root || record.target.contains(sidebar)
      || (!root && sidebar.contains(record.target))
      || (record.target.matches?.('nav') && sidebar.contains(record.target))
      || (record.attributeName === 'data-pending-count' && sidebar.contains(record.target))
      || [...(record.addedNodes ?? []), ...(record.removedNodes ?? [])].some(node => node.contains(sidebar)))) schedule()
  })
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-pending-count'] })
  const localeObserver = new MutationObserver(schedule)
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  const toggle = () => {
    collapsed = !collapsed
    try { localStorage.setItem(key, collapsed ? 'collapsed' : 'expanded') } catch {}
    sync()
  }
  const storage = event => { if (event.key === key) { collapsed = readState(); schedule() } }
  const dispose = () => {
    disposed = true
    if (frame !== undefined) cancelAnimationFrame(frame)
    observer.disconnect()
    localeObserver.disconnect()
    button.removeEventListener('click', toggle)
    globalThis.removeEventListener('storage', storage)
    globalThis.removeEventListener('pagehide', dispose)
    release()
    if (globalThis.dshSidebarToolsController?.dispose === dispose) delete globalThis.dshSidebarToolsController
  }
  button.addEventListener('click', toggle)
  globalThis.addEventListener('storage', storage)
  globalThis.addEventListener('pagehide', dispose)
  globalThis.dshSidebarToolsController = { dispose }
  sync()
  return true
}

export const SIDEBAR_TOOLS_SCRIPT = `(${installSidebarTools.toString()})()`
