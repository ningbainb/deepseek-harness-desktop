import { request } from 'node:https';
import type { PublicWebWatchFetch } from './web-change-watch-rules.ts';
export declare function publicWatchAddress(address: string): boolean;
type ResolveDns = (hostname: string) => Promise<readonly {
    address: string;
    family: number;
}[]>;
export declare function createWebChangeTransport(resolveDns?: ResolveDns, openRequest?: typeof request): PublicWebWatchFetch;
export declare function subscribeWebWatchTick(callback: () => void): () => void;
export {};
