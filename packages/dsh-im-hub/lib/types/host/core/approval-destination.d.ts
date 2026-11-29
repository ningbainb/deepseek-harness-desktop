import type { ChannelId, ImHubSettings } from '../../core/settings.ts';
import type { ConversationBinding } from './harness-bridge.ts';
export declare function approvalDestination(settings: ImHubSettings, channel: ChannelId, conversationId: string, binding: Pick<ConversationBinding, 'audience' | 'lastReplyContext'>): {
    notify: boolean;
    reviewerId?: string;
};
//# sourceMappingURL=approval-destination.d.ts.map