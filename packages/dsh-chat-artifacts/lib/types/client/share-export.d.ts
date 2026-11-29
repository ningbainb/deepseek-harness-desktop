import type { ReplayRow } from './share-transcript.ts';
export type ShareFormat = 'markdown' | 'html' | 'json' | 'portable';
export type ShareLabels = {
    title: string;
    timeline: string;
    data: string;
    row: (row: ReplayRow) => string;
};
export declare function renderShare(rows: readonly ReplayRow[], format: ShareFormat, labels: ShareLabels): {
    name: string;
    mime: string;
    content: string;
};
//# sourceMappingURL=share-export.d.ts.map