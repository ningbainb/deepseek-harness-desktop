import type { Context } from '@deepseek-ai/cordis';
export interface DesktopCredentialStorage {
    seal(scope: string, value: unknown): unknown;
    open(scope: string, envelope: unknown): unknown;
}
export declare function desktopCredentialStorage(ctx: Context): DesktopCredentialStorage | undefined;
export declare function isDesktopCredentialEnvelope(value: unknown): boolean;
export declare function openDesktopCredentialEnvelope(storage: DesktopCredentialStorage | undefined, scope: string, envelope: unknown): unknown;
//# sourceMappingURL=desktop-credential-storage.d.ts.map