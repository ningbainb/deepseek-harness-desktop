export declare const UTILITY_FILE_TOOL = "utility_kit";
export declare const UTILITY_DOWNLOAD_PATH = "/api/dsh-utility-file";
export declare const UTILITY_DOWNLOAD_HEADER = "x-dsh-utility-file";
export declare const MAX_UTILITY_FILE_BYTES: number;
export declare const MAX_UTILITY_FILES = 40;
export interface UtilityFile {
    attachmentId: string;
    name: string;
    bytes: number;
}
export interface UtilityDelivery {
    version: 1;
    proof: string;
    files: UtilityFile[];
}
export declare function readUtilityDelivery(value: unknown): UtilityDelivery | undefined;
//# sourceMappingURL=utility-download.d.ts.map