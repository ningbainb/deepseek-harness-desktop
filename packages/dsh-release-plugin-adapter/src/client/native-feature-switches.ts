interface Store<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}
interface FeatureRow {
  entryId: string
  rowId: string
  enabled: boolean
  phase?: string | null
  readOnlyReason?: string
}
export interface FeatureInventory extends Store<Readonly<Record<string, FeatureRow | null>>> { has(name: string): boolean }
interface PackageCard {
  name: string
  enabled: boolean
  readOnlyReason?: string
  rows: readonly { entryId?: string; rowId: string; moduleName: string; readOnlyReason?: string }[]
}
interface PanelState { packages: readonly PackageCard[]; busy: readonly string[] }
interface PanelFace {
  hooks: { pluginManager: Store<PanelState> }
  setEnabled(name: string, enabled: boolean): void
  setRowEnabled(entryId: string, enabled: boolean): void
}

/** The package manager still owns configuration, operation feedback and persistence. Only
 * its native page presents Desktop's composed rows as the switches for shipped features. */
export function featurePanelFace(face: PanelFace, inventory: FeatureInventory): PanelFace {
  const store = face.hooks.pluginManager
  let previous: PanelState | undefined
  let lastRows: ReturnType<FeatureInventory['getSnapshot']> | undefined
  let shown: PanelState
  const getSnapshot = () => {
    const state = store.getSnapshot()
    const rows = inventory.getSnapshot()
    if (state === previous && rows === lastRows) return shown
    previous = state
    lastRows = rows
    const busy = new Set(state.busy)
    const packages = state.packages.map(pkg => {
      if (!inventory.has(pkg.name)) return pkg
      const live = rows[pkg.name]
      if (!live) return { ...pkg, readOnlyReason: pkg.readOnlyReason ?? 'unaddressable' }
      if (busy.has('row:' + live.entryId)) busy.add(pkg.name)
      const declared = pkg.rows.filter(row => row.moduleName === pkg.name)
      const match = declared.find(row => row.entryId === live.entryId)
        ?? (declared.length === 1 && !declared[0].entryId ? declared[0] : undefined)
      const readOnlyReason = pkg.readOnlyReason ?? live.readOnlyReason ?? match?.readOnlyReason
      const composed = { ...match, ...live, rowId: match?.rowId ?? live.rowId, moduleName: pkg.name, phase: live.phase ?? null, readOnlyReason }
      return { ...pkg, enabled: live.enabled, readOnlyReason,
        rows: match ? pkg.rows.map(row => row === match ? composed : row) : [...pkg.rows, composed] }
    })
    shown = { ...state, packages, busy: [...busy] }
    return shown
  }
  return { ...face, hooks: { ...face.hooks, pluginManager: { ...store, getSnapshot, subscribe(listener) {
    const offPanel = store.subscribe(listener)
    const offRows = inventory.subscribe(listener)
    return () => { offRows(); offPanel() }
  } } }, setEnabled(name, enabled) {
    if (!inventory.has(name)) return face.setEnabled(name, enabled)
    const row = inventory.getSnapshot()[name]
    const state = getSnapshot()
    const pkg = state.packages.find(item => item.name === name)
    if (row && pkg && !pkg.readOnlyReason && !state.busy.includes(name) && row.enabled !== enabled) {
      face.setRowEnabled(row.entryId, enabled)
    }
  } }
}

interface NativeSlotEntry {
  options: { key?: string }
  locale?: string
  module?: string
  inject?: (...args: never[]) => Record<string, unknown>
}
type SlotRegistry = { entriesOfSlot(key: string): readonly NativeSlotEntry[]; subscribe(key: string, listener: () => void): () => void }

export interface PluginManagerObserver {
  onPackagesSnapshot?: (packages: readonly { name: string; enabled: boolean }[]) => void
}

/** Scope the adapter to the official Plugins main panel. External SDK consumers retain the
 * top-level bundle semantics. The registration is replaced on HMR and restored on disposal. */
export function bindNativeFeatureSwitches(slots: SlotRegistry, inventory: FeatureInventory, observer?: PluginManagerObserver) {
  let current: NativeSlotEntry | undefined
  let restore: (() => void) | undefined
  let unsubObserver: (() => void) | undefined
  const bind = () => {
    const entry = slots.entriesOfSlot('main').find(item => item.options.key === 'plugins' && item.locale === 'pluginManager'
      && item.module === '@deepseek-ai/dsh-client-ui-plugin-manager')
    if (entry === current) return
    unsubObserver?.()
    unsubObserver = undefined
    restore?.()
    restore = undefined
    current = entry
    const inject = entry?.inject
    if (!entry || typeof inject !== 'function') return
    const decorated: typeof inject = function (...args) {
      const original = inject(...args)
      const face = original as unknown as PanelFace
      if (typeof face.hooks?.pluginManager?.getSnapshot !== 'function' || typeof face.hooks.pluginManager.subscribe !== 'function'
        || typeof face.setRowEnabled !== 'function' || typeof face.setEnabled !== 'function') return original
      const projected = featurePanelFace(face, inventory)
      if (observer?.onPackagesSnapshot) {
        unsubObserver?.()
        const notify = () => {
          try {
            const snap = projected.hooks.pluginManager.getSnapshot()
            observer.onPackagesSnapshot?.(snap.packages)
          } catch {}
        }
        unsubObserver = projected.hooks.pluginManager.subscribe(notify)
        notify()
      }
      return { ...original, ...projected }
    }
    entry.inject = decorated
    restore = () => {
      unsubObserver?.()
      unsubObserver = undefined
      if (entry.inject === decorated) entry.inject = inject
    }
  }
  const off = slots.subscribe('main', bind)
  bind()
  return () => { off(); restore?.() }
}
