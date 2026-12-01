import { isCompleteModelRoute, isPendingBaiModel, type ModelRouteSelection } from '../core/config.ts'
import { currentValueModeDictionary } from './locales.ts'

export function formatValueModeModelLabel(route?: ModelRouteSelection): string {
  const copy = currentValueModeDictionary()
  if (isPendingBaiModel(route)) return copy.modelRequiresBaiSignIn
  return isCompleteModelRoute(route) ? `${route.provider} / ${route.model}` : copy.notSelected
}
