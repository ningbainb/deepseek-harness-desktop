interface EncryptedBlob {
    iv: string;
    tag: string;
    data: string;
}
export interface SecretCipherAdapter {
    encrypt(plaintext: string): EncryptedBlob;
    decrypt(blob: EncryptedBlob): string;
}
export declare class ConnectorSecretVault {
    private readonly customCipher?;
    private readonly vaultPath;
    private readonly keyPath;
    private readonly configPath;
    constructor(homeDir: string, customCipher?: SecretCipherAdapter | undefined);
    private readKey;
    private keyForWrite;
    private encryptValue;
    private decryptValue;
    private readVault;
    private entriesUnderWriteLock;
    private readableEntries;
    private withVaultLock;
    private writeVault;
    /** The configuration lock excludes new credential stages while a missing configuration is checked. */
    assertConfigMayBeCreated(): Promise<void>;
    private updateEntries;
    /** Stage credential edits while the caller holds the configuration write lock. */
    stageProfileSecrets(connectorId: string, profileId: string, secrets: Record<string, string>, revision: string, ensureConfigExists: () => Promise<void>): Promise<() => Promise<void>>;
    setSecret(connectorId: string, profileId: string, fieldKey: string, value: string): Promise<void>;
    hasSecret(connectorId: string, profileId: string, fieldKey: string): Promise<boolean>;
    secretRevision(connectorId: string, profileId: string, fieldKey: string): Promise<string | undefined>;
    profileRevision(connectorId: string, profileId: string): Promise<string>;
    getSecret(connectorId: string, profileId: string, fieldKey: string): Promise<string | undefined>;
    listPresentKeys(connectorId: string, profileId: string): Promise<Record<string, boolean>>;
    listPresentKeysFor(profiles: readonly {
        connectorId: string;
        profileId: string;
    }[]): Promise<Record<string, boolean>[]>;
    deleteConnectorSecrets(connectorId: string): Promise<void>;
    resolveTemplates(template: Record<string, string>, connectorId: string, profileId: string, nonSecretFields?: Record<string, string>): Promise<Record<string, string>>;
}
export {};
