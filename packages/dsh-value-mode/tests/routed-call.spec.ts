import { describe, expect, it, vi } from 'vitest'
import { createRouteReasoningCache, selectRoutedModel } from '../src/core/routed-call.ts'

type LlmRuntime = Parameters<typeof createRouteReasoningCache>[0]
type Selection = NonNullable<Parameters<typeof selectRoutedModel>[0]>
type Reasoning = NonNullable<Parameters<typeof selectRoutedModel>[2]>

const source = { provider: 'source', model: 'reasoner', reasoningEffort: 'high' } as Selection
const route = { provider: 'target', model: 'plain' }
const reasoning = (...efforts: string[]): Reasoning => ({
  efforts: efforts.map(id => ({ id: id as Reasoning['efforts'][number]['id'], name: id })),
})

describe('Value Mode destination model selection', () => {
  it('uses a supported destination effort in preference to an effort from another model', () => {
    expect(selectRoutedModel(source, { ...route, reasoningEffort: 'low' }, reasoning('low', 'high')))
      .toEqual({ ...route, reasoningEffort: 'low' })
  })

  it('keeps a supported max selected on the same model over its saved default', () => {
    const native = { ...route, reasoningEffort: 'max' } as Selection
    expect(selectRoutedModel(native, { ...route, reasoningEffort: 'high' }, reasoning('high', 'max'))).toEqual(native)
  })

  it('omits a stale max from both the same-model selection and saved route', () => {
    const saved = { ...route, reasoningEffort: 'max' }
    expect(selectRoutedModel(saved as Selection, saved, reasoning('high'))).toEqual(route)
  })

  it.each([
    ['declared by the target', reasoning('high'), 'high'],
    ['different on the target', reasoning('low'), undefined],
    ['undeclared on the target', undefined, undefined],
  ] as const)('filters a foreign source effort when it is %s', (_name, supported, expected) => {
    const result = selectRoutedModel(source, route, supported)
    expect(result).toMatchObject(route)
    expect(result.reasoningEffort).toBe(expected)
    expect(Object.hasOwn(result, 'reasoningEffort')).toBe(expected !== undefined)
  })

  it('lets the SDK choose the default while exact model information is unavailable', async () => {
    const llm = { resolveModelInfo: async () => { throw new Error('catalog unavailable') } } as unknown as LlmRuntime
    const cache = createRouteReasoningCache(llm)
    await cache.warm(route)
    expect(selectRoutedModel(source, { ...route, reasoningEffort: 'max' }, cache.read(route))).toEqual(route)
  })

  it('bounds a shared lookup even if the resolver ignores abort and replies after a newer result', async () => {
    vi.useFakeTimers()
    const late = Promise.withResolvers<{ reasoning: Reasoning }>()
    const resolveModelInfo = vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue({ reasoning: reasoning('low') })
    const cache = createRouteReasoningCache({ resolveModelInfo } as unknown as LlmRuntime)
    try {
      const done = vi.fn()
      const first = cache.warm(route)
      void first.then(done)
      expect(cache.warm(route)).toBe(first)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(done).toHaveBeenCalledOnce()
      expect(resolveModelInfo.mock.calls[0]![2].aborted).toBe(true)
      expect(cache.read(route)).toBeUndefined()
      await cache.warm(route)
      expect(resolveModelInfo).toHaveBeenCalledTimes(2)
      late.resolve({ reasoning: reasoning('high') })
      await vi.advanceTimersByTimeAsync(0)
      expect(cache.read(route)).toEqual(reasoning('low'))
    } finally {
      late.resolve({ reasoning: reasoning('high') })
      vi.useRealTimers()
    }
  })

  it('does not reuse a capability result from before an adapter update', async () => {
    const before = Promise.withResolvers<{ reasoning: Reasoning }>()
    const after = Promise.withResolvers<{ reasoning: Reasoning }>()
    const pending = [before, after]
    const llm = { resolveModelInfo: () => pending.shift()!.promise } as unknown as LlmRuntime
    const cache = createRouteReasoningCache(llm)
    const stale = cache.warm(route)
    await Promise.resolve()
    cache.clear()
    const fresh = cache.warm(route)
    after.resolve({ reasoning: reasoning('high') })
    await fresh
    before.resolve({ reasoning: reasoning('max') })
    await stale
    const requested = { ...route, reasoningEffort: 'max' }
    expect(selectRoutedModel(requested as Selection, requested, cache.read(route))).toEqual(route)
  })
})
