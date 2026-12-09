import type { Context } from './settings-sdk-adapter.ts'

export interface SchemaOption {
  name: string
  value: boolean
}
export interface SchemaPage {
  fields: SchemaOption[]
  writable: boolean
  partial: boolean
  set(field: string, value: boolean): Promise<boolean>
}
export interface SchemaOptions {
  keys(): string[]
  page(key: string): SchemaPage | undefined
  subscribe(listener: () => void): () => void
}
interface Bundle { name: string; enabled: boolean; rows: readonly { rowId: string; entryId?: string }[] }

export function createSchemaOptions(ctx: Context): SchemaOptions {
  const mirror = ctx.configForms.describe()
  let owners = new Map<string, string>()
  let revision = 0
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  async function refresh() {
    const generation = ++revision
    let next = new Map<string, string>()
    try {
      const remote = ctx.get('remote') as unknown as {
        pluginManager?: {
          listBundles(): Promise<{ ok: boolean; value?: readonly Bundle[] }>
        }
      } | undefined
      const manager = remote?.pluginManager
      const result = await manager?.listBundles()
      if (result?.ok && Array.isArray(result.value)) {
        for (const bundle of result.value as readonly Bundle[]) {
          if (!bundle.enabled) continue
          for (const row of bundle.rows) if (row.entryId && row.rowId) next.set(bundle.name + '#schema:' + row.rowId, row.rowId)
        }
      }
    } catch { next = new Map() }
    if (generation === revision && listeners.size) { owners = next; notify() }
  }
  function page(key: string): SchemaPage | undefined {
    const ns = owners.get(key)
    if (!ns) return undefined
    const view = mirror.getSnapshot().view?.namespaces.find(item => item.ns === ns && item.autoGenerate)
    if (!view || !view.value || typeof view.value !== 'object' || Array.isArray(view.value)) return undefined
    let schema
    try { schema = ctx.settingsSchema.rehydrate(view.schema) } catch { return undefined }
    if (schema.type !== 'object' || !schema.dict) return undefined
    const fields: SchemaOption[] = []
    const form = ctx.configForms.get<Record<string, unknown>>(ns)
    for (const [name, child] of Object.entries(schema.dict)) {
      const meta = child.meta
      if (child.type !== 'boolean' || meta?.hidden || meta?.disabled || meta?.role === 'secret' ||
        view.secrets.some(secret => secret.path[0] === name)) continue
      const value = view.value[name]
      if (typeof value === 'boolean') fields.push({ name, value })
    }
    if (!fields.length) return undefined
    return {
      fields, writable: form.getSnapshot().writable, partial: fields.length < Object.keys(schema.dict).length,
      async set(field, value) {
        if (owners.get(key) !== ns || !fields.some(item => item.name === field) || !form.getSnapshot().writable) return false
        return form.mutate([{ op: 'set', path: [field], value }], view.revision)
      },
    }
  }
  let unsubscribe: (() => void) | undefined
  let unsubscribePackages: (() => void) | undefined
  let removeReset: (() => void) | undefined
  return {
    keys: () => [...owners.keys()].filter(key => page(key) !== undefined),
    page,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        unsubscribe = mirror.subscribe(notify)
        const invalidate = () => { owners.clear(); notify(); void refresh() }
        const remoteEvents = ctx.get('remote') as unknown as {
          $on?(event: string, listener: () => void): () => void
        } | undefined
        unsubscribePackages = remoteEvents?.$on?.('plugin-manager/changed', invalidate)
        removeReset = ctx.on?.('connection/reset', invalidate)
        void mirror.ensure().catch(() => {})
        void refresh()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          revision++; unsubscribe?.(); unsubscribePackages?.(); removeReset?.(); owners.clear()
        }
      }
    },
  }
}
