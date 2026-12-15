import type { Context } from '@deepseek-ai/cordis';
import { type ScopeKey } from '@deepseek-ai/dsh-scope';
import { type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { ConnectorRegistryService } from './connectors/connector-registry-service.ts';
import { tencentDocsDefinitions } from './connectors/scoped-tencent-docs.ts';
export declare const CAPABILITY_REQUEST_TOOL = "capability_request";
declare const capabilities: readonly ["tencent-docs", ...("pdf-image" | "office-files" | "data-analysis" | "document-read" | "file-organize" | "browser-desktop")[]];
type Capability = typeof capabilities[number];
type ToolAgent = NonNullable<ToolRunContext['agent']>;
type Registry = Pick<ConnectorRegistryService, 'conversationConnector' | 'conversationConnectorAuthorization'>;
interface LocalRegistration {
    names: string[];
    scope?: ScopeKey;
    approved: WeakSet<ToolAgent>;
    dispose(): void;
}
export interface DesktopCapabilityService {
    register(id: string, definitions: readonly ToolDefinition[], producer?: Context): () => void;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        desktopCapabilities: DesktopCapabilityService;
    }
}
export declare function capabilityIndex(ids: readonly Capability[]): string;
export declare function createCapabilityBridge(ctx: Context, registry: Registry, prepareTencent?: typeof tencentDocsDefinitions): {
    tool: ToolDefinition;
    local: {
        service: {
            register: (id: string, definitions: readonly ToolDefinition[], producer?: Context) => () => void;
        };
        get: (id: string, agent: ToolAgent) => LocalRegistration | undefined;
        isManaged: (tool: ToolDefinition) => boolean;
        dispose(): void;
    };
    release: (agent: ToolAgent) => void;
    index(agent?: ToolAgent): string;
    dispose(): void;
};
export declare function registerCapabilityRequest(ctx: Context, registry: ConnectorRegistryService): () => void;
export {};
