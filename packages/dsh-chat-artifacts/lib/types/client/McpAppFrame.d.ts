import { type AppAdapterDirectory, type AppRenderSlot } from './app-adapter.ts';
import type { PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots';
import { type McpAppDescriptor } from '../core/mcp-apps.ts';
type Translate = TranslateNS<'chat-artifacts'>;
type InputActions = PropsRuntime<'conversation.input.left'>['inputActions'];
export declare function McpAppCard({ app, t, inputActions, adapters, renderSlot }: {
    app: McpAppDescriptor;
    t: Translate;
    inputActions?: InputActions;
    adapters: AppAdapterDirectory;
    renderSlot: AppRenderSlot;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=McpAppFrame.d.ts.map