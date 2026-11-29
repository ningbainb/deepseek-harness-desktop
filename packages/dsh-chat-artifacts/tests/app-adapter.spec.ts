import { expect, it, vi } from 'vitest'
import { createAppAdapterDirectory } from '../src/client/app-adapter.ts'
import { selectPluginPresentation } from '../src/client/plugin-presentation.ts'

it('chooses only declared surfaces and keeps a partial native view with its fallback', () => {
  expect(selectPluginPresentation({ native: 'full', island: true })).toEqual({ primary: 'native' })
  expect(selectPluginPresentation({ native: 'partial', schema: true, island: true })).toEqual({ primary: 'native', secondary: 'schema' })
  expect(selectPluginPresentation({ schema: true, web: true })).toEqual({ primary: 'schema' })
  expect(selectPluginPresentation({ island: true, web: true })).toEqual({ primary: 'island' })
  expect(selectPluginPresentation({ web: true })).toEqual({ primary: 'web' })
  expect(selectPluginPresentation({})).toEqual({ primary: 'unavailable' })
})

it('reads only exact server keys from the runtime registration and observes disposal', () => {
  const entries = [{ options: { key: 'demo#native-partial' } }, { options: { key: 'demo-server#native-full' } },
    { options: { key: 'demo#schema' } }, { options: { key: 'demo#https://remote.example' } }]
  const stop = vi.fn()
  const slots = { entriesOfSlot: () => entries, subscribe: vi.fn(() => stop) }
  const directory = createAppAdapterDirectory(slots)
  expect(directory.forServer('demo')).toBe('native-partial,schema')
  entries.splice(0, 1)
  expect(directory.forServer('demo')).toBe('schema')
  directory.subscribe(() => {})()
  expect(stop).toHaveBeenCalledOnce()
})

