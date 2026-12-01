import { describe, expect, it, vi } from 'vitest'
import { bindNativeFeatureSwitches, featurePanelFace } from '../src/client/native-feature-switches.ts'

describe('native Desktop feature switches', () => {
  const name = '@ningbainb/example'
  const external = { name: '@external/tool', enabled: false, rows: [] }
  const root = { entryId: 'include:own', rowId: 'own', enabled: true, phase: 'active' }
  const native = { name, enabled: false, rows: [{ rowId: 'declaration', moduleName: name, meta: { title: 'config' } }] }
  function fixture() {
    let state = { packages: [native, external], busy: [] as string[] }
    const store = { getSnapshot: () => state, subscribe: vi.fn(() => vi.fn()) }
    let rows: Record<string, typeof root & { readOnlyReason?: string }> = { [name]: root }
    const inventory = { has: (id: string) => id === name, getSnapshot: () => rows, subscribe: vi.fn(() => vi.fn()) }
    const original = { hooks: { pluginManager: store }, setEnabled: vi.fn(), setRowEnabled: vi.fn() }
    return { original, inventory, projected: featurePanelFace(original, inventory),
      busy: () => { state = { ...state, busy: ['row:include:own'] } },
      lock: () => { rows = { [name]: { ...root, readOnlyReason: 'unaddressable' } } },
      lose: () => { rows = {} },
    }
  }
  it('projects one row without changing SDK identities or duplicating its settings and delegates only user edits', () => {
    const { projected, original, busy } = fixture()
    const store = projected.hooks.pluginManager
    const shown = store.getSnapshot()
    expect(store.getSnapshot()).toBe(shown)
    expect(shown.packages[0]).toMatchObject({ enabled: true, rows: [{ ...root, rowId: 'declaration', moduleName: name, meta: { title: 'config' } }] })
    expect(shown.packages[1]).toBe(external)
    expect(original.hooks.pluginManager.getSnapshot().packages[0]).toEqual(native)
    projected.setEnabled(name, true)
    projected.setEnabled(name, false)
    busy()
    expect(store.getSnapshot().busy).toContain(name)
    projected.setEnabled(name, false)
    expect(original.setRowEnabled.mock.calls).toEqual([['include:own', false]])
    projected.setEnabled(external.name, true)
    expect(original.setEnabled.mock.calls).toEqual([[external.name, true]])
  })
  it('locks a running read-only row, missing rows and expired scopes', () => {
    const { original, projected, lock, lose } = fixture()
    lock()
    expect(projected.hooks.pluginManager.getSnapshot().packages[0]).toMatchObject({ enabled: true, readOnlyReason: 'unaddressable' })
    projected.setEnabled(name, false)
    lose()
    projected.setEnabled(name, true)
    expect(original.setEnabled).not.toHaveBeenCalled()
    expect(original.setRowEnabled).not.toHaveBeenCalled()
  })
  it('decorates only the official panel and restores the registration on unload', () => {
    const { original, inventory } = fixture()
    const make = (module: string) => ({ module, options: { key: 'plugins' }, locale: 'pluginManager', inject: () => original, component: null })
    const other = make('third-party')
    const owned = make('@deepseek-ai/dsh-client-ui-plugin-manager')
    const restore = bindNativeFeatureSwitches({ entriesOfSlot: () => [other, owned], subscribe: () => () => {} }, inventory)
    expect(other.inject()).toBe(original)
    expect(owned.inject().hooks.pluginManager.getSnapshot().packages[0].enabled).toBe(true)
    restore()
    expect(owned.inject()).toBe(original)
  })
})
