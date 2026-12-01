export declare const MAX_HTML_BYTES: number;
export declare const MAX_TEXT_BYTES: number;
export declare const MAX_EXCERPT_LENGTH = 240;
export declare function publicWatchUrl(value: string): URL;
export declare function normalizeWatchPage(html: string): string;
export declare function watchContentHash(text: string): string;
export interface WatchDifference {
    offset: number;
    removedLength: number;
    addedLength: number;
    removed: string;
    added: string;
}
export declare function diffWatchText(previous: string, current: string): WatchDifference;
