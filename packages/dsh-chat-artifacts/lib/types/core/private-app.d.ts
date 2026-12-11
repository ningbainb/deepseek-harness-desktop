import { type JsonRecord } from './mcp-apps.ts';
import { type TableDraft, type TableField } from './private-table.ts';
export declare const APP_STORAGE_QUOTA: number;
export declare const APP_VALUE_LIMIT: number;
export declare const APP_KEY_LIMIT = 128;
export declare const APP_ENTRY_LIMIT = 512;
export declare const PRIVATE_APP_TOOL = "dsh_private_app";
export declare const PRIVATE_APP_KIND = "dsh-private-app";
export declare const PRIVATE_APP_API = "/api/dsh-private-apps";
export declare const PRIVATE_APP_STATE_KEY = "private-app-state";
export declare const privateAppKinds: readonly ["ledger", "timer", "checklist", "kanban", "flashcards", "table"];
export type PrivateAppKind = typeof privateAppKinds[number];
export declare const flashcardGrades: readonly ["again", "hard", "good", "easy"];
export type FlashcardGrade = typeof flashcardGrades[number];
export declare function nextDueFlashcard<T extends {
    due?: number;
}>(entries: readonly T[], now: number): T | undefined;
export interface FlashcardReview {
    cardId: string;
    grade: FlashcardGrade;
    expected: string;
}
export declare function parseFlashcardReview(data: unknown): FlashcardReview;
export interface PrivateAppDefinition {
    kind: PrivateAppKind;
    title: string;
    description?: string;
    fields?: TableField[];
}
export interface PrivateAppCardData extends PrivateAppDefinition {
    kindMarker: typeof PRIVATE_APP_KIND;
    appId: string;
    revision: number;
    draft?: TableDraft;
}
export interface PrivateAppStorageEntry {
    key: string;
    value: unknown;
}
export interface PrivateAppBundle {
    format: 'dshapp';
    version: 1;
    definition: PrivateAppDefinition;
    entries: PrivateAppStorageEntry[];
}
export interface PrivateAppSyncRecord {
    id: string;
    revision: number;
    pinned: boolean;
    bundle: PrivateAppBundle;
}
export declare function parsePrivateAppSyncRecords(value: unknown): PrivateAppSyncRecord[];
export declare const appIdValid: (value: unknown) => value is string;
export declare function appStorageKey(value: unknown): string;
export declare function privateAppDefinition(value: unknown): PrivateAppDefinition;
export declare function privateAppCardData(value: unknown): PrivateAppCardData | undefined;
export declare function parsePrivateAppBundle(value: unknown): PrivateAppBundle;
export type AppStorageOperation = 'get' | 'set' | 'delete' | 'keys';
export declare function appStorageInput(operation: string, data: JsonRecord): JsonRecord;
//# sourceMappingURL=private-app.d.ts.map