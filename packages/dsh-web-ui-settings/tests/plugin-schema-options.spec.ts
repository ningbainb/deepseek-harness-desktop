import { expect, it, vi } from 'vitest'
import type { Context } from '../src/client/settings-sdk-adapter.ts'
import { createSchemaOptions } from '../src/client/plugin-schema-options.ts'
import { createPluginOptionsDirectory } from '../src/client/plugin-options-directory.ts'

it('requires enabled bundle ownership and a host-generated schema, and writes at the reviewed revision', async () => {
  const secret = { path: ['privateSwitch'] }
  const view = { ns: 'service', autoGenerate: true, revision: 7, value: { enabled: true, privateSwitch: true, text: 'private' }, secrets: [secret], schema: {} }
  const mutate = vi.fn(async () => true)
  const mirror = { subscribe: () => () => {}, ensure: async () => {}, getSnapshot: () => ({ view: { namespaces: [view] } }) }
  const ctx = { configForms: { describe: () => mirror, get: () => ({ getSnapshot: () => ({ writable: true }), mutate }) },
    settingsSchema: { rehydrate: () => ({ type: 'object', dict: { enabled: { type: 'boolean' }, privateSwitch: { type: 'boolean' }, text: { type: 'string' } } }) },
    get: () => ({ pluginManager: { listBundles: async () => ({ ok: true, value: [
      { name: 'plugin', enabled: true, rows: [{ entryId: 'service', rowId: 'service' }] },
      { name: 'off', enabled: false, rows: [{ entryId: 'service', rowId: 'service' }] },
    ] }) } }),
  } as unknown as Context
  const schemas = createSchemaOptions(ctx)
  const rows: { options: { key: string } }[] = []
  const dir = createPluginOptionsDirectory({ entriesOfSlot: name => name === 'plugins.row.config' ? rows : [], subscribe: () => () => {} }, schemas)
  let stop = () => {}
  await new Promise<void>(resolve => { stop = dir.subscribe(resolve) })
  const key = 'plugin#schema:service'
  expect(dir.keys()).toEqual([key])
  const page = dir.schema!(key)!
  expect(page.fields).toEqual([{ name: 'enabled', value: true }])
  expect(page.partial).toBe(true)
  expect(await page.set('privateSwitch', false)).toBe(false)
  expect(await page.set('enabled', false)).toBe(true)
  expect(mutate).toHaveBeenCalledWith([{ op: 'set', path: ['enabled'], value: false }], 7)
  rows.push({ options: { key: 'plugin#service' } })
  expect(dir.keys()).toEqual(['plugin#service'])
  stop()
  expect(await page.set('enabled', true)).toBe(false)
})

