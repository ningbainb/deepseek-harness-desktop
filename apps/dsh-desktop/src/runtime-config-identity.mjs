import { composeEntries } from '@deepseek-ai/dsh-app-boot'

const ALIASES = [
  { id: 'client-hmr', official: '@deepseek-ai/dsh-client-hmr', desktop: '@ningbainb/dsh-desktop-client-hmr' },
  { id: 'permission', official: '@deepseek-ai/dsh-permission-presets', desktop: new URL('./runtime-permission-presets.mjs', import.meta.url).href },
  { id: 'web-ui-remote-web-ui', official: '@linxin666/dsh-web-all/remote-web-ui', desktop: '@ningbainb/dsh-remote-web-ui' },
]

function matchingRows(entries, id) {
  return entries.flatMap(entry => [
    ...(entry.id === id ? [entry] : []),
    ...(entry.group && Array.isArray(entry.config) ? matchingRows(entry.config, id) : []),
  ])
}

export function createDesktopConfigurationGuard() {
  const aliased = new Map()
  return {
    record(rawPatches, mappedPatches) {
      aliased.clear()
      if (!Array.isArray(rawPatches) || !Array.isArray(mappedPatches)) throw new TypeError('Configuration guard requires patch arrays')
      const rawEntries = composeEntries(rawPatches)
      const mappedEntries = composeEntries(mappedPatches)
      for (const alias of ALIASES) {
        const raw = matchingRows(rawEntries, alias.id)
        const mapped = matchingRows(mappedEntries, alias.id)
        if (raw.length === 1 && mapped.length === 1 && raw[0].name === alias.official && mapped[0].name === alias.desktop) {
          aliased.set(alias.id, alias)
        }
      }
    },
    nameFor(entry) {
      const { id, name } = entry.options
      const alias = aliased.get(id)
      return alias && name === alias.desktop ? alias.official : name
    },
  }
}

const readonly = {
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
  setPrototypeOf: () => false,
  preventExtensions: () => false,
}

function configurationFacade(actual, nameFor) {
  const options = new Proxy({}, {
    ...readonly,
    get: (_target, key) => key === 'name' ? nameFor(actual) : Reflect.get(actual.options, key, actual.options),
    has: (_target, key) => Reflect.has(actual.options, key),
    ownKeys: () => Reflect.ownKeys(actual.options),
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(actual.options, key)
      return descriptor && { configurable: true, enumerable: descriptor.enumerable, writable: false,
        value: key === 'name' ? nameFor(actual) : Reflect.get(actual.options, key, actual.options) }
    },
  })
  const methods = new Map()
  return new Proxy(actual, {
    ...readonly,
    get(target, key) {
      if (key === 'options') return options
      const value = Reflect.get(target, key, target)
      if (typeof value !== 'function' || key === 'constructor') return value
      let method = methods.get(key)
      if (!method || method.original !== value) {
        method = { original: value, bound: value.bind(target) }
        methods.set(key, method)
      }
      return method.bound
    },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
      if (key !== 'options' || !descriptor?.configurable) return descriptor
      return { ...descriptor, writable: false, value: options }
    },
  })
}

function retainCatalogReset(change) {
  return (current, inherited) => {
    // An editor may modify its current draft in place.
    const listed = Object.entries(current.providers ?? {})
      .filter(([, profile]) => Array.isArray(profile?.models) && profile.models.length > 0)
    const next = change(current, inherited)
    let providers
    for (const [id] of listed) {
      const profile = next.providers?.[id]
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)
        || Object.hasOwn(profile, 'models') || Object.hasOwn(profile, 'modelOverrides')
        || inherited.providers?.[id]?.models || inherited.providers?.[id]?.modelOverrides) continue
      // An empty override map explicitly inherits the installed pi-ai catalog.
      // Retain that choice across imports of the old settings.yaml models list.
      providers ??= { ...next.providers }
      providers[id] = { ...profile, modelOverrides: {} }
    }
    return providers ? { ...next, providers } : next
  }
}

export function createDesktopConfigEditor(ConfigEditor) {
  return class DesktopConfigEditor extends ConfigEditor {
    constructor(ctx) {
      super(ctx)
      const actualToFacade = new WeakMap()
      const facadeToActual = new WeakMap()
      const nameFor = entry => ctx.get('desktopConfigurationGuard')?.nameFor(entry) ?? entry.options.name
      const project = actual => {
        if (nameFor(actual) === actual.options.name) return actual
        let facade = actualToFacade.get(actual)
        if (!facade) {
          facade = configurationFacade(actual, nameFor)
          actualToFacade.set(actual, facade)
          facadeToActual.set(facade, actual)
        }
        return facade
      }
      this.entries = () => super.entries().map(project)
      // RC1 synchronizes the entry before each write. All entry-based methods
      // must use the exact facade returned by entries(), including inactive rows.
      // Let the SDK itself reject stale handles rather than matching them by ID.
      const targetFor = entry => {
        const actual = facadeToActual.get(entry) ?? entry
        return super.entries().includes(actual) ? project(actual) : entry
      }
      const update = (method, entry, change) => {
        const target = targetFor(entry)
        const providerEdit = target?.options?.id === 'llm-pi-ai' && target?.options?.name === '@deepseek-ai/dsh-llm-pi-ai'
        return method.call(this, target, providerEdit ? retainCatalogReset(change) : change)
      }
      this.edit = async (entry, change) => update(super.edit, entry, change)
      if (typeof super.editRow === 'function') {
        this.editRow = async (entry, change) => update(super.editRow, entry, change)
      }
      if (typeof super.remove === 'function') this.remove = async entry => super.remove(targetFor(entry))
    }
  }
}
