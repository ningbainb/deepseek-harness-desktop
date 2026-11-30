/** Skip a flat browser row only when its raw text cannot possibly satisfy the actual matcher. */
export declare function skipUnmatchedFlatRows(text: string, query: string, requiredNumber?: string): ((start: number, stop: number) => boolean) | undefined;
