import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LocalGrowthSummary } from './LocalGrowthSummary.tsx'
import type { LocalGrowthLocaleKey } from './locales.ts'
import type { GrowthShortcutKey } from './growth-shortcut-copy.ts'
import settingsCss from './dock-settings.module.css'
import sidebarCss from './web-ui-settings.module.css'

interface GrowthShortcutBridge {
  getGrowthShortcutPinned(): Promise<boolean>
  setGrowthShortcutPinned(pinned: boolean): Promise<boolean>
  onGrowthShortcutChanged(callback: () => void): () => void
}

function growthShortcutBridge(): GrowthShortcutBridge | undefined {
  const host = window as Window & {
    dshDesktop?: Partial<GrowthShortcutBridge>
    dshDockSettings?: Partial<GrowthShortcutBridge>
  }
  const bridge = host.dshDesktop ?? host.dshDockSettings
  if (typeof bridge?.getGrowthShortcutPinned === 'function' && typeof bridge.setGrowthShortcutPinned === 'function'
    && typeof bridge.onGrowthShortcutChanged === 'function') return bridge as GrowthShortcutBridge
}

type PinState = boolean | 'loading' | 'unavailable'

function usePinnedGrowthShortcut(bridge: GrowthShortcutBridge | undefined): PinState {
  const [preference, setPreference] = useState<PinState>('loading')
  useEffect(() => {
    if (!bridge) return
    let request = 0
    let mounted = true
    const refresh = async () => {
      const current = ++request
      try {
        const pinned = await bridge.getGrowthShortcutPinned()
        if (mounted && current === request) setPreference(typeof pinned === 'boolean' ? pinned : 'unavailable')
      } catch {
        if (mounted && current === request) setPreference('unavailable')
      }
    }
    const unsubscribe = bridge.onGrowthShortcutChanged(() => { void refresh() })
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    void refresh()
    return () => {
      mounted = false
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [bridge])
  return preference
}

type ShortcutCopy = { t: (key: GrowthShortcutKey) => string }

function GrowthShortcutControl({ t }: ShortcutCopy) {
  const bridge = growthShortcutBridge()
  const pinned = usePinnedGrowthShortcut(bridge)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!bridge) return null

  const toggle = async () => {
    if (typeof pinned !== 'boolean' || saving) return
    const desired = !pinned
    setSaving(true)
    setFailed(false)
    try { setFailed(await bridge.setGrowthShortcutPinned(desired) !== desired) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }
  return <div className={settingsCss.growthShortcutControls}>
    <button type="button" data-dsh-growth-shortcut-toggle className={settingsCss.growthRefresh}
      disabled={typeof pinned !== 'boolean'} aria-disabled={saving || undefined} onClick={() => { void toggle() }}>
      {t(pinned === true ? 'growthShortcutUnpin' : 'growthShortcutPin')}
    </button>
    {pinned === 'unavailable' && <span role="status">{t('growthShortcutLoadFailed')}</span>}
    {failed && <span role="alert">{t('growthShortcutSaveFailed')}</span>}
  </div>
}

let handledRevealRevision = 0

export function GrowthSummaryWithShortcut({ t, revealRevision }: {
  t: (key: LocalGrowthLocaleKey | GrowthShortcutKey) => string
  revealRevision?: number
}) {
  const container = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (revealRevision === undefined || revealRevision === handledRevealRevision) return
    const details = container.current?.querySelector<HTMLDetailsElement>('details[data-dsh-local-growth]')
    const summary = details?.querySelector('summary')
    if (!details || !summary) return
    handledRevealRevision = revealRevision
    details.open = true
    summary.focus()
  }, [revealRevision])

  return <div className={settingsCss.growthSummaryContainer} ref={container}>
    <GrowthShortcutControl t={t} />
    <LocalGrowthSummary t={t} />
  </div>
}

export function GrowthShortcutEntry({ t, wide, openGrowthCenter }: ShortcutCopy & {
  wide: boolean
  openGrowthCenter: () => void
}) {
  const pinned = usePinnedGrowthShortcut(growthShortcutBridge())
  if (pinned !== true) return null
  const label = t('growthShortcutLabel')
  const size = wide ? 16 : 18
  return <div className={sidebarCss.dockEntry} data-wide={wide ? 'wide' : 'rail'} data-dsh-growth-shortcut-entry>
    <button type="button" className={sidebarCss.dockTrigger} data-dsh-growth-shortcut aria-label={label} title={label}
      onClick={openGrowthCenter}>
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 2v12h12M4 10l3-3 2 2 4-5m-3 0h3v3" />
      </svg>
      {wide && <span className={sidebarCss.dockTriggerLabel}>{label}</span>}
    </button>
  </div>
}
