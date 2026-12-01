import { type WorkbookDraft } from '../core/office-drafts.ts';
export { officeFilename } from './ooxml-package.ts';
export declare const WORKBOOK_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export declare function exportWorkbook(input: WorkbookDraft): Uint8Array<ArrayBuffer>;
//# sourceMappingURL=office-export.d.ts.map