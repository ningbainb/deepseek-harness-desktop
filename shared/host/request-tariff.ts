const RATE_FRACTION_DIGITS = 6
const COST_FRACTION_DIGITS = 12

export interface ModelRequestTariff {
  readonly provider: string
  readonly model: string
  readonly currency: string
  readonly uncachedInputPerMillion: string
  readonly cacheReadPerMillion: string
  readonly cacheWritePerMillion: string
  readonly outputPerMillion: string
  /** When absent, all output tokens share the output rate. */
  readonly reasoningPerMillion?: string
}

/** Provider usage buckets at the SDK request boundary. */
export interface RequestCostUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly reasoningTokens?: number
}

export type { DelegatedCostEstimate } from './delegated-cost.ts'

function isRouteId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isRate(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]+(?:\.[0-9]{1,6})?$/u.test(value)
}

export function parseRequestTariff(value: unknown): ModelRequestTariff | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const {
    provider, model, currency, uncachedInputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion, reasoningPerMillion,
  } = value as Record<string, unknown>
  if (
    !isRouteId(provider) || !isRouteId(model) ||
    typeof currency !== 'string' || !/^[A-Z]{3}$/u.test(currency) ||
    !isRate(uncachedInputPerMillion) || !isRate(cacheReadPerMillion) ||
    !isRate(cacheWritePerMillion) || !isRate(outputPerMillion) ||
    (reasoningPerMillion !== undefined && !isRate(reasoningPerMillion))
  ) return undefined
  return Object.freeze({
    provider, model, currency, uncachedInputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion,
    ...(reasoningPerMillion === undefined ? {} : { reasoningPerMillion }),
  })
}

export function resolveRequestTariff(
  tariffs: readonly ModelRequestTariff[] | undefined,
  provider: string,
  model: string,
): ModelRequestTariff | undefined {
  if (!Array.isArray(tariffs)) return undefined
  const matches = tariffs.filter(tariff => tariff?.provider === provider && tariff?.model === model)
  return matches.length === 1 ? parseRequestTariff(matches[0]) : undefined
}

function tokenCount(value: unknown, fallback?: bigint): bigint | undefined {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined
  return BigInt(value)
}

function rateInMicrounits(rate: string): bigint {
  const [whole, fraction = ''] = rate.split('.')
  return BigInt(whole + fraction.padEnd(RATE_FRACTION_DIGITS, '0'))
}

/** Return exact 10^-12 currency units when each billable bucket is known. */
export function estimateRequestCost(usage: RequestCostUsage | undefined, rate: ModelRequestTariff): bigint | undefined {
  const tariff = parseRequestTariff(rate)
  if (!usage || !tariff) return undefined
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens } = usage
  if (totalTokens === undefined && (cacheReadTokens === undefined || cacheWriteTokens === undefined)) return undefined

  const input = tokenCount(inputTokens)
  const read = tokenCount(cacheReadTokens, 0n)
  const write = tokenCount(cacheWriteTokens, 0n)
  const output = tokenCount(outputTokens)
  const reasoning = tokenCount(reasoningTokens, 0n)
  if (input === undefined || read === undefined || write === undefined || output === undefined ||
    reasoning === undefined || reasoning > output) return undefined

  // SDK input and cache buckets are disjoint, and output includes reasoning.
  const counted = input + read + write + output
  if (counted === 0n || (totalTokens !== undefined && tokenCount(totalTokens) !== counted)) return undefined

  const outputRate = rateInMicrounits(tariff.outputPerMillion)
  const reasoningRate = tariff.reasoningPerMillion === undefined ? outputRate : rateInMicrounits(tariff.reasoningPerMillion)
  // A missing split cannot be assumed to mean zero reasoning on a separately billed route.
  if (output > 0n && reasoningRate !== outputRate && reasoningTokens === undefined) return undefined
  return input * rateInMicrounits(tariff.uncachedInputPerMillion) +
    read * rateInMicrounits(tariff.cacheReadPerMillion) +
    write * rateInMicrounits(tariff.cacheWritePerMillion) +
    (output - reasoning) * outputRate + reasoning * reasoningRate
}

export function formatRequestCost(units: bigint): string {
  const negative = units < 0n
  const digits = (negative ? -units : units).toString().padStart(COST_FRACTION_DIGITS + 1, '0')
  const whole = digits.slice(0, -COST_FRACTION_DIGITS)
  const fraction = digits.slice(-COST_FRACTION_DIGITS).replace(/0+$/u, '')
  const sign = negative ? '-' : ''
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`
}

/** Read a non-negative amount already expressed in billing currency. */
export function requestCostUnits(value: unknown): bigint | undefined {
  if (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9]{1,12})?$/u.test(value)) return undefined
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(COST_FRACTION_DIGITS, '0'))
}
