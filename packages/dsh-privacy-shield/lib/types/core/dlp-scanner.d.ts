export interface DlpRules {
    apiKeys: boolean;
    privateKeys: boolean;
    connectionStrings: boolean;
    highEntropy: boolean;
    piiAndInternalNet: boolean;
}
export declare const defaultRules: DlpRules;
export interface Finding {
    start: number;
    end: number;
    rule: keyof DlpRules;
}
export declare function entropy(value: string): number;
export declare function scanDlp(text: string, rules?: DlpRules): Finding[];
export declare function redactDlp(text: string, findings: Finding[], mapping?: Map<string, string>): string;
//# sourceMappingURL=dlp-scanner.d.ts.map