import type { FileHandle } from 'node:fs/promises';
/** Read an already-bounded file only if its observed length still matches. */
export declare function readSizedFile(file: FileHandle, size: number): Promise<Buffer | undefined>;
