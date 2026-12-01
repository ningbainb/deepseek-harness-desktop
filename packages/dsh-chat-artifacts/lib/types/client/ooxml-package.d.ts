export declare const XML_HEADER = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";
export declare const OFFICE_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export declare const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
export declare function escapeXml(text: string): string;
export declare function officeFilename(title: string, extension: 'docx' | 'xlsx'): string;
export declare function officeContentTypes(types: Record<string, string>): string;
export declare function officeRelationships(entries: [type: string, target: string][]): string;
export declare function officeArchive(parts: Record<string, string>): Uint8Array<ArrayBuffer>;
//# sourceMappingURL=ooxml-package.d.ts.map