import type { ConnectorPersistedConfigFile, ConnectorUserConfig } from './types.ts';
export interface ConnectorConfigSnapshot extends ConnectorPersistedConfigFile {
    revisions?: Record<string, string>;
}
export declare class ConnectorConfigStore {
    private readonly path;
    constructor(home: string);
    private readCommitted;
    snapshot({ afterWrites }?: {
        afterWrites?: boolean | undefined;
    }): Promise<ConnectorConfigSnapshot | undefined>;
    update(id: string, change: (current: ConnectorUserConfig | undefined, revision?: string) => ConnectorUserConfig | undefined | Promise<ConnectorUserConfig | undefined>): Promise<ConnectorConfigSnapshot>;
}
