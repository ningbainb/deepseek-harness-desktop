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
    constructor(homeDir: string, customCipher?: SecretCipherAdapter | undefined);
    private readKey;
    private keyForWrite;
    private encryptValue;
    private decryptValue;
    private readEntries;
    private readableEntries;
    private updateEntries;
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
