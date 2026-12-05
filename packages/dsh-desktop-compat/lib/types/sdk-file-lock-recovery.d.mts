/**
 * Ask the SDK to reclaim a departed holder without joining a writer queue.
 * @param {string} path
 * @param {(path: string, run: () => Promise<void>, options: { waitMs: number }) => Promise<void>} withFileLock
 */
export function recoverExitedFileLock(path: string, withFileLock: (path: string, run: () => Promise<void>, options: {
    waitMs: number;
}) => Promise<void>): Promise<void>;
