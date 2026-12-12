import { describe, expect, it } from 'vitest'
import {
  estimateRequestCost,
  formatRequestCost,
  parseRequestTariff,
  resolveRequestTariff,
  type ModelRequestTariff,
  type RequestCostUsage,
} from '../src/core/request-tariff.ts'

const tariff = {
  provider: 'deepseek',
  model: 'deepseek-reasoner',
  currency: 'USD',
  uncachedInputPerMillion: '2.5',
  cacheReadPerMillion: '0.0625',
  cacheWritePerMillion: '3.125',
  outputPerMillion: '7.000001',
} satisfies ModelRequestTariff

const usage = {
  inputTokens: 100,
  cacheReadTokens: 50,
  cacheWriteTokens: 10,
  outputTokens: 20,
  reasoningTokens: 12,
  totalTokens: 180,
} satisfies RequestCostUsage

describe('request tariffs', () => {
  it('captures only validated fields in an immutable snapshot of the current tariff', () => {
    const configured = { ...tariff, apiKey: 'example-key', metadata: { endpoint: 'example' } }
    const historical = resolveRequestTariff([configured], tariff.provider, tariff.model)
    expect(historical).toEqual(tariff)
    expect(Object.isFrozen(historical)).toBe(true)

    configured.outputPerMillion = '8'
    configured.currency = 'CNY'
    const current = resolveRequestTariff([configured], tariff.provider, tariff.model)
    expect(current).toMatchObject({ currency: 'CNY', outputPerMillion: '8' })
    expect(historical).toMatchObject({ currency: 'USD', outputPerMillion: '7.000001' })
    expect(estimateRequestCost(usage, historical!)).toBe(424_375_020n)
  })

  it('requires one exact, valid provider and model match', () => {
    const otherModel = { ...tariff, model: 'deepseek-chat' }
    const otherProvider = { ...tariff, provider: 'project-relay', currency: 'CNY' }
    expect(resolveRequestTariff(undefined, tariff.provider, tariff.model)).toBeUndefined()
    expect(resolveRequestTariff([tariff], 'project-relay', tariff.model)).toBeUndefined()
    expect(resolveRequestTariff([tariff], tariff.provider, 'DeepSeek-Reasoner')).toBeUndefined()
    expect(resolveRequestTariff([tariff], tariff.provider, 'deepseek-reasoner ')).toBeUndefined()
    expect(resolveRequestTariff([tariff, otherModel, otherProvider], tariff.provider, tariff.model)).toEqual(tariff)
    expect(resolveRequestTariff([tariff, otherProvider], otherProvider.provider, tariff.model)).toEqual(otherProvider)
    expect(resolveRequestTariff([tariff, { ...tariff, currency: 'CNY' }], tariff.provider, tariff.model)).toBeUndefined()
    expect(resolveRequestTariff([{ ...tariff, cacheReadPerMillion: 'invalid' }], tariff.provider, tariff.model)).toBeUndefined()
    expect(resolveRequestTariff([tariff, { ...tariff, outputPerMillion: 'invalid' }], tariff.provider, tariff.model)).toBeUndefined()
  })

  it.each([1, '-0.1', '+1', '1e-6', '1.0000001', '0x1', '.1', '1.', ' 1', '1\n', 'Infinity', ''])(
    'rejects an invalid price %j',
    (price) => expect(parseRequestTariff({ ...tariff, cacheWritePerMillion: price })).toBeUndefined(),
  )

  it('requires explicit route, currency and cache rates', () => {
    expect(parseRequestTariff(undefined)).toBeUndefined()
    expect(parseRequestTariff({ ...tariff, provider: '' })).toBeUndefined()
    expect(parseRequestTariff({ ...tariff, model: '  ' })).toBeUndefined()
    expect(parseRequestTariff({ ...tariff, currency: 'usd' })).toBeUndefined()
    expect(parseRequestTariff({ ...tariff, currency: 'USDT' })).toBeUndefined()
    expect(parseRequestTariff({ ...tariff, currency: 'USD\n' })).toBeUndefined()
    expect(parseRequestTariff({
      provider: tariff.provider,
      model: tariff.model,
      currency: tariff.currency,
      inputPerMillion: tariff.uncachedInputPerMillion,
      outputPerMillion: tariff.outputPerMillion,
    })).toBeUndefined()
  })
})

describe('request cost estimates', () => {
  it('splits reasoning out of output only when its rate differs and the provider reported it', () => {
    const separate = { ...tariff, reasoningPerMillion: '9.000001' }
    expect(estimateRequestCost(usage, separate)).toBe(448_375_020n)
    expect(estimateRequestCost(usage, { ...tariff, reasoningPerMillion: '0' })).toBe(340_375_008n)
    expect(estimateRequestCost({ ...usage, reasoningTokens: 0 }, separate)).toBe(424_375_020n)
    expect(estimateRequestCost({ ...usage, reasoningTokens: undefined }, separate)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, reasoningTokens: undefined }, { ...tariff, reasoningPerMillion: tariff.outputPerMillion })).toBe(424_375_020n)
    expect(parseRequestTariff({ ...tariff, reasoningPerMillion: '0.0000001' })).toBeUndefined()
  })

  it('charges each disjoint bucket and includes reasoning only within output', () => {
    expect(estimateRequestCost(usage, tariff)).toBe(424_375_020n)
    expect(estimateRequestCost({ ...usage, reasoningTokens: undefined }, tariff)).toBe(424_375_020n)
    expect(estimateRequestCost({ ...usage, totalTokens: undefined }, tariff)).toBe(424_375_020n)
    expect(formatRequestCost(424_375_020n)).toBe('0.00042437502')
  })

  it('requires an authoritative total to establish which missing cache counts are zero', () => {
    expect(estimateRequestCost({ inputTokens: 100, outputTokens: 20, totalTokens: 120 }, tariff)).toBe(390_000_020n)
    expect(estimateRequestCost({ inputTokens: 100, cacheWriteTokens: 10, outputTokens: 20, totalTokens: 130 }, tariff)).toBe(421_250_020n)
    expect(estimateRequestCost({ inputTokens: 100, outputTokens: 20 }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, totalTokens: undefined, cacheReadTokens: undefined }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, cacheReadTokens: undefined }, tariff)).toBeUndefined()
  })

  it('preserves unknown for absent, synthetic zero or contradictory usage', () => {
    expect(estimateRequestCost(undefined, tariff)).toBeUndefined()
    expect(estimateRequestCost({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, totalTokens: 179 }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, totalTokens: 181 }, tariff)).toBeUndefined()
    expect(estimateRequestCost({ ...usage, reasoningTokens: 21 }, tariff)).toBeUndefined()
  })

  it.each<Partial<RequestCostUsage>>([
    { inputTokens: -1 },
    { outputTokens: 1.5 },
    { cacheReadTokens: Number.POSITIVE_INFINITY },
    { cacheWriteTokens: Number.NaN },
    { totalTokens: Number.MAX_SAFE_INTEGER + 1 },
    { reasoningTokens: -1 },
  ])('rejects invalid token counts %j', (invalid) => {
    expect(estimateRequestCost({ ...usage, ...invalid, totalTokens: invalid.totalTokens }, tariff)).toBeUndefined()
  })

  it('distinguishes zero cost on a configured free tariff from unknown cost', () => {
    const free = {
      ...tariff,
      uncachedInputPerMillion: '0',
      cacheReadPerMillion: '0.0',
      cacheWritePerMillion: '0',
      outputPerMillion: '0.000000',
    }
    expect(estimateRequestCost(usage, free)).toBe(0n)
    expect(formatRequestCost(0n)).toBe('0')
    expect(estimateRequestCost(usage, { ...free, currency: 'usd' })).toBeUndefined()
    expect(estimateRequestCost(usage, { ...free, outputPerMillion: 'free' })).toBeUndefined()
  })

  it('keeps prices and token arithmetic exact at sub-currency and large integer scales', () => {
    const unitUsage = { inputTokens: 1, outputTokens: 0, totalTokens: 1 }
    expect(estimateRequestCost(unitUsage, { ...tariff, uncachedInputPerMillion: '0.000001' })).toBe(1n)
    expect(formatRequestCost(1n)).toBe('0.000000000001')
    const price = { ...tariff, uncachedInputPerMillion: '9007199254740993.000001' }
    expect(estimateRequestCost(unitUsage, price)).toBe(9_007_199_254_740_993_000_001n)
    expect(formatRequestCost(9_007_199_254_740_993_000_001n)).toBe('9007199254.740993000001')
    expect(formatRequestCost(1_000_000_000_000n)).toBe('1')
  })
})
