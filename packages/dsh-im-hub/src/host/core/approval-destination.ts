import type { ChannelId, ImHubSettings } from '../../core/settings.ts'
import type { ConversationBinding } from './harness-bridge.ts'

export function approvalDestination(settings: ImHubSettings, channel: ChannelId, conversationId: string,
  binding: Pick<ConversationBinding, 'audience' | 'lastReplyContext'>): { notify: boolean; reviewerId?: string } {
  const config = settings.channels[channel]
  if (!settings.enabled || !config.enabled) return { notify: false }
  const context = binding.lastReplyContext
  if (channel === 'webhook') {
    const endpoint = settings.channels.webhook.outboundUrl
    if (!endpoint.startsWith('https://') || context?.replyUrl && context.replyUrl !== endpoint) return { notify: false }
    if (!settings.channels.webhook.signingSecret) return { notify: true }
  }
  if (channel === 'dingtalk' && context?.sessionWebhook
    && !/^https:\/\/(?:oapi|api)\.dingtalk\.com\//u.test(String(context.sessionWebhook))) return { notify: false }
  if (channel === 'wecom' && settings.channels.wecom.mode !== 'app') return { notify: true }
  const { audience } = binding
  const policy = config.access
  const trusted = audience && policy.mode === 'allowlist' && policy.allowUsers.includes(audience.senderId)
    && !policy.allowUsers.includes('*') && (audience.chatType === 'direct'
      || policy.allowGroups.includes(conversationId) && !policy.allowGroups.includes('*'))
  return { notify: true, reviewerId: trusted ? audience.senderId : undefined }
}
