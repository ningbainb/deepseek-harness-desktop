import type { ConnectionFetchRoute } from './sdk-adapter.ts';
export declare function makeIslandAssetRoute(root?: URL): ConnectionFetchRoute;
/** One store per running DSH home. Serialize replacements and reject stale windows. */
export declare function makeIslandRecordRoute(directory?: string): ConnectionFetchRoute & {
    drain(): Promise<void>;
};
