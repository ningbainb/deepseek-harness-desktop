import type { Context } from '@deepseek-ai/cordis';
import { type PublicWebWatchFetch } from './web-change-watch-rules.ts';
export declare const WEB_CHANGE_WATCH_TOOL = "watcher_webpage_rule";
interface HostTicks {
    subscribe(callback: () => void): () => void;
}
export declare function registerWebChangeWatcher(ctx: Context, runtime?: {
    fetcher: PublicWebWatchFetch;
    ticks: HostTicks;
}): () => void;
export {};
