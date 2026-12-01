/**
 * Browser half of Chat Artifact.
 *
 * The official Tool UI dispatches this component by the wire name
 * render_artifact. The component reads only the frozen call/result block,
 * including its durable presentationMeta, so old sessions replay without
 * consulting current tool definitions.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ArtifactToolRow } from './ArtifactToolRow.tsx'
import { ArtifactTurnTail } from './ArtifactTurnTail.tsx'
import { PrivateAppsSidebar } from './PrivateAppCard.tsx'
import { createElement } from 'react'
import { ConversationShare, createShareSelection, ShareOverlay } from './ConversationShare.tsx'
import { readShare } from './share-reader.ts'
import { APP_ADAPTER_SLOT, createAppAdapterDirectory } from './app-adapter.ts'
import { ArtifactFenceEnhancer } from './ArtifactFenceEnhancer.tsx'
import { ARTIFACT_LIVE_NODE, ArtifactLiveNode, registerArtifactLiveNode } from './ArtifactLiveNode.tsx'
import { dictionaries, type ChatArtifactsKey } from './locales.ts'
import { CHAT_ARTIFACTS_PATCH_TOOL_NAME, CHAT_ARTIFACTS_TOOL_NAME } from '../invariant.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'shell.overlay': { kind: 'list'; scope: 'root'; owner: { children?: never } }
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: { wide: boolean } }
  }
  interface LocaleNamespaceMap {
    'chat-artifacts': ChatArtifactsKey
  }
}

/** Locale namespace used by the Tool row and card. */
export const NS = 'chat-artifacts' as const

/** Required browser services: the keyed slot registry and locale service. */
export const inject = ['slots', 'locale', 'uiConversation', 'sessions']

/** Register dictionaries and the render_artifact keyed Tool view. */
export function apply(ctx: ClientContext): void {
  const selection = createShareSelection()
  const read = readShare.bind(undefined, {
    binding: id => ctx.sessions.binding(id),
    snapshot: id => ctx.uiConversation.binding(id).target('chat').getSnapshot(),
    checkpoints: () => ctx.get('workspaceCheckpointReplay'),
  })
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions', id: 'dsh-conversation-share', locale: NS,
  }, props => createElement(ConversationShare, { ...props, selection })))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'dsh-conversation-share', locale: NS,
  }, ({ t }) => createElement(ShareOverlay, { selection, read, t })))
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-chat-artifacts: dictionaries')
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'dsh-private-apps', locale: NS,
  }, PrivateAppsSidebar))
  ctx.effect(() => registerArtifactLiveNode(ctx), 'dsh-chat-artifacts: live conversation preview')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: ARTIFACT_LIVE_NODE, locale: NS,
  }, ArtifactLiveNode))
  ctx.slots.inject('tool.call.toolview', () => [CHAT_ARTIFACTS_TOOL_NAME, CHAT_ARTIFACTS_PATCH_TOOL_NAME].map(key => ctx.slots.register({
    name: 'tool.call.toolview',
    key,
    locale: NS,
  }, ArtifactToolRow)))
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: NS, locale: NS,
    children: { [APP_ADAPTER_SLOT]: { kind: 'keyed', scope: 'session' } },
    inject: () => ({ adapters: createAppAdapterDirectory(ctx.slots) }),
  }, ArtifactTurnTail))
  ctx.slots.inject('conversation.chat.markdown.fence', () => ['html-live', 'html', 'markmap', 'echarts', 'excalidraw'].map(key => ctx.slots.register({
    name: 'conversation.chat.markdown.fence', id: NS, key, locale: NS,
  }, ArtifactFenceEnhancer)))
}
