import type { DelegatedCostEstimate } from './delegated-cost.ts'
import { formatRequestCost, requestCostUnits } from './request-tariff.ts'

export const TASK_RUN_COST_PATH = '/api/dsh-task-board/v3/run-cost'

export interface TaskRunModelCost {
  controller: DelegatedCostEstimate
  delegated?: DelegatedCostEstimate
  estimates: DelegatedCostEstimate['estimates']
}

export function combineTaskRunModelCost(controller: DelegatedCostEstimate, delegated?: DelegatedCostEstimate): TaskRunModelCost {
  const sums = new Map<string, bigint>()
  for (const { currency, amount } of [...controller.estimates, ...(delegated?.estimates ?? [])]) {
    const units = requestCostUnits(amount)
    if (units !== undefined) sums.set(currency, (sums.get(currency) ?? 0n) + units)
  }
  const estimates = [...sums].sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([currency, units]) => ({ currency, amount: formatRequestCost(units) }))
  return { controller, ...(delegated === undefined ? {} : { delegated }), estimates }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseSummary(value: unknown): DelegatedCostEstimate | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { requestCount, pricedRequests, unknownRequests, estimates } = value as Partial<DelegatedCostEstimate>
  if (!count(requestCount) || !count(pricedRequests) || !count(unknownRequests)
    || pricedRequests + unknownRequests !== requestCount || !Array.isArray(estimates) || estimates.length > pricedRequests) return undefined
  const currencies = new Set<string>()
  const amounts: { currency: string; amount: string }[] = []
  for (const entry of estimates) {
    if (typeof entry?.currency !== 'string' || !/^[A-Z]{3}$/u.test(entry.currency) || currencies.has(entry.currency)
      || typeof entry.amount !== 'string' || requestCostUnits(entry.amount) === undefined) return undefined
    amounts.push({ currency: entry.currency, amount: entry.amount })
    currencies.add(entry.currency)
  }
  return { requestCount, pricedRequests, unknownRequests, estimates: amounts }
}

export function parseTaskRunModelCost(value: unknown): TaskRunModelCost | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const payload = value as Partial<TaskRunModelCost>
  const controller = parseSummary(payload.controller)
  if (controller === undefined) return undefined
  const delegated = parseSummary(payload.delegated)
  if (payload.delegated !== undefined && delegated === undefined) return undefined
  return combineTaskRunModelCost(controller, delegated)
}
