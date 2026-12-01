import { type WordDocumentDraft } from '../core/word-document.ts';
export declare const WORD_DOCUMENT_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export declare function wordDocumentFilename(title: string): string;
/** Build a macro-free Office package from literal text and fixed styles. */
export declare function exportWordDocument(draft: WordDocumentDraft): Uint8Array<ArrayBuffer>;
//# sourceMappingURL=word-export.d.ts.map