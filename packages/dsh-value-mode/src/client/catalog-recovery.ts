import {
  VALUE_MODE_RESTRICTED_PROVIDERS, isCompleteModelRoute, isPendingBaiModel, type ModelRouteSelection,
} from '../core/config.ts'
import type { ValueModeLocaleKey } from './locales.ts'
import type { ModelCatalogLoader, ValueModeModelCatalog } from './model-catalog.ts'

export interface CatalogAdvice {
  message: ValueModeLocaleKey
  candidate?: ModelRouteSelection
}

/** Account failures take precedence over any transport status in a nested gateway error. */
export function failureAdvice(reason: unknown): ValueModeLocaleKey {
  const text = (reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '').slice(0, 2048)
  if (/\b402\b|insufficient[_ -]?(?:quota|balance|credits?|funds)|billing|quota[_ -]?exceeded|余额|额度不足|欠费|配额/iu.test(text)) return 'checkBalance'
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|authenticat|api[_ -]?key|credential|permission denied|access denied|登录|鉴权|认证失败|无权|密钥/iu.test(text)) return 'checkCredentials'
  if (/\b429\b|rate[_ -]?limit|请求频繁|限流/iu.test(text)) return 'rateLimited'
  if (/\b(?:502|503|504|ETIMEDOUT|ECONNRESET|EAI_AGAIN|network error)\b|网络连接中断/iu.test(text)) return 'checkNetwork'
  return 'unknownCatalog'
}

export function sameRoute(left?: ModelRouteSelection, right?: ModelRouteSelection) {
  return left?.provider === right?.provider && left?.model === right?.model && left?.reasoningEffort === right?.reasoningEffort
}

/** Catalog evidence cannot establish billing status, runtime health, or permission to change providers. */
export function catalogAdvice(route: ModelRouteSelection | undefined, catalog: ValueModeModelCatalog): CatalogAdvice {
  if (isPendingBaiModel(route)) return { message: 'modelRequiresBaiSignIn' }
  if (!isCompleteModelRoute(route)) return { message: 'notSelected' }
  const { provider, model, reasoningEffort } = route
  if (VALUE_MODE_RESTRICTED_PROVIDERS.has(provider.trim())) return { message: 'restrictedProvider' }
  const failure = catalog.failures?.find(item => item.id === provider)
  if (failure) return { message: failureAdvice(failure.message) }
  const group = catalog.groups.find(item => item.id === provider)
  if (!group) return { message: 'missingProvider' }
  const listed = group.models.find(item => item.id === model)
  if (listed) {
    if (reasoningEffort && listed.reasoning?.efforts.length && !listed.reasoning.efforts.some(item => item.id === reasoningEffort)) {
      return { message: 'missingEffort', candidate: { provider, model } }
    }
    return { message: 'listedModel' }
  }
  const replacement = group.models.find(item =>
    isCompleteModelRoute({ provider, model: item.id }) &&
    (!reasoningEffort || item.reasoning?.efforts.some(effort => effort.id === reasoningEffort)))
  return {
    message: 'missingModel',
    ...(replacement ? { candidate: { provider, model: replacement.id, ...(reasoningEffort ? { reasoningEffort } : {}) } } : {}),
  }
}

export function refreshCatalog(load: ModelCatalogLoader) {
  return load.refresh ? load.refresh() : load('retry')
}
