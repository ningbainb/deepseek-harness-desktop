import type { Context } from '@deepseek-ai/cordis';
/** Parent-only capability. Never forward the handle, tasks or their notes into a scene. */
export type BoardTask = {
    id: string;
    title: string;
    status: string;
    updatedAt: number;
};
export interface BoardLink {
    readonly workspaceId: string;
    list(signal: AbortSignal): Promise<BoardTask[]>;
    /** Pass the original row from this handle. A different reference requires a fresh review. */
    current(task: BoardTask, signal: AbortSignal): Promise<BoardTask>;
    create(input: {
        title: string;
        prompt: string;
        hasJournalContext?: boolean;
    }, signal: AbortSignal): Promise<BoardTask>;
    next(task: BoardTask, signal: AbortSignal): Promise<string>;
    append(task: BoardTask, text: string, signal: AbortSignal): Promise<void>;
    open(id?: string): boolean;
    subscribe(listener: () => void): () => void;
}
export declare function boardLink(ctx: Context): BoardLink | undefined;
/** Pending means the board accepted an edit, but a durable receipt is missing. Never auto-retry. */
export declare function boardFailure(error: unknown): "invalid" | "busy" | "pending" | "full" | "changed" | "unavailable";
