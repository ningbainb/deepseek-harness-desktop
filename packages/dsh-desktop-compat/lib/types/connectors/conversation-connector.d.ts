import type { ConnectorRuntimeItem } from './types.ts';
export declare const TENCENT_DOCS_CAPABILITY = "tencent-docs";
export declare const TENCENT_DOCS_ENDPOINT = "https://mcp.docs.qq.com/mcp";
export declare const TENCENT_DOCS_SERVER = "connector_tencent-docs";
export type ConversationConnector = {
    state: 'unavailable' | 'setup-required' | 'connected';
} | {
    state: 'available';
    revision: string;
};
export declare function isConversationTencentDocs(item: Pick<ConnectorRuntimeItem, 'entry' | 'config' | 'activeDriver'>): boolean;
