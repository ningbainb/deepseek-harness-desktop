import type { Context } from '@deepseek-ai/cordis';
import { type JsonRecord } from '../core/mcp-apps.ts';
import type { AppStorageOperation, FlashcardReview, PrivateAppBundle, PrivateAppCardData, PrivateAppDefinition, PrivateAppSyncRecord } from '../core/private-app.ts';
import type { TableBatch, TableRow } from '../core/private-table.ts';
export declare function privateAppOwner(ctx: Context): string;
export declare class PrivateAppStore {
    private readonly path;
    private worker?;
    private idle?;
    private active;
    constructor(path?: string);
    private open;
    private call;
    describe(principal: string, app: string): Promise<{
        card: PrivateAppCardData;
        pinned: boolean;
    }>;
    create(principal: string, definition: PrivateAppDefinition): Promise<{
        card: PrivateAppCardData;
    }>;
    revise(principal: string, app: string, definition: PrivateAppDefinition, revision: number): Promise<{
        card: PrivateAppCardData;
    }>;
    pin(principal: string, app: string, pinned: boolean): Promise<{
        pinned: boolean;
    }>;
    pinned(principal: string): Promise<PrivateAppCardData[]>;
    unpinned(principal: string): Promise<PrivateAppCardData[]>;
    tableRows(principal: string, app: string): Promise<TableRow[]>;
    tableBatch(principal: string, app: string, revision: number, batch: TableBatch): Promise<string[]>;
    exportApp(principal: string, app: string, withData: boolean): Promise<PrivateAppBundle>;
    importApp(principal: string, bundle: PrivateAppBundle): Promise<{
        card: PrivateAppCardData;
    }>;
    exportSync(principal: string): Promise<PrivateAppSyncRecord[]>;
    restoreSync(principal: string, records: readonly PrivateAppSyncRecord[]): Promise<{
        added: number;
        skipped: number;
    }>;
    storage(principal: string, app: string, operation: AppStorageOperation, data: JsonRecord): Promise<JsonRecord>;
    reviewFlashcard(principal: string, app: string, review: FlashcardReview): Promise<{
        value: unknown;
        revision: string;
    }>;
    mcpStorage(principal: string, app: string, operation: AppStorageOperation, data: JsonRecord): Promise<JsonRecord>;
    close(): Promise<void>;
}
//# sourceMappingURL=private-app-store.d.ts.map