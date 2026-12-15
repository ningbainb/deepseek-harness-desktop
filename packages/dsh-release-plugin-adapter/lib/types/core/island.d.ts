/** Small, serializable boundary shared by the desktop companion and the isolated scenes. */
export declare const ASSET_PATH = "/api/desktop-whale-island/asset";
export declare const RECORD_PATH = "/api/desktop-whale-island/record";
export declare const RECORD_FORMAT = "dsh.whale-island.v1";
export declare const RECORD_LIMIT = 8192;
export declare const OUTFITS: readonly ["maid", "raincoat", "hanfu", "sailor", "winter", "pajamas", "witch"];
export type Outfit = typeof OUTFITS[number];
export declare const UNLOCKS: Record<Outfit, number>;
export interface IslandRecord {
    counts: number[];
    score: number;
    best: number;
    combo: number;
    hour: number;
    eco: boolean;
    sound: boolean;
    outfit: Outfit;
}
export declare function newRecord(): IslandRecord;
export declare const isOutfit: (value: unknown) => value is Outfit;
export declare const isCount: (value: unknown) => value is number;
export declare const isObject: (value: unknown) => value is Record<string, unknown>;
/** Never return the input object. Unknown fields must not reach storage or another scene. */
export declare function parseRecord(value: unknown): IslandRecord | null;
export declare function parseBackup(value: unknown): IslandRecord | null;
export declare function serializeBackup(record: IslandRecord): string;
export declare function retainsProgress(before: IslandRecord, after: IslandRecord): boolean;
export declare function sameRecord(a: IslandRecord, b: IslandRecord): boolean;
/** A one-visit camera bookmark, never part of IslandRecord or a backup. */
export interface IslandLocation {
    x: number;
    z: number;
    yaw: number;
    tilt: number;
    zoom: number;
    facing: number;
}
/** Shared with terrain generation so the host and the game agree on the shoreline. */
export declare function islandCoast(x: number, z: number): number;
export declare function parseIslandLocation(value: unknown): IslandLocation | null;
