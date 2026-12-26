import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import type { DiscoverFace } from '@deepseek-ai/dsh-client-ui-plugin-market/client'
import type { HostObservable } from './settings-sdk-adapter.ts'
import {
  dismissDockNudge,
  getDockEntryState,
  hasCapability,
  openDesktopSurface,
  type DockDismissReason,
} from '@ningbainb/dsh-desktop-client'
import type { WebUIPluginsKey } from './locales.ts'
import { APP_BRAND_ICON_DATA_URL } from './app-brand-icon.generated.ts'
import css from './web-ui-settings.module.css'

export type DesktopExtensionDockEntryProps = {
  wide: boolean
  t: (key: WebUIPluginsKey, params?: Record<string, unknown>) => string
}

type ManagementTab = 'plugins' | 'skills'

type PluginSettingsRequest = Readonly<{ name?: unknown }>
type NativePageRequest = string | Readonly<{ destination: string; sourceUrl?: string; notice?: { name: string; applied: boolean } }>
type WorkshopRetries = { sources: boolean; listing: boolean }
type ManagementNavigation = {
  openBundle?(name: string): boolean
  openPlugins(): boolean
  openSettings(destination: string): boolean
  workshopDiscovery?(): WorkshopDiscovery | undefined
  panelInfo?: HostObservable<{ activePanelId: string | null }>
  generation?: HostObservable<{ id: number } | undefined>
}
export type WorkshopDiscovery = Pick<DiscoverFace, 'reload' | 'retry' | 'select'> & {
  hooks: { discover: Pick<DiscoverFace['hooks']['discover'], 'getSnapshot'> }
}
type PluginSettingsBridge = Readonly<{
  onPluginSettingsOpen?: (listener: (request: PluginSettingsRequest) => void) => () => void
  onNativePageOpen?: (listener: (request: NativePageRequest) => void) => () => void
}>

function mainBridge(): PluginSettingsBridge | undefined {
  return (window as unknown as { dshDesktop?: PluginSettingsBridge }).dshDesktop
}

/** Keep the request active until Discover has a page from the requested source. */
export function selectWorkshopSource(face: WorkshopDiscovery | undefined, sourceUrl: string, retried: WorkshopRetries): boolean {
  if (!face) return false
  const state = face.hooks.discover.getSnapshot()
  if (state.status === 'error' && !retried.sources) {
    retried.sources = true
    face.reload()
  }
  if (state.status !== 'ready' || !state.indexes.some(source => source.url === sourceUrl)) return false
  if (state.selected !== sourceUrl) {
    face.select(sourceUrl)
    return false
  }
  const listing = state.listing
  if (listing?.url !== sourceUrl) return false
  if (listing.status === 'error' && listing.failure !== 'invalid' && !retried.listing) {
    retried.listing = true
    face.retry()
  }
  return listing.status === 'ready' || listing.status === 'more'
}

/** Native navigation owns the requested bundle while the inventory loads.
 * Only older hosts need a single click on the matching package's title. */
export async function openRuntimePluginSettings(
  ownerDocument: Document,
  name: string,
  allowNativeClick: (entry: HTMLElement) => void,
  wait: (callback: () => void, delay: number) => unknown = globalThis.setTimeout,
  navigation?: ManagementNavigation,
  request = new AbortController(),
): Promise<boolean> {
  if (request.signal.aborted || !name.trim() || name.length > 214) return false
  const atTarget = (root: Element) => [...root.querySelectorAll<HTMLElement>('[data-plugin-detail]')].some(item => item.dataset.pluginDetail === name)
  if (atTarget(ownerDocument.body)) return true
  const direct = navigation?.openBundle?.(name) === true
  if (!direct && !navigation?.openPlugins()) {
    const sidebar = ownerDocument.querySelector<HTMLElement>('[data-pane="sidebar"], [class*="sidebarCol"]')
    const entry = sidebar?.querySelector<HTMLElement>('[data-dsh-desktop-management-entry="plugins"]')
    if (!entry) return false
    allowNativeClick(entry)
    entry.click()
  }
  if (request.signal.aborted) return false
  return new Promise((resolve, reject) => {
    let clicked = false
    let loading = false
    let result: boolean | undefined
    const finish = (opened: boolean) => { result = opened; request.abort() }
    const timeout = wait(() => finish(false), 90_000)
    request.signal.addEventListener('abort', () => {
      clearTimeout(timeout as ReturnType<typeof setTimeout>)
      if (result === undefined) reject(request.signal.reason)
      else resolve(result)
    }, { once: true })
    const inspect = (root: Element) => {
      if (atTarget(root)) { finish(true); return }
      if (root.getAttribute('aria-busy') === 'true') { loading = true; return }
      if (clicked) return
      if (!direct) {
        const card = [...root.querySelectorAll<HTMLElement>('[data-plugin-package]')]
          .find(item => item.dataset.pluginPackage === name)
        const button = card?.querySelector<HTMLButtonElement>('button[aria-label]:not([role="switch"], [aria-pressed], [aria-checked], :disabled)')
        if (button) {
          clicked = true
          button.click()
          return
        }
      }
      // The SDK falls back to the list for a bundle that is no longer installed.
      if (loading && root.querySelector('[data-plugin-group], [data-mine-group], [role="alert"], [role="status"], [role="tabpanel"] > p:only-child')) finish(false)
    }
    observePluginPage(ownerDocument, navigation, request, inspect, !direct)()
  })
}

/** Follow only the requested panel. Stop after navigation, a connection reset or user input. */
function observePluginPage(
  doc: Document, navigation: ManagementNavigation | undefined, request: AbortController,
  visit: (panel: Element) => void, legacy = false,
): () => void {
  let panel: Element | null = null
  const stop = () => request.abort()
  const inspect = (records?: MutationRecord[]) => {
    if (panel && !panel.isConnected) { stop(); return }
    if (!panel) {
      panel = doc.querySelector('[data-plugin-panel]')
      if (!panel) { if (legacy) visit(doc.body); return }
      observer.disconnect()
      observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'data-plugin-detail', 'data-plugin-package', 'disabled'] })
      // Notice removal of the panel or an enclosing slot without subscribing to sibling subtrees.
      for (let ancestor = panel.parentElement; ancestor; ancestor = ancestor.parentElement) {
        observer.observe(ancestor, { childList: true })
      }
    } else if (records && !records.some(record => panel?.contains(record.target))) return
    visit(panel)
  }
  const observer = new MutationObserver(inspect)
  const onKey = (event: KeyboardEvent) => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) stop()
  }
  const { panelInfo, generation: connection } = navigation ?? {}
  let previousPanel = panelInfo?.getSnapshot().activePanelId
  const offPanel = panelInfo?.subscribe(() => {
    const active = panelInfo.getSnapshot().activePanelId
    if (active !== previousPanel && active !== 'plugins') stop()
    previousPanel = active
  })
  let generation = connection?.getSnapshot()
  const offConnection = connection?.subscribe(() => {
    const current = connection.getSnapshot()
    if (generation && current?.id !== generation.id) stop()
    generation = current
  })
  doc.addEventListener('keydown', onKey, true)
  request.signal.addEventListener('abort', () => {
    observer.disconnect()
    doc.removeEventListener('keydown', onKey, true)
    offPanel?.()
    offConnection?.()
  }, { once: true })
  return () => {
    if (request.signal.aborted) return
    observer.observe(doc.body, { childList: true, subtree: true })
    inspect()
  }
}

/** The SDK owns list selection, inventory, permissions and group expansion. */
function openPluginGroup(doc: Document, navigation: ManagementNavigation, request: AbortController, group: 'installed' | 'experimental'): void {
  let loading = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const stop = () => request.abort()
  const observe = observePluginPage(doc, navigation, request, panel => {
    // openList may still be committing over Discover or More. Inspect the installed list only.
    const tab = panel.querySelector('[role="tabpanel"]')
    if (tab && !tab.id.endsWith('-installed-panel')) return
    const target = (tab ?? panel).querySelector<HTMLElement>(`[data-plugin-scroll-list] [data-mine-group="${group}"]`)
    if (target) {
      stop()
      // Only expand a collapsed group. No package row or switch is a navigation control.
      target.querySelector<HTMLButtonElement>(':scope > button[aria-controls][aria-expanded="false"]')?.click()
      target.scrollIntoView({ block: 'start', inline: 'nearest' })
      return
    }
    const inventory = tab ?? panel.querySelector('[data-plugin-body] > [data-plugin-bar] ~ div:not([data-client-sync-failure])')
    const heading = inventory?.querySelector('[data-plugin-group="extensions"] h3')
    const more = heading?.parentElement?.querySelector<HTMLButtonElement>('button')
    if (more && group === 'experimental') {
      stop()
      more.click()
      return
    }
    const busy = panel.getAttribute('aria-busy') === 'true'
    if (inventory && !busy && (loading || inventory.querySelector(':scope > p:only-child, [data-plugin-group], [role="alert"]'))) stop()
    loading = busy
  })
  request.signal.addEventListener('abort', () => clearTimeout(retry), { once: true })

  // The navigation service may still be mounting. Once it selects the list,
  // wait for the official rendering without polling slow inventory reads.
  const started = Date.now()
  const openList = () => {
    const opened = navigation.openPlugins()
    if (request.signal.aborted) return
    if (!opened) {
      if (Date.now() - started < 45_000) retry = setTimeout(openList, 200)
      else stop()
      return
    }
    observe()
  }
  // The Installed action already selected the list and may have a result notice.
  if (group === 'installed') observe()
  else openList()
}

/**
 * Reuse the Runtime's existing Plugins and Skill Center sidebar rows while
 * making the Extension Dock their single Desktop destination. The original
 * plugin surfaces remain mounted for ordinary Web hosts and for their APIs.
 */
export function installDesktopManagementRouting(
  ownerDocument: Document,
  t: (key: WebUIPluginsKey, params?: Record<string, unknown>) => string,
  navigation?: ManagementNavigation,
): () => void {
  let disposed = false
  let observer: MutationObserver | undefined
  let sidebar: HTMLElement | null = null
  const managed = new Set<HTMLElement>()
  const bridgedSkillEntries = new Set<HTMLElement>()
  const opening = new WeakSet<HTMLElement>()
  const nativeClicks = new WeakSet<HTMLElement>()
  let unsubscribePluginSettings: (() => void) | undefined
  let unsubscribeNativePage: (() => void) | undefined
  let pageRequest = 0
  let groupRequest: AbortController | undefined
  let settingsRequest: { name: string; controller: AbortController; entry: HTMLElement | null } | undefined
  const cancelPage = (): void => {
    ++pageRequest
    groupRequest?.abort()
    groupRequest = undefined
    settingsRequest?.entry?.removeAttribute('aria-busy')
    settingsRequest?.controller.abort()
    settingsRequest = undefined
  }
  let notice: HTMLElement | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined

  const mark = (entry: HTMLElement | null | undefined, tab: ManagementTab): void => {
    if (entry === null || entry === undefined) return
    if (entry.dataset.dshDesktopManagementEntry !== tab) entry.dataset.dshDesktopManagementEntry = tab
    managed.add(entry)
  }
  const scan = (): void => {
    if (!sidebar?.isConnected) sidebar = ownerDocument.querySelector<HTMLElement>('[data-pane="sidebar"], [class*="sidebarCol"]')
    if (sidebar === null) return
    const plugin = [...sidebar.querySelectorAll<HTMLElement>('button')].find((button) => {
      if (button.closest('[data-slot="sidebar.footer.action"]') !== null) return false
      const label = button.getAttribute('aria-label')?.trim() || button.textContent?.trim() || ''
      return /^(?:插件|Plugins)$/iu.test(label.replace(/\s+/gu, ' '))
    })
    mark(plugin, 'plugins')
    mark(sidebar.querySelector<HTMLElement>('[data-dsh-skill-explorer-entry]'), 'skills')
    for (const entry of sidebar.querySelectorAll<HTMLElement>('[data-dsh-panel-entry="skill-explorer"]')) {
      const button = entry.closest<HTMLButtonElement>('button')
      if (button && !button.hasAttribute('data-dsh-skill-explorer-entry')) {
        button.dataset.dshSkillExplorerEntry = ''
        bridgedSkillEntries.add(button)
      }
      mark(button, 'skills')
    }
  }
  const clearError = (entry: HTMLElement): void => {
    entry.removeAttribute('aria-invalid')
    entry.parentElement?.querySelector('[data-dsh-management-routing-error]')?.remove()
  }
  const showError = (entry: HTMLElement, tab: ManagementTab, settings = false): void => {
    clearError(entry)
    entry.setAttribute('aria-invalid', 'true')
    const message = ownerDocument.createElement('span')
    message.dataset.dshManagementRoutingError = ''
    message.className = css.managementRoutingError
    message.setAttribute('role', 'alert')
    message.textContent = t(settings ? 'pluginSettingsOpenFailed' : tab === 'plugins' ? 'pluginManagementOpenFailed' : 'skillManagementOpenFailed')
    entry.insertAdjacentElement('afterend', message)
  }
  const onClick = (event: Event): void => {
    if (event.isTrusted) cancelPage()
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-dsh-desktop-management-entry]')
      : null
    if (target === null || !ownerDocument.contains(target)) return
    const tab = target.dataset.dshDesktopManagementEntry
    if (tab !== 'plugins' && tab !== 'skills') return
    if (nativeClicks.has(target)) {
      nativeClicks.delete(target)
      return
    }
    if (tab === 'plugins' && navigation) {
      cancelPage()
      clearError(target)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    if (opening.has(target)) return
    opening.add(target)
    target.setAttribute('aria-busy', 'true')
    clearError(target)
    void openDesktopSurface('extensions', { tab }).then(opened => {
      if (!opened) showError(target, tab)
    }).catch(() => showError(target, tab)).finally(() => {
      opening.delete(target)
      target.removeAttribute('aria-busy')
    })
  }

  void hasCapability('extensions.open').then((available) => {
    if (disposed || !available) return
    ownerDocument.addEventListener('click', onClick, true)
    observer = new MutationObserver(records => {
      if (!sidebar?.isConnected || records.some(record => {
        if (record.target.contains(sidebar)) return true
        const nodes = [...record.addedNodes, ...record.removedNodes]
        if (nodes.some(node => node.contains(sidebar))) return true
        if (!sidebar?.contains(record.target)) return false
        const button = (record.target instanceof Element ? record.target : record.target.parentElement)?.closest('button')
        if (button && !managed.has(button) && /^(?:插件|Plugins)$/iu.test(button.getAttribute('aria-label')?.trim() || button.textContent?.trim() || '')) return true
        const selector = 'button, [data-dsh-panel-entry="skill-explorer"]'
        return nodes.some(node => node instanceof Element && (node.matches(selector) || node.querySelector(selector)))
      })) scan()
    })
    observer.observe(ownerDocument.body, { childList: true, subtree: true })
    scan()
    unsubscribePluginSettings = mainBridge()?.onPluginSettingsOpen?.((request) => {
      if (disposed) return
      const name = typeof request?.name === 'string' ? request.name : ''
      if (settingsRequest?.name === name && !settingsRequest.controller.signal.aborted) return
      cancelPage()
      const controller = new AbortController()
      const entry = ownerDocument.querySelector<HTMLElement>('[data-dsh-desktop-management-entry="plugins"]')
      settingsRequest = { name, controller, entry }
      if (entry !== null) {
        entry.setAttribute('aria-busy', 'true')
        clearError(entry)
      }
      const settled = (opened?: boolean) => {
        if (disposed || settingsRequest?.controller !== controller) return
        settingsRequest = undefined
        entry?.removeAttribute('aria-busy')
        if (opened === false) {
          const current = ownerDocument.querySelector<HTMLElement>('[data-dsh-desktop-management-entry="plugins"]')
          if (current) showError(current, 'plugins', true)
        }
      }
      void openRuntimePluginSettings(ownerDocument, name, nativeEntry => nativeClicks.add(nativeEntry), undefined, navigation, controller)
        .then(settled, () => settled(controller.signal.aborted ? undefined : false))
    })
    unsubscribeNativePage = mainBridge()?.onNativePageOpen?.(payload => {
      if (disposed) return
      cancelPage()
      if (!navigation) return
      const destination = typeof payload === 'string' ? payload : payload.destination
      const outcome = typeof payload === 'string' ? undefined : payload.notice
      const sourceUrl = typeof payload === 'string' ? undefined : payload.sourceUrl
      if (destination === 'experimental-plugins') {
        groupRequest = new AbortController()
        openPluginGroup(ownerDocument, navigation, groupRequest, 'experimental')
        return
      }
      const request = pageRequest
      if (destination !== 'plugins' && destination !== 'workshop') {
        navigation.openSettings(destination)
        return
      }
      let opened = false
      let menuOpened = false
      const retried = { sources: false, listing: false }
      const startsAt = Date.now()
      const openDestination = () => {
        if (disposed || request !== pageRequest) return
        if (!opened) opened = navigation.openPlugins()
        if (opened && destination === 'plugins') {
          groupRequest = new AbortController()
          openPluginGroup(ownerDocument, navigation, groupRequest, 'installed')
          if (outcome) {
            notice?.remove()
            clearTimeout(noticeTimer)
            const entry = ownerDocument.createElement('div')
            entry.className = css.nativePluginResult
            entry.setAttribute('role', outcome.applied ? 'status' : 'alert')
            entry.dataset.dshNativePluginResult = outcome.applied ? 'applied' : 'failed'
            entry.textContent = t(outcome.applied ? 'nativePluginUpdated' : 'nativePluginFailed', { name: outcome.name })
            ownerDocument.body.append(entry)
            notice = entry
            noticeTimer = setTimeout(() => entry.remove(), 10_000)
          }
          return
        }
        const tab = ownerDocument.querySelector<HTMLButtonElement>('[data-plugin-panel] [role="tab"][id$="-discover"]')
        if (tab?.getAttribute('aria-selected') === 'false') tab.click()
        if (sourceUrl && navigation.workshopDiscovery) {
          if (tab?.getAttribute('aria-selected') === 'true' && selectWorkshopSource(navigation.workshopDiscovery(), sourceUrl, retried)) return
          if (Date.now() - startsAt < 45_000) globalThis.setTimeout(openDestination, 125)
          return
        }
        const source = ownerDocument.querySelector<HTMLButtonElement>('[data-discover-toolbar] button[aria-haspopup="menu"]')
        if (source) {
          const isWorkshop = (value: string | null) => /创意工坊|Creative Workshop|ningbainb\/deepseek-harness-desktop/iu.test(value ?? '')
          if (isWorkshop(source.textContent)) {
            if (menuOpened && source.getAttribute('aria-expanded') === 'true') source.click()
            return
          }
          if (!menuOpened) { menuOpened = true; source.click() }
          const option = [...ownerDocument.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')]
            .find(button => isWorkshop(button.textContent))
          if (option) { option.click(); return }
        }
        // Initial Desktop connection can remount the official Discover slot.
        if (Date.now() - startsAt < 45_000) globalThis.setTimeout(openDestination, 125)
        else if (source?.getAttribute('aria-expanded') === 'true' && menuOpened) source.click()
      }
      openDestination()
    })
  }).catch(() => {})

  return () => {
    disposed = true
    cancelPage()
    notice?.remove()
    clearTimeout(noticeTimer)
    observer?.disconnect()
    unsubscribePluginSettings?.()
    unsubscribeNativePage?.()
    ownerDocument.removeEventListener('click', onClick, true)
    for (const entry of managed) {
      clearError(entry)
      delete entry.dataset.dshDesktopManagementEntry
      entry.removeAttribute('aria-busy')
    }
    managed.clear()
    for (const entry of bridgedSkillEntries) entry.removeAttribute('data-dsh-skill-explorer-entry')
    bridgedSkillEntries.clear()
  }
}

/** Desktop-only shortcut that opens the Smart Control center. */
export function DesktopSmartControlEntry({ wide, t }: DesktopExtensionDockEntryProps) {
  const [available, setAvailable] = useState(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void hasCapability('extensions.open').then(value => { if (active) setAvailable(value) }).catch(() => {})
    return () => { active = false }
  }, [])
  const openControlCenter = useCallback(async () => {
    if (opening) return
    setOpening(true); setFailed(false)
    try {
      if (!await openDesktopSurface('extensions', { setting: 'control-center' })) setFailed(true)
    } catch { setFailed(true) } finally { setOpening(false) }
  }, [opening])
  if (!available) return null
  const label = t('controlLabel' satisfies WebUIPluginsKey)
  return <div className={css.dockEntry} data-wide={wide ? 'wide' : 'rail'}>
    <button type="button" className={css.dockTrigger} aria-label={label} title={label} disabled={opening} onClick={() => { void openControlCenter() }}>
      <SmartControlIcon wide={wide} />
      {wide && <span className={css.dockTriggerLabel}>{label}</span>}
    </button>
    {failed && <span className={css.dockError} role="alert">{t('controlOpenFailed' satisfies WebUIPluginsKey)}</span>}
  </div>
}

/** Desktop-only shortcut that deep-links straight to the collaboration page. */
export function DesktopCollaborationEntry({ wide, t }: DesktopExtensionDockEntryProps) {
  const [available, setAvailable] = useState(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void hasCapability('extensions.open').then(value => {
      if (active) setAvailable(value)
    }).catch(() => {})
    return () => { active = false }
  }, [])

  const openCollaboration = useCallback(async () => {
    if (opening) return
    setOpening(true)
    setFailed(false)
    try {
      if (!await openDesktopSurface('extensions', { setting: 'value-mode' })) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }, [opening])

  if (!available) return null
  const label = t('collaborationLabel' satisfies WebUIPluginsKey)
  return <div className={css.dockEntry} data-wide={wide ? 'wide' : 'rail'}>
    <button type="button" className={css.dockTrigger} aria-label={label} title={label} disabled={opening} onClick={() => { void openCollaboration() }}>
      <CollaborationIcon wide={wide} />
      {wide && <span className={css.dockTriggerLabel}>{label}</span>}
    </button>
    {failed && <span className={css.dockError} role="alert">{t('collaborationOpenFailed' satisfies WebUIPluginsKey)}</span>}
  </div>
}

type DockNudgePosition = { left: number; bottom: number; arrowLeft: number; beside?: boolean }

export function calculateDockNudgePosition({
  trigger,
  viewportWidth,
  viewportHeight,
}: {
  trigger: Pick<DOMRect, 'left' | 'top' | 'width'>
  viewportWidth: number
  viewportHeight: number
}): DockNudgePosition {
  const margin = 12
  const width = Math.min(288, Math.max(0, viewportWidth - margin * 2))
  const right = trigger.left + trigger.width + 12
  if (trigger.width > 0 && trigger.top >= 48 && right >= margin && right + width <= viewportWidth - margin) {
    return { left: right, bottom: Math.max(margin, viewportHeight - trigger.top - 38), arrowLeft: 0, beside: true }
  }
  const maximumLeft = Math.max(margin, viewportWidth - width - margin)
  const left = Math.min(Math.max(margin, trigger.left), maximumLeft)
  const bottom = Math.max(margin, viewportHeight - trigger.top + 10)
  const arrowLeft = Math.min(Math.max(14, trigger.left + trigger.width / 2 - left - 4), Math.max(14, width - 24))
  return { left, bottom, arrowLeft }
}

/** Desktop-only one-click Extension Dock entry beside the Settings control. */
export function DesktopExtensionDockEntry({ wide, t }: DesktopExtensionDockEntryProps) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [available, setAvailable] = useState(false)
  const [showNudge, setShowNudge] = useState(false)
  const [nudgePosition, setNudgePosition] = useState<DockNudgePosition>()
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void getDockEntryState().then((state) => {
      if (!active) return
      if (state.available === true) {
        setAvailable(true)
        setShowNudge(state.showNudge === true)
      } else {
        setAvailable(false)
      }
    }).catch(() => {})
    return () => { active = false }
  }, [])

  const dismiss = useCallback((reason: DockDismissReason) => {
    setShowNudge(false)
    void dismissDockNudge(reason).catch(() => {})
  }, [])

  useEffect(() => {
    if (!showNudge) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismiss('escape')
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [dismiss, showNudge])

  const updateNudgePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (trigger === null) return
    setNudgePosition(calculateDockNudgePosition({
      trigger: trigger.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }))
  }, [])

  useLayoutEffect(() => {
    if (!showNudge) return
    updateNudgePosition()
    window.addEventListener('resize', updateNudgePosition)
    window.addEventListener('scroll', updateNudgePosition, true)
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(updateNudgePosition)
      : undefined
    if (triggerRef.current !== null) observer?.observe(triggerRef.current)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', updateNudgePosition)
      window.removeEventListener('scroll', updateNudgePosition, true)
    }
  }, [showNudge, updateNudgePosition, wide])

  const openDock = useCallback(async () => {
    if (opening) return
    setShowNudge(false)
    setFailed(false)
    setOpening(true)
    void dismissDockNudge('clicked').catch(() => {})
    try {
      const opened = await openDesktopSurface('extensions')
      if (!opened) {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }, [opening])

  if (!available) return null
  const label = t('dockLabel' satisfies WebUIPluginsKey)

  return (
    <div className={css.dockEntry} data-wide={wide ? 'wide' : 'rail'} data-dsh-extension-dock-entry="">
      <button
        ref={triggerRef}
        type="button"
        className={css.dockTrigger}
        aria-label={label}
        title={label}
        aria-describedby={showNudge ? 'dsh-extension-dock-nudge' : undefined}
        disabled={opening}
        onClick={() => { void openDock() }}
      >
        <DockIcon wide={wide} />
        {wide && <span className={css.dockTriggerLabel}>{label}</span>}
      </button>
      {showNudge && nudgePosition && createPortal(
        <div
          id="dsh-extension-dock-nudge"
          className={css.dockNudge} data-beside={nudgePosition.beside}
          role="status"
          style={{
            left: nudgePosition.left,
            bottom: nudgePosition.bottom,
            '--dock-nudge-arrow-left': `${nudgePosition.arrowLeft}px`,
          } as CSSProperties}
        >
          <span>{t('dockNudge' satisfies WebUIPluginsKey)}</span>
          <button
            type="button"
            className={css.dockNudgeClose}
            aria-label={t('dockDismiss' satisfies WebUIPluginsKey)}
            onClick={() => dismiss('close')}
          >
            ×
          </button>
        </div>,
        document.body,
      )}
      {failed && (
        <span className={css.dockError} role="alert">
          {t('dockOpenFailed' satisfies WebUIPluginsKey)}
        </span>
      )}
    </div>
  )
}

function DockIcon({ wide }: { wide?: boolean }) {
  return (
    <img
      className={css.dockBrandIcon}
      src={APP_BRAND_ICON_DATA_URL}
      width={wide ? 20 : 22}
      height={wide ? 20 : 22}
      alt=""
      aria-hidden="true"
    />
  )
}

function CollaborationIcon({ wide }: { wide?: boolean }) {
  const size = wide ? 16 : 18
  return <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="5" cy="5" r="2" />
    <circle cx="11" cy="5" r="2" />
    <path d="M1.8 12.8c.4-2 1.5-3 3.2-3s2.8 1 3.2 3M7.8 12.8c.4-2 1.5-3 3.2-3s2.8 1 3.2 3" />
  </svg>
}

function SmartControlIcon({ wide }: { wide?: boolean }) {
  const size = wide ? 16 : 18
  return <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.8" y="2.2" width="12.4" height="8.2" rx="1.5" />
    <path d="M5.3 13.8h5.4M8 10.5v3.3M10.2 5.2l2.5 2.5M10.2 7.7l2.5-2.5" />
  </svg>
}

