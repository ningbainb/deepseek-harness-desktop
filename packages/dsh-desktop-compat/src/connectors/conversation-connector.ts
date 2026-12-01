import type { ConnectorRuntimeItem } from './types.ts'

export const TENCENT_DOCS_CAPABILITY = 'tencent-docs'
export const TENCENT_DOCS_ENDPOINT = 'https://mcp.docs.qq.com/mcp'
export const TENCENT_DOCS_SERVER = 'connector_tencent-docs'

export type ConversationConnector =
  | { state: 'unavailable' | 'setup-required' | 'connected' }
  | { state: 'available'; revision: string }

export function isConversationTencentDocs(item: Pick<ConnectorRuntimeItem, 'entry' | 'config' | 'activeDriver'>): boolean {
  const driver = item.activeDriver
  return item.entry.id === TENCENT_DOCS_CAPABILITY && item.entry.maintainer === 'official'
    && item.entry.auth.mode === 'personal-token' && item.config.activeProfileId === 'default'
    && driver.kind === 'mcp-remote' && driver.id === 'tencent-docs-mcp' && driver.url === TENCENT_DOCS_ENDPOINT
    && driver.remoteTransport === 'streamable-http' && driver.toolLoading === 'on-demand'
    && Object.keys(driver.headersTemplate ?? {}).length === 1
    && driver.headersTemplate?.Authorization === 'Bearer ${credential:connector/tencent-docs/default/token}'
}
