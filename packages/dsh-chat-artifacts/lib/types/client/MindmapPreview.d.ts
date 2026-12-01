import { type ReactNode } from 'react';
import type { TranslateNS } from './sdk-adapter.ts';
type Translate = TranslateNS<'chat-artifacts'>;
export declare function decodeMindmapMarkup(markup: string): string;
export declare function MindmapPreview({ source, title, height, t, fallback }: {
    source: string;
    title: string;
    height: number;
    t: Translate;
    fallback?: ReactNode;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=MindmapPreview.d.ts.map