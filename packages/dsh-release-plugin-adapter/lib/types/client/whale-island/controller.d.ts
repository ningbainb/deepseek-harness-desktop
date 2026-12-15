import type { Context } from '../sdk-adapter.ts';
import type { IslandLocation } from '../../core/island.ts';
import type { View } from './model.ts';
import type { IslandStore } from './store.ts';
import type { Journey } from './work-state.ts';
export interface IslandController {
    readonly overlay?: boolean;
    ctx: Context;
    store: IslandStore;
    journey: Journey;
    open(view: View): void;
    back(): void;
    revealBoard(): void;
    returnToIsland(sessionId: string): void;
    position?: IslandLocation;
    current(): boolean;
    append(text: string): boolean;
}
