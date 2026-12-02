export declare const WORD_DOCUMENT_TITLE_LIMIT = 160;
export declare const WORD_DOCUMENT_BODY_BYTE_LIMIT: number;
export interface WordDocumentDraft {
    title: string;
    body: string;
    review?: boolean;
}
export declare function normalizeWordDocumentDraft(draft: WordDocumentDraft): WordDocumentDraft;
export declare function isWordDocumentDraft(value: unknown): value is WordDocumentDraft;
export declare function parseWordDocumentHeading(line: string): {
    level: number;
    label: string;
} | undefined;
export declare function splitWordDocumentSections(body: string): string[];
export declare function selectWordDocumentSections(draft: WordDocumentDraft, accepted: readonly (boolean | undefined)[]): WordDocumentDraft;
//# sourceMappingURL=word-document.d.ts.map