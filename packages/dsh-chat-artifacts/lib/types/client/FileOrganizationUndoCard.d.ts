import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { type FileOrganizationResult } from '../core/file-organizer-undo.ts';
type NativeUndo = (sessionId: string, journalId: string) => Promise<{
    status: 'restored' | 'cancelled' | 'failed';
}>;
export declare function nativeFileOrganizationUndo(): NativeUndo | undefined;
export declare function FileOrganizationUndoCard({ sessionId, result, undo, t }: PropsLocale<'chat-artifacts'> & {
    sessionId: string;
    result: FileOrganizationResult;
    undo: NativeUndo;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=FileOrganizationUndoCard.d.ts.map