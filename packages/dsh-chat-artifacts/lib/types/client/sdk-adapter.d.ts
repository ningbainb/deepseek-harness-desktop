import type { McpAppDescriptor } from '../core/mcp-apps.ts';
export type AppAdapterOwner = Pick<McpAppDescriptor, 'server' | 'title' | 'resultPreview' | 'resourceUri'>;
export { Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconShareOutlineMedium, Input, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
export type { ChatNode, ChatSnapshot, ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client';
export type { PropsLocale, PropsRenderSlots, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots';
export type { SessionId } from '@deepseek-ai/dsh-session/types';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface SlotMap {
        'chat-artifacts.app.presentation': {
            kind: 'keyed';
            scope: 'session';
            owner: AppAdapterOwner;
        };
    }
}
//# sourceMappingURL=sdk-adapter.d.ts.map