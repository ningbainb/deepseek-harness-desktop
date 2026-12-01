export function desktopCredentialStorage(ctx) {
    const host = ctx;
    return host.get?.('desktopCredentialStorage');
}
export function isDesktopCredentialEnvelope(value) {
    return typeof value === 'object' && value !== null
        && 'format' in value && value.format === 'dsh-desktop-credentials';
}
export function openDesktopCredentialEnvelope(storage, scope, envelope) {
    if (storage === undefined)
        throw new Error('Desktop credential data requires the Desktop credential store');
    return storage.open(scope, envelope);
}
