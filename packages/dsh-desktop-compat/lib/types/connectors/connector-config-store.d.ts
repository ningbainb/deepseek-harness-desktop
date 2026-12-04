import type { ConnectorPersistedConfigFile, ConnectorUserConfig } from './types.ts';
export interface ConnectorConfigSnapshot extends ConnectorPersistedConfigFile {
    revisions?: Record<string, string>;
    credentialRevision?: string;
}
export type PrepareConnectorCredentials = (next: ConnectorUserConfig, revision: string, ensureConfigExists: () => Promise<void>) => Promise<() => Promise<void>>;
export declare function connectorConfigPath(home: string): string;
export declare function isConnectorCredentialRevision(value: unknown): value is string;
export declare function readConnectorCredentialRevision(path: string): Promise<string | undefined>;
export declare class ConnectorConfigStore {
    private readonly checkCanCreate;
    private readonly path;
    constructor(home: string, checkCanCreate: () => Promise<void>);
    snapshot({ afterWrites }?: {
        afterWrites?: boolean | undefined;
    }): Promise<ConnectorConfigSnapshot | undefined>;
    update(id: string, change: (current: ConnectorUserConfig | undefined, revision?: string) => ConnectorUserConfig | undefined | Promise<ConnectorUserConfig | undefined>, prepareCredentials?: PrepareConnectorCredentials): Promise<ConnectorConfigSnapshot>;
}
