import type { PropsLocale } from '../sdk-adapter.ts'
import type { NS } from '../locales.ts'
import { ASSET_PATH, type Outfit } from '../../core/island.ts'

export { OUTFITS, UNLOCKS, type IslandRecord, type Outfit } from '../../core/island.ts'
export type View = 'game' | 'guide' | 'studio'
export type IslandTranslator = PropsLocale<typeof NS>['t']
export const outfitName = (id: Outfit, t: IslandTranslator) => t(`island.outfit.${id}`)
export const artUrl = (name: string) => ASSET_PATH + '?file=' + encodeURIComponent(name) + '&v=3'
