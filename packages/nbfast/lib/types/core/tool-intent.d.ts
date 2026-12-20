import { SPECIALIZED_TOOLS } from './tool-names.ts';
type Tool = (typeof SPECIALIZED_TOOLS)[number];
type Catalog = Record<Tool, {
    description: string;
    keywords: string;
}>;
declare const readHints: readonly [readonly ["fast_repo_map", RegExp], readonly ["fast_outline", RegExp], readonly ["fast_stat", RegExp], readonly ["fast_ast_search", RegExp], readonly ["fast_read_table", RegExp]];
export type ReadHint = (typeof readHints)[number][0];
export declare function suggestedReads(input: string): ReadHint[];
export declare function discoverTools(input: string, list: boolean, catalog: Catalog): Tool[];
export {};
//# sourceMappingURL=tool-intent.d.ts.map