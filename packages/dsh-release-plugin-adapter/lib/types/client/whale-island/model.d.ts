import type { PropsLocale } from '../sdk-adapter.ts';
import type { NS } from '../locales.ts';
import { type Outfit } from '../../core/island.ts';
export { OUTFITS, UNLOCKS, type IslandRecord, type Outfit } from '../../core/island.ts';
export type View = 'game' | 'guide' | 'studio';
export type IslandTranslator = PropsLocale<typeof NS>['t'];
export declare const outfitName: (id: Outfit, t: IslandTranslator) => string;
export declare const artUrl: (name: string) => string;
