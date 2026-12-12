import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import { type McpAppDescriptor } from '../core/mcp-apps.ts';
import { type ArtifactRecord } from '../core/types.ts';
import { type FileOrganizationResult } from '../core/file-organizer-undo.ts';
import { type WordDocumentDraft } from '../core/word-document.ts';
import { type WorkbookDraft } from '../core/office-drafts.ts';
import { type PrivateAppCardData } from '../core/private-app.ts';
import { type UtilityFile } from '../core/utility-download.ts';
export declare const artifactVersion: (record: ArtifactRecord) => number;
export interface ArtifactAtTurn {
    record: ArtifactRecord;
    callId: string;
    seq: number;
    turn: number;
}
export interface WordDocumentAtTurn {
    callId: string;
    draft: WordDocumentDraft;
}
export interface OfficeDraftAtTurn {
    draft: WorkbookDraft;
    callId: string;
}
export interface UtilityFilesAtTurn {
    seq: number;
    files: readonly UtilityFile[];
}
interface ArtifactTranscript {
    tails: ReadonlyMap<number, readonly ArtifactAtTurn[]>;
    documents: ReadonlyMap<number, readonly WordDocumentAtTurn[]>;
    officeDrafts: ReadonlyMap<number, readonly OfficeDraftAtTurn[]>;
    fileOrganizations: ReadonlyMap<number, readonly FileOrganizationResult[]>;
    utilityFiles: ReadonlyMap<number, readonly UtilityFilesAtTurn[]>;
    mcpAppTails: ReadonlyMap<number, readonly McpAppDescriptor[]>;
    privateApps: ReadonlyMap<number, readonly PrivateAppCardData[]>;
    history: ReadonlyMap<string, readonly ArtifactAtTurn[]>;
    pinnedCalls: ReadonlyMap<string, ArtifactAtTurn>;
}
export declare function privateAppEntryKey(app: PrivateAppCardData): string;
export declare function artifactTranscript(snapshot: ChatSnapshot): ArtifactTranscript;
export declare function artifactAnchor(turn: number, id: string): string;
export declare function sameArtifactEntries(a: readonly ArtifactAtTurn[], b: readonly ArtifactAtTurn[]): boolean;
export {};
//# sourceMappingURL=artifact-transcript.d.ts.map