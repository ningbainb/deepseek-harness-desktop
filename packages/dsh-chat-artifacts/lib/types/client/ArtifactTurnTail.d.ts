import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { AppAdapterDirectory, AppRenderSlot } from './app-adapter.ts';
export declare function ArtifactTurnTail({ sessionId, turn, useChat, inputActions, t, adapters, renderSlot }: TailProps & {
    adapters: AppAdapterDirectory;
    renderSlot: AppRenderSlot;
}): import("react").JSX.Element | null;
type TailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'chat-artifacts'>;
export {};
//# sourceMappingURL=ArtifactTurnTail.d.ts.map