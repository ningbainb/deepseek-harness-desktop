import { type IslandRecord, type Outfit } from '../../core/island.ts';
import type { View } from './model.ts';
export declare const islandHeaders: {
    'x-dsh-island': string;
};
type Phase = 'initial' | 'loading' | 'ready' | 'saving' | 'replacing' | 'invalid' | 'conflict' | 'offline' | 'unsaved';
interface Snapshot {
    record: IslandRecord;
    view: View;
    phase: Phase;
    companion: boolean;
    generation: number;
}
/** Only durable progress crosses scenes. Dispatch discrete changes before a possible reload. */
export declare class IslandStore {
    private snapshot;
    private revision;
    private batch;
    private index;
    private batchRevision;
    private batchConfirmedIndex;
    private listeners;
    private pending?;
    private idle?;
    private disposed;
    getSnapshot: () => Snapshot;
    subscribe: (fn: () => void) => () => void;
    private patch;
    showCompanion: (companion: boolean) => void;
    show: (view: View) => void;
    /** A corrupt or stale file can only be replaced by an explicit, previewed import. */
    load: (reload?: boolean) => Promise<void>;
    update: (value: unknown) => boolean;
    wear: (outfit: Outfit) => boolean;
    retry: () => void;
    previous: (signal: AbortSignal) => Promise<IslandRecord | null>;
    restore: (record: IslandRecord) => Promise<boolean>;
    private persist;
    dispose: () => void;
}
export {};
