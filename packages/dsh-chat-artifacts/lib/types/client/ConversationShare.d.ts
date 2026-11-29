import { type PropsLocale, type PropsRuntime, type TranslateNS } from './sdk-adapter.ts';
import type { readShare } from './share-reader.ts';
type Props = PropsLocale<'chat-artifacts'> & PropsRuntime<'conversation.chat.assistant-actions'>;
type Read = (sessionId: Props['sessionId'], messageId: string, whole: boolean, signal: AbortSignal) => ReturnType<typeof readShare>;
type Translate = TranslateNS<'chat-artifacts'>;
export declare function createShareSelection(): {
    get: () => Pick<Props, "sessionId" | "messageId"> | undefined;
    select(value?: Pick<Props, "sessionId" | "messageId"> | undefined): void;
    subscribe(listener: () => void): () => void;
};
type Selection = ReturnType<typeof createShareSelection>;
export declare function ConversationShare({ sessionId, messageId, t, selection }: Props & {
    selection: Selection;
}): import("react").JSX.Element;
export declare function ShareOverlay({ selection, t, read }: {
    selection: Selection;
    t: Translate;
    read: Read;
}): import("react").JSX.Element | null;
export {};
//# sourceMappingURL=ConversationShare.d.ts.map