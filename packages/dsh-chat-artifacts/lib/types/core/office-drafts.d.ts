export type WorkbookCell = {
    text: string;
} | {
    number: number;
} | {
    boolean: boolean;
} | {
    formula: string;
} | Record<string, never>;
export interface WorkbookDraft {
    title: string;
    rows: WorkbookCell[][];
    validations?: {
        range: string;
        choices: string[];
    }[];
}
export declare function normalizeWorkbookDraft(value: unknown): WorkbookDraft;
//# sourceMappingURL=office-drafts.d.ts.map