import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
/** Strip attachment references while preserving user-authored indentation. */
export declare function extractDirectUserText(message: UserMessage): string;
/** Read uncommitted direct-user input from the official pre-step admission batch. */
export declare function extractPendingUserQuery(header: SessionHeader, messages: readonly UserMessage[]): string;
/** Return only direct user text after the latest turn/start boundary. */
export declare function extractCurrentUserQuery(session: {
    header: SessionHeader;
    events: readonly SessionEvent[];
}): string;
/** Propose one short, user-authored observation from the latest ended turn. */
export declare function proposeTurnMemory(snapshot: {
    header: SessionHeader;
    events: readonly SessionEvent[];
}, passive: boolean, endIndex?: number): string | undefined;
export interface PassiveMemoryObservation {
    remaining: number;
    candidate?: string;
}
/** Each direct message has its own Markdown quoting and code boundaries. */
export declare function observeMemoryPreference(observation: PassiveMemoryObservation, input: string): void;
export declare function proposeMemoryFromUserQuery(text: string, passive: boolean): string | undefined;
//# sourceMappingURL=query.d.ts.map