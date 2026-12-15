import { describe, it, expect, vi } from 'vitest'
import { zh, en, type ValueModeLocaleKey } from '../src/client/locales.ts'
import { apply, inject } from '../src/client/index.ts'
import { createModelCatalogLoader } from '../src/client/model-catalog.ts'
import { formatValueModeModelLabel } from '../src/client/model-label.ts'
import type { Context as ClientContext } from '@deepseek-ai/cordis'

const EMOJI_REGEX = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}]/u

interface RegisteredSlot {
  descriptor: {
    inject: () => Record<string, unknown>
  }
  component: unknown
}

function runtimeContext(modelCatalog = vi.fn()) {
  const models = { catalog: modelCatalog }
  const connection = { generation: { subscribe: vi.fn(() => () => {}) } }
  Object.defineProperty(connection, 'api', { get() { throw new Error('Legacy connection.api must not be read') } })
  return {
    on: vi.fn(() => () => {}),
    remote: { models, session: {}, $on: vi.fn((_event: string, _callback: () => void) => () => {}) },
    get: vi.fn((name: string) => name === 'connection' ? connection : name === 'remote.models' ? models : undefined),
  }
}

describe('ValueMode Client Plugin & Locales', () => {
  it('invalidates a cached picker catalog when a Codex grant changes', async () => {
    const codex = { id: 'openai-codex', name: 'Codex', models: [{ id: 'gpt-test', name: 'GPT Test' }] }
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { groups: [codex], failures: [] } })
      .mockResolvedValueOnce({ ok: true, value: { groups: [], failures: [] } })
    const runtime = runtimeContext(models)
    const fetchModels = createModelCatalogLoader({ ...runtime, effect: vi.fn() } as unknown as ClientContext, key => zh[key])
    await expect(fetchModels()).resolves.toEqual({ groups: [codex], failures: [] })
    const credentialUpdated = runtime.remote.$on.mock.calls.find(([event]) => event === 'credentials/record-updated')?.[1]
    expect(credentialUpdated).toBeTypeOf('function')
    credentialUpdated?.()
    await expect(fetchModels()).resolves.toEqual({ groups: [], failures: [] })
    expect(models).toHaveBeenCalledTimes(2)
  })

  it('has exact 100% key match between zh and en dictionaries', () => {
    const zhKeys = Object.keys(zh) as ValueModeLocaleKey[]
    const enKeys = Object.keys(en) as ValueModeLocaleKey[]

    expect(zhKeys.toSorted()).toEqual(enKeys.toSorted())
    for (const key of zhKeys) {
      expect(typeof zh[key]).toBe('string')
      expect(typeof en[key]).toBe('string')
      expect(zh[key].length).toBeGreaterThan(0)
      expect(en[key].length).toBeGreaterThan(0)
    }
  })

  it('reads the current document language for each model label and defaults to Chinese without a document', () => {
    try {
      vi.stubGlobal('document', undefined)
      expect(formatValueModeModelLabel()).toBe(zh.notSelected)
      const documentElement = { lang: 'en-GB' }
      vi.stubGlobal('document', { documentElement })
      expect(formatValueModeModelLabel()).toBe(en.notSelected)
      documentElement.lang = 'EN'
      expect(formatValueModeModelLabel()).toBe(zh.notSelected)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('contains zero emoji in all localization strings', () => {
    for (const [key, value] of Object.entries(zh)) {
      expect(EMOJI_REGEX.test(value), `Found emoji in zh.${key}: ${value}`).toBe(false)
    }
    for (const [key, value] of Object.entries(en)) {
      expect(EMOJI_REGEX.test(value), `Found emoji in en.${key}: ${value}`).toBe(false)
    }
  })

  it('injects settings and header surfaces without a fake composer expert button', () => {
    const registeredSlots: Record<string, RegisteredSlot> = {}
    const mockCtx = {
      effect: vi.fn((fn) => fn()),
      locale: { register: vi.fn(), bind: () => (key: ValueModeLocaleKey) => zh[key] },
      slots: {
        inject: vi.fn((_slotName, registerFn) => { registerFn() }),
        register: vi.fn((descriptor, component) => {
          registeredSlots[descriptor.name] = { descriptor, component }
        }),
      },
      configForms: {
        get: vi.fn().mockReturnValue({
          getSnapshot: () => ({ value: { enabled: false } }),
          set: vi.fn(),
        }),
      },
      ...runtimeContext(),
    } as unknown as ClientContext

    expect(inject).toContain('slots')
    expect(inject).toContain('locale')
    expect(inject).toContain('connection')
    expect(inject).toContain('configForms')
    expect(inject).toContain('remote.session')

    apply(mockCtx)

    expect(mockCtx.locale.register).toHaveBeenCalledWith('value-mode', { zh, en })
    expect(registeredSlots['web-ui.plugin.item']).toBeDefined()
    expect(registeredSlots['conversation.session.header.actions']).toBeDefined()
    expect(registeredSlots['conversation.input.left']).toBeUndefined()
  })

  it('loads the host-scoped configured model catalog for both independent selectors', async () => {
    const registeredSlots: Record<string, RegisteredSlot> = {}
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash' }],
    }]
    const failures = [{ id: 'openai', name: 'OpenAI', message: 'temporarily unavailable' }]
    const models = vi.fn().mockResolvedValue({
      ok: true, value: { groups, failures },
    })
    const mockCtx = {
      effect: vi.fn((fn) => fn()),
      locale: { register: vi.fn(), bind: () => (key: ValueModeLocaleKey) => zh[key] },
      slots: {
        inject: vi.fn((_slotName, registerFn) => { registerFn() }),
        register: vi.fn((descriptor, component) => {
          registeredSlots[descriptor.name] = { descriptor, component }
        }),
      },
      configForms: {
        get: vi.fn().mockReturnValue({
          getSnapshot: () => ({ value: { enabled: false } }),
          set: vi.fn(),
        }),
      },
      ...runtimeContext(models),
    } as unknown as ClientContext

    apply(mockCtx)

    const settingsProps = registeredSlots['web-ui.plugin.item'].descriptor.inject()
    const headerProps = registeredSlots['conversation.session.header.actions'].descriptor.inject()
    const fetchModels = settingsProps.fetchModels as () => Promise<unknown>
    expect(headerProps.fetchModels).toBe(fetchModels)
    await expect(fetchModels()).resolves.toEqual({ groups, failures })
    await expect((headerProps.fetchModels as typeof fetchModels)()).resolves.toEqual({ groups, failures })
    expect(models).toHaveBeenCalledTimes(1)
    expect(models).toHaveBeenCalledWith()
  })

  it('surfaces a host model-catalog refusal instead of silently showing an empty list', async () => {
    const registeredSlots: Record<string, RegisteredSlot> = {}
    const models = vi.fn().mockResolvedValue({
      ok: false, error: { message: '模型目录服务暂不可用' },
    })
    const mockCtx = {
      effect: vi.fn((fn) => fn()),
      locale: { register: vi.fn(), bind: () => (key: ValueModeLocaleKey) => zh[key] },
      slots: {
        inject: vi.fn((_slotName, registerFn) => { registerFn() }),
        register: vi.fn((descriptor, component) => {
          registeredSlots[descriptor.name] = { descriptor, component }
        }),
      },
      configForms: {
        get: vi.fn().mockReturnValue({
          getSnapshot: () => ({ value: { enabled: false } }),
          set: vi.fn(),
        }),
      },
      ...runtimeContext(models),
    } as unknown as ClientContext

    apply(mockCtx)

    const settingsProps = registeredSlots['web-ui.plugin.item'].descriptor.inject()
    const fetchModels = settingsProps.fetchModels as () => Promise<unknown>
    await expect(fetchModels()).rejects.toThrow('模型目录服务暂不可用')
  })
})
