export declare const FILE_ORGANIZER_API = "/api/dsh-file-organizer";
export declare const FILE_ORGANIZER_HEADER = "x-dsh-file-organizer";
export declare const FILE_ORGANIZER_APPROVAL = "file-organizer-undo-approval";
export declare const FILE_ORGANIZER_APPLY_TOOL = "fs_apply_organize";
export declare function isMoveJournalId(value: unknown): value is string;
export interface FileOrganizationResult {
    id: string;
    moved: number;
    recoveryRequired?: true;
}
export declare function readFileOrganizationResult(value: unknown): FileOrganizationResult | undefined;
//# sourceMappingURL=file-organizer-undo.d.ts.map