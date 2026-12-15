import type { Context } from '../sdk-adapter.ts';
import { IslandStore } from './store.ts';
export declare function installIsland(ctx: Context, onPanelChange: (active: boolean) => void): IslandStore;
