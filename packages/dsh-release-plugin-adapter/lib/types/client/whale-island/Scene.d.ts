import { type MutableRefObject } from 'react';
import { type Outfit } from '../../core/island.ts';
import { type IslandTranslator } from './model.ts';
import type { IslandController } from './controller.ts';
import { type WorkRequest, type IslandPulse } from './work-state.ts';
/** Only the last model's immutable bytes may survive a direct studio-to-game switch. */
export interface OutfitAsset {
    id: Outfit;
    blob: Blob;
}
interface SceneProps {
    asset: MutableRefObject<OutfitAsset | undefined>;
    controller: IslandController;
    view: 'game' | 'studio';
    en: boolean;
    t: IslandTranslator;
    held: boolean;
    work: IslandPulse;
    workspaceId?: string;
    explore: number;
    workbench(intent: WorkRequest): void;
    expanded: boolean;
    expand(): void;
    preview(id: Outfit | null): void;
    review(text: string): void;
}
/** One isolated renderer per visit. Saves and focus changes do not recreate the iframe. */
export declare function Scene(props: SceneProps): import("react").JSX.Element;
export {};
